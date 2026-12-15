import { checkVerifier, deriveKey, DEFAULT_ITERATIONS, makeVerifier, newSalt, openJson, sealJson } from '../crypto';
import type { HealthDB } from '../db';
import { createInboxKey, INBOX_FILE_RE, INBOX_KEY_PATH, inboxChanges, loadInboxKey, openInbox, type InboxMessage } from '../inbox';
import type { HealthRecord } from '../model';
import { monthOf } from '../time';
import type { RemoteStore } from './store';

export const META_PATH = 'meta.json';
// Month files from the apps; day files (YYYY-MM-DD) from the watch bridge.
const FILE_RE = /^devices\/([A-Za-z0-9_-]+)\/(\d{4}-\d{2}(?:-\d{2})?)\.enc$/;
export const devicePath = (deviceId: string, month: string) => `devices/${deviceId}/${month}.enc`;

interface Meta {
  v: 1;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  verifier: string;
  createdAt: string;
}

interface DeviceFile {
  v: 1;
  deviceId: string;
  month: string;
  records: HealthRecord[];
}

export class WrongPassphraseError extends Error {
  constructor() {
    super('That passphrase does not match the one used to lock this data.');
  }
}

/**
 * First device: creates meta.json (salt + key check). Later devices: derives the key
 * from the same salt and checks the passphrase against the stored verifier.
 */
export async function unlock(
  store: RemoteStore,
  passphrase: string,
  iterations = DEFAULT_ITERATIONS
): Promise<{ key: CryptoKey; created: boolean }> {
  const files = await store.list();
  const metaFile = files.find((f) => f.path === META_PATH);
  if (metaFile) {
    const meta = JSON.parse(await store.read(metaFile)) as Meta;
    const key = await deriveKey(passphrase, meta.kdf.salt, meta.kdf.iterations);
    if (!(await checkVerifier(key, meta.verifier))) throw new WrongPassphraseError();
    return { key, created: false };
  }
  const salt = newSalt();
  const key = await deriveKey(passphrase, salt, iterations);
  const meta: Meta = {
    v: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt },
    verifier: await makeVerifier(key),
    createdAt: new Date().toISOString()
  };
  await store.write([{ path: META_PATH, text: JSON.stringify(meta, null, 2) }], 'Set up encrypted health data');
  return { key, created: true };
}

/** True when `incoming` should replace `local`. Newest edit wins; ties go to the higher device id. */
export function incomingWins(local: HealthRecord | undefined, incoming: HealthRecord): boolean {
  if (!local) return true;
  if (incoming.updatedAt !== local.updatedAt) return incoming.updatedAt > local.updatedAt;
  return incoming.deviceId > local.deviceId;
}

export interface SyncReport {
  pulledFiles: number;
  mergedRecords: number;
  pushedFiles: number;
  /** What came in from the Claude inbox this sync */
  inbox: { meals: number; labs: number; weights: number; removed: number; errors: string[] };
  at: number;
}

export async function sync(
  db: HealthDB,
  store: RemoteStore,
  key: CryptoKey,
  deviceId: string,
  now = Date.now()
): Promise<SyncReport> {
  const report: SyncReport = {
    pulledFiles: 0,
    mergedRecords: 0,
    pushedFiles: 0,
    inbox: { meals: 0, labs: 0, weights: 0, removed: 0, errors: [] },
    at: now
  };
  const seen = await db.getSetting<Record<string, string>>('remoteShas', {});
  const remote = await store.list();

  // 1. Pull files from other devices that changed since we last looked.
  for (const f of remote) {
    const m = FILE_RE.exec(f.path);
    if (!m || m[1] === deviceId || seen[f.path] === f.sha) continue;
    const file = await openJson<DeviceFile>(key, await store.read(f), f.path);
    const incoming = file.records;
    const locals = await db.records.bulkGet(incoming.map((r) => r.id));
    const winners = incoming.filter((r, i) => incomingWins(locals[i], r));
    if (winners.length) await db.records.bulkPut(winners); // not marked dirty: they belong to the other device
    report.mergedRecords += winners.length;
    report.pulledFiles++;
    seen[f.path] = f.sha;
  }

  // 2. Import what Claude left in the inbox. Imported files are deleted in the same commit
  //    as the push below, so if the push fails they are simply imported again next time.
  const { extra, remove } = await importInbox(db, store, remote, key, deviceId, report);

  // 3. Push this device's months that changed locally.
  const dirtyMap = await db.getSetting<Record<string, number>>('dirtyMonths', {});
  const dirty = Object.keys(dirtyMap).sort();
  if (dirty.length || extra.length || remove.length) {
    const mine = dirty.length ? await db.records.where('deviceId').equals(deviceId).toArray() : [];
    const files = [];
    for (const month of dirty) {
      const path = devicePath(deviceId, month);
      const records = mine.filter((r) => monthOf(r.day) === month);
      const payload: DeviceFile = { v: 1, deviceId, month, records };
      files.push({ path, text: await sealJson(key, payload, path) });
    }
    const what = [dirty.join(', '), remove.length ? `inbox ${remove.length}` : '', extra.length ? 'inbox key' : ''].filter(Boolean);
    const shas = await store.write([...files, ...extra], `Sync ${deviceId}: ${what.join('; ')}`, remove);
    Object.assign(seen, shas);
    for (const path of remove) delete seen[path];
    report.pushedFiles = files.length;
    await db.clearPushed(dirtyMap);
  }

  await db.setSetting('remoteShas', seen);
  await db.setSetting('lastSyncAt', now);
  return report;
}

/**
 * Reads `inbox/*.enc`, saves what's new as local edits and returns the files to delete.
 * Creates the inbox key the first time any device syncs.
 */
async function importInbox(
  db: HealthDB,
  store: RemoteStore,
  remote: { path: string; sha: string }[],
  key: CryptoKey,
  deviceId: string,
  report: SyncReport
): Promise<{ extra: { path: string; text: string }[]; remove: string[] }> {
  const keyFile = remote.find((f) => f.path === INBOX_KEY_PATH);
  if (!keyFile) return { extra: [{ path: INBOX_KEY_PATH, text: (await createInboxKey(key)).text }], remove: [] };
  const files = remote.filter((f) => INBOX_FILE_RE.test(f.path));
  if (!files.length) return { extra: [], remove: [] };

  const priv = await loadInboxKey(key, await store.read(keyFile));
  const opened: { path: string; msg: InboxMessage }[] = [];
  for (const f of files) {
    try {
      opened.push({ path: f.path, msg: await openInbox(priv, await store.read(f), f.path) });
    } catch {
      report.inbox.errors.push(`Couldn't open ${f.path}; it was left in the repo.`);
    }
  }
  opened.sort((a, b) => a.msg.sentAt - b.msg.sentAt); // a correction lands after what it corrects

  for (const { msg } of opened) {
    const ch = inboxChanges(msg, deviceId);
    const locals = await db.records.bulkGet(ch.records.map((r) => r.id));
    // Same updatedAt = this message was already imported (here or on another device).
    const fresh = ch.records.filter((r, i) => !locals[i] || r.updatedAt > locals[i]!.updatedAt);
    const gone = (await db.records.bulkGet(ch.removeIds)).filter(
      (r): r is NonNullable<typeof r> => !!r && !r.deleted && r.updatedAt < msg.sentAt
    );
    const tombstones = gone.map((r) => ({ ...r, deleted: true, updatedAt: msg.sentAt, deviceId }));
    await db.saveLocal([...fresh, ...tombstones]);
    for (const r of fresh) {
      if (r.kind === 'meal') report.inbox.meals++;
      else if (r.kind === 'lab') report.inbox.labs++;
      else if (r.kind === 'body') report.inbox.weights++;
    }
    report.inbox.removed += tombstones.length;
    report.inbox.errors.push(...ch.errors);
  }
  return { extra: [], remove: opened.map((o) => o.path) };
}
