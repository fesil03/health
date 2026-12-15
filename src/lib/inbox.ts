// Claude inbox: meals Claude logs in the chat arrive in the data repo as encrypted files
// (`inbox/*.enc`). Any unlocked device imports them during sync, then deletes them.
//
// Claude must be able to write these without the passphrase, so they use a key pair:
// `inbox/key.json` holds the public key in the clear and the private key sealed with the
// passphrase key (like every other file). Each inbox file uses a fresh key pair of its own
// (ECDH P-256 -> HKDF-SHA256 -> AES-256-GCM), bound to its file path.
import { b64ToBytes, bytesToB64, openJson, sealJson } from './crypto';
import type { HealthRecord } from './model';
import { describeCounts, mealId, parsePaste, pasteToRecords, type PasteResult } from './paste';
import { msToNaive } from './time';

export const INBOX_KEY_PATH = 'inbox/key.json';
export const INBOX_FILE_RE = /^inbox\/[A-Za-z0-9_.-]+\.enc$/;
const ALG = 'ECDH-P256+HKDF-SHA256+A256GCM';
const INFO = 'vitals-inbox-v1';
const enc = new TextEncoder();
const dec = new TextDecoder();

export interface InboxKeyFile {
  v: 1;
  alg: 'ECDH-P256';
  publicJwk: JsonWebKey;
  /** private JWK, sealed with the passphrase key (aad = INBOX_KEY_PATH) */
  privateSealed: string;
  createdAt: string;
}

interface InboxEnvelope {
  v: 1;
  alg: typeof ALG;
  epk: JsonWebKey; // sender's one-off public key
  iv: string;
  ct: string;
}

/** What Claude sends: the same blocks as the paste box, and when they were sent. */
export interface InboxMessage {
  v: 1;
  sentAt: number; // ms since epoch
  text: string;
}

const EC = { name: 'ECDH', namedCurve: 'P-256' } as const;

/** Makes the key pair and the file to store it in. Run once, by the first device that syncs. */
export async function createInboxKey(aesKey: CryptoKey, now = new Date()): Promise<{ text: string; privateKey: CryptoKey }> {
  const pair = (await crypto.subtle.generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair;
  const file: InboxKeyFile = {
    v: 1,
    alg: 'ECDH-P256',
    publicJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
    privateSealed: await sealJson(aesKey, await crypto.subtle.exportKey('jwk', pair.privateKey), INBOX_KEY_PATH),
    createdAt: now.toISOString()
  };
  return { text: JSON.stringify(file, null, 2), privateKey: pair.privateKey };
}

export async function loadInboxKey(aesKey: CryptoKey, text: string): Promise<CryptoKey> {
  const file = JSON.parse(text) as InboxKeyFile;
  if (file.v !== 1 || file.alg !== 'ECDH-P256') throw new Error('Unknown inbox key format');
  const jwk = await openJson<JsonWebKey>(aesKey, file.privateSealed, INBOX_KEY_PATH);
  return crypto.subtle.importKey('jwk', jwk, EC, false, ['deriveBits']);
}

async function aesFrom(priv: CryptoKey, pub: CryptoKey, usage: KeyUsage): Promise<CryptoKey> {
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
  const hkdf = await crypto.subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: enc.encode(INFO) },
    hkdf,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage]
  );
}

/** Encrypts a message for the inbox. Used by tools/inbox-send.ts (Claude's side) and tests. */
export async function sealInbox(publicJwk: JsonWebKey, msg: InboxMessage, path: string): Promise<string> {
  const recipient = await crypto.subtle.importKey('jwk', publicJwk, EC, false, []);
  const eph = (await crypto.subtle.generateKey(EC, true, ['deriveBits'])) as CryptoKeyPair;
  const key = await aesFrom(eph.privateKey, recipient, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(path) }, key, enc.encode(JSON.stringify(msg)));
  const env: InboxEnvelope = {
    v: 1,
    alg: ALG,
    epk: await crypto.subtle.exportKey('jwk', eph.publicKey),
    iv: bytesToB64(iv),
    ct: bytesToB64(new Uint8Array(ct))
  };
  return JSON.stringify(env);
}

export async function openInbox(privateKey: CryptoKey, text: string, path: string): Promise<InboxMessage> {
  const env = JSON.parse(text) as InboxEnvelope;
  if (env.v !== 1 || env.alg !== ALG) throw new Error('Unknown inbox file format');
  const epk = await crypto.subtle.importKey('jwk', env.epk, EC, false, []);
  const key = await aesFrom(privateKey, epk, 'decrypt');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64ToBytes(env.iv), additionalData: enc.encode(path) }, key, b64ToBytes(env.ct));
  const msg = JSON.parse(dec.decode(plain)) as InboxMessage;
  if (msg.v !== 1 || typeof msg.text !== 'string' || typeof msg.sentAt !== 'number') throw new Error('Unknown inbox message');
  return msg;
}

/** Beijing time, for a block that has no `time:` line. */
const sentAtNaive = (sentAt: number) => msToNaive(sentAt + 8 * 3_600_000);

export interface InboxChanges {
  /** records to save; they carry `updatedAt = sentAt`, so later edits in the app still win */
  records: HealthRecord[];
  /** ids of meals to delete (`delete: yes`) */
  removeIds: string[];
  meals: number;
  labs: number;
  weights: number;
  errors: string[];
}

/** Turns one inbox message into records. Merging with what's on the device is the caller's job. */
export function inboxChanges(msg: InboxMessage, deviceId: string): InboxChanges {
  const parsed: PasteResult = parsePaste(msg.text);
  return {
    records: pasteToRecords(parsed, deviceId, sentAtNaive(msg.sentAt), msg.sentAt),
    removeIds: parsed.removals.map((ref) => mealId('', '', ref)),
    meals: parsed.meals.length,
    labs: parsed.labs.length,
    weights: parsed.weights.length,
    errors: parsed.errors
  };
}

/** "From Claude: added 2 meals, removed 1" — or '' when nothing came in. */
export function describeInbox(i: { meals: number; labs: number; weights: number; removed: number; errors: string[] }): string {
  const added = describeCounts(i.meals, i.labs, i.weights);
  const parts = [added && `added ${added}`, i.removed ? `removed ${i.removed}` : ''].filter(Boolean);
  const text = parts.length ? `From Claude: ${parts.join(', ')}` : '';
  return i.errors.length ? `${text ? `${text}. ` : ''}Claude inbox: ${i.errors[0]}` : text;
}
