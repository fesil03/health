import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { HealthDB } from '../src/lib/db';
import { describeInbox, INBOX_KEY_PATH, openInbox, sealInbox, type InboxKeyFile } from '../src/lib/inbox';
import type { HealthRecord, MealData } from '../src/lib/model';
import { mealId, parsePaste, planPaste } from '../src/lib/paste';
import { MemoryStore } from '../src/lib/sync/store';
import { devicePath, sync, unlock } from '../src/lib/sync/sync';

const FAST = 1000;
const T0 = Date.UTC(2026, 11, 16, 4, 0); // 12:00 in Beijing

const lunch = (extra = '') => `#meal v1
time: 2026-12-16 12:15
meal: lunch
ref: 2026-12-16-lunch
items: rice; tomato and egg (canteen)
kcal: 620
protein_g: 19
carbs_g: 88
fat_g: 22
fiber_g: 3
oil_heavy: no
${extra}`;

async function setup() {
  const store = new MemoryStore();
  const { key } = await unlock(store, 'pw', FAST);
  const phone = new HealthDB(`p-${Math.random()}`);
  await sync(phone, store, key, 'phone', T0 - 60_000); // first sync makes the inbox key
  const pub = (JSON.parse(store.files.get(INBOX_KEY_PATH)!.text) as InboxKeyFile).publicJwk;
  let n = 0;
  const send = async (text: string, sentAt: number) => {
    const path = `inbox/${sentAt}-${n++}.enc`;
    await store.write([{ path, text: await sealInbox(pub, { v: 1, sentAt, text }, path) }], 'claude');
    return path;
  };
  return { store, key, phone, send };
}

const meals = async (db: HealthDB) => (await db.live('meal')) as HealthRecord<MealData>[];

describe('Claude inbox', () => {
  it('the first sync creates a key file with only the public half readable', async () => {
    const { store } = await setup();
    const file = JSON.parse(store.files.get(INBOX_KEY_PATH)!.text) as InboxKeyFile;
    expect(file.publicJwk.d).toBeUndefined();
    expect(file.privateSealed).not.toContain('"d"');
    expect(JSON.parse(file.privateSealed)).toMatchObject({ v: 1, alg: 'A256GCM+gzip' });
  });

  it('imports meals, deletes the inbox file and pushes them like a local edit', async () => {
    const { store, key, phone, send } = await setup();
    const path = await send(lunch(), T0);
    const r = await sync(phone, store, key, 'phone', T0 + 1000);
    expect(r.inbox).toMatchObject({ meals: 1, removed: 0, errors: [] });
    expect(store.files.has(path)).toBe(false);
    const [m] = await meals(phone);
    expect(m).toMatchObject({ id: mealId('', '', '2026-12-16-lunch'), at: '2026-12-16T12:15:00', updatedAt: T0, deviceId: 'phone' });
    expect(m.data.kcal).toBe(620);
    expect(store.files.has(devicePath('phone', '2026-12'))).toBe(true);

    // Another device gets it through normal sync, once.
    const mac = new HealthDB(`m-${Math.random()}`);
    await sync(mac, store, key, 'mac', T0 + 2000);
    expect((await meals(mac)).map((x) => x.id)).toEqual([m.id]);
  });

  it('a later block with the same ref replaces the meal, whatever order the files are read in', async () => {
    const { store, key, phone, send } = await setup();
    await send(lunch().replace('kcal: 620', 'kcal: 700').replace('12:15', '12:45'), T0 + 5000); // correction
    await send(lunch(), T0); // original, sent first
    await sync(phone, store, key, 'phone', T0 + 9000);
    const all = await meals(phone);
    expect(all).toHaveLength(1);
    expect(all[0].data.kcal).toBe(700);
    expect(all[0].at).toBe('2026-12-16T12:45:00');
  });

  it('an edit made in the app after sending wins; a correction sent later wins over it', async () => {
    const { store, key, phone, send } = await setup();
    await send(lunch(), T0);
    await sync(phone, store, key, 'phone', T0 + 1000);
    const [m] = await meals(phone);
    await phone.saveLocal([{ ...m, data: { ...m.data, kcal: 500 }, updatedAt: T0 + 2000 }]);

    await send(lunch(), T0); // the same message again (e.g. another device's stale copy)
    await sync(phone, store, key, 'phone', T0 + 3000);
    expect((await meals(phone))[0].data.kcal).toBe(500);

    await send(lunch().replace('kcal: 620', 'kcal: 650'), T0 + 4000);
    await sync(phone, store, key, 'phone', T0 + 5000);
    expect((await meals(phone))[0].data.kcal).toBe(650);
  });

  it('"delete: yes" removes a meal by its ref', async () => {
    const { store, key, phone, send } = await setup();
    await send(lunch(), T0);
    await sync(phone, store, key, 'phone', T0 + 1000);
    await send('#meal v1\nref: 2026-12-16-lunch\ndelete: yes', T0 + 4000);
    const r = await sync(phone, store, key, 'phone', T0 + 5000);
    expect(r.inbox.removed).toBe(1);
    expect(await meals(phone)).toHaveLength(0);
    expect((await phone.records.get(mealId('', '', '2026-12-16-lunch')))?.deleted).toBe(true);
  });

  it('two devices reading the same file before either deletes it make one meal, not two', async () => {
    const { store, key, phone, send } = await setup();
    const mac = new HealthDB(`m-${Math.random()}`);
    const path = await send(lunch(), T0);
    const copy = store.files.get(path)!;
    await sync(phone, store, key, 'phone', T0 + 1000);
    store.files.set(path, copy); // the mac listed the repo before the phone's delete landed
    await sync(mac, store, key, 'mac', T0 + 1500);
    await sync(phone, store, key, 'phone', T0 + 2000);
    expect(await meals(phone)).toHaveLength(1);
    expect(await meals(mac)).toHaveLength(1);
  });

  it('leaves a file it cannot open and still syncs', async () => {
    const { store, key, phone, send } = await setup();
    const path = await send(lunch(), T0);
    const moved = 'inbox/renamed.enc'; // the file path is bound into the encryption
    await store.write([{ path: moved, text: store.files.get(path)!.text }], 'x', [path]);
    const r = await sync(phone, store, key, 'phone', T0 + 1000);
    expect(r.inbox.errors).toHaveLength(1);
    expect(store.files.has(moved)).toBe(true);
    expect(await meals(phone)).toHaveLength(0);
  });

  it('pasting the same block by hand afterwards is skipped as already logged', async () => {
    const { store, key, phone, send } = await setup();
    await send(lunch(), T0);
    await sync(phone, store, key, 'phone', T0 + 1000);
    const plan = await planPaste(phone, parsePaste(lunch()), 'phone', '2026-12-16T20:00:00');
    expect(plan.map((p) => p.exists)).toEqual([true]);
  });

  it('only the private key opens a message', async () => {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const other = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
    const text = await sealInbox(pub, { v: 1, sentAt: 1, text: 'hi' }, 'inbox/a.enc');
    expect(text).not.toContain('hi"');
    expect((await openInbox(pair.privateKey, text, 'inbox/a.enc')).text).toBe('hi');
    await expect(openInbox(other.privateKey, text, 'inbox/a.enc')).rejects.toThrow();
  });
});

describe('ref and delete lines', () => {
  it('ref gives a stable id; delete needs a ref', () => {
    const a = parsePaste(lunch());
    const b = parsePaste(lunch().replace('12:15', '13:00').replace('rice;', 'noodles;'));
    expect(a.meals[0].ref).toBe('2026-12-16-lunch');
    expect(a.meals[0].data.note).toBeUndefined(); // ref isn't copied into the note
    expect(parsePaste('#meal v1\ndelete: yes').errors).toHaveLength(1);
    expect(parsePaste('#meal v1\nref: x\ndelete: yes')).toMatchObject({ meals: [], removals: ['x'], errors: [] });
    expect(mealId('a', 'b', 'r')).toBe(mealId('c', 'd', 'r'));
    expect(b.meals[0].ref).toBe(a.meals[0].ref);
  });
});

describe('notice text', () => {
  it('says what came in, or nothing', () => {
    const none = { meals: 0, labs: 0, weights: 0, removed: 0, errors: [] };
    expect(describeInbox(none)).toBe('');
    expect(describeInbox({ ...none, meals: 2 })).toBe('From Claude: added 2 meals');
    expect(describeInbox({ ...none, meals: 1, removed: 1 })).toBe('From Claude: added 1 meal, removed 1');
    expect(describeInbox({ ...none, errors: ['bad'] })).toBe('Claude inbox: bad');
  });
});
