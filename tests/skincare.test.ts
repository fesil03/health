import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { HealthDB } from '../src/lib/db';
import { buildClaudeSummary } from '../src/lib/forClaude';
import { dayLog, deleteRecord } from '../src/lib/log';
import { DEFAULT_PRESETS, loadPresets, savePreset } from '../src/lib/presets';
import { nightOf, planNight, skincareId, skincareRecords, tickSkincare } from '../src/lib/skincare';

const plan = DEFAULT_PRESETS.skincare;
const [A, B] = plan.products;
const freshDb = () => new HealthDB(`s-${Math.random()}`);
const ctx = (db: HealthDB, at: string, now = 1000) => ({ db, deviceId: 'phone', at, now });
const night = async (db: HealthDB, n: string) => planNight(plan, await skincareRecords(db), n)!;

describe('night skincare', () => {
  it('counts the hours after midnight as the night before', () => {
    expect(nightOf('2026-12-08T01:30:00')).toBe('2026-12-07');
    expect(nightOf('2026-12-08T04:00:00')).toBe('2026-12-08');
    expect(nightOf('2026-12-07T22:30:00')).toBe('2026-12-07');
  });

  it('starts with the first product and alternates A, B, A, B', async () => {
    const db = freshDb();
    expect((await night(db, '2026-12-07')).due.id).toBe(A.id);
    await tickSkincare(ctx(db, '2026-12-07T22:40:00'), '2026-12-07', A);
    const n1 = await night(db, '2026-12-07');
    expect(n1.done?.data.productId).toBe(A.id);
    expect(n1.next.id).toBe(B.id);
    expect((await night(db, '2026-12-08')).due.id).toBe(B.id);
    await tickSkincare(ctx(db, '2026-12-08T23:00:00'), '2026-12-08', B);
    expect((await night(db, '2026-12-09')).due.id).toBe(A.id);
  });

  it('keeps the order when a night is skipped', async () => {
    const db = freshDb();
    await tickSkincare(ctx(db, '2026-12-07T22:40:00'), '2026-12-07', A);
    // nothing on the 8th
    expect((await night(db, '2026-12-09')).due.id).toBe(B.id);
  });

  it('files a tick after midnight under its night, and one per night across devices', async () => {
    const db = freshDb();
    const r = await tickSkincare(ctx(db, '2026-12-08T00:30:00'), '2026-12-07', A);
    expect(r).toMatchObject({ id: skincareId('2026-12-07'), day: '2026-12-07', at: '2026-12-08T00:30:00' });
    // The other product ticked on another device the same night replaces it
    await tickSkincare({ ...ctx(db, '2026-12-08T00:35:00', 2000), deviceId: 'mac' }, '2026-12-07', B);
    const n = await night(db, '2026-12-07');
    expect(n.done?.data.productId).toBe(B.id);
    expect(n.counts.get(A.id)).toBe(0);
    expect(n.counts.get(B.id)).toBe(1);
    expect((await dayLog(db, '2026-12-07')).filter((x) => x.kind === 'skincare')).toHaveLength(1);
  });

  it('a past night ticked later gets an evening time', async () => {
    const db = freshDb();
    const r = await tickSkincare(ctx(db, '2026-12-10T09:00:00'), '2026-12-08', B);
    expect(r).toMatchObject({ day: '2026-12-08', at: '2026-12-08T22:00:00' });
  });

  it('unticking (a tombstone) puts the night back to due', async () => {
    const db = freshDb();
    const r = await tickSkincare(ctx(db, '2026-12-07T22:40:00'), '2026-12-07', A);
    await deleteRecord(db, 'phone', r, 3000);
    const n = await night(db, '2026-12-07');
    expect(n.done).toBeNull();
    expect(n.due.id).toBe(A.id);
  });

  it('counts uses within the plan and says when it has ended', async () => {
    const db = freshDb();
    await tickSkincare(ctx(db, '2026-12-06T22:00:00'), '2026-12-06', B); // before the plan: ignored
    await tickSkincare(ctx(db, '2026-12-07T22:00:00'), '2026-12-07', A);
    await tickSkincare(ctx(db, '2027-01-05T22:00:00'), '2027-01-05', B);
    await tickSkincare(ctx(db, '2027-01-06T22:00:00'), '2027-01-06', A); // after the end: not counted
    const n = await night(db, '2027-01-07');
    expect(n.ended).toBe(true);
    expect([n.counts.get(A.id), n.counts.get(B.id)]).toEqual([1, 1]);
    expect(planNight(plan, [], '2026-12-06')).toBeNull();
    expect(planNight({ ...plan, active: false }, [], '2026-12-07')).toBeNull();
  });

  it('syncs plan edits and shows in Copy for Claude', async () => {
    const db = freshDb();
    await savePreset(db, 'phone', 'skincare', { ...plan, perProduct: 12 });
    expect((await loadPresets(db)).skincare.perProduct).toBe(12);
    await tickSkincare(ctx(db, '2026-12-07T22:40:00'), '2026-12-07', A);
    const text = await buildClaudeSummary(db, DEFAULT_PRESETS, { from: '2026-12-07', to: '2026-12-07' });
    expect(text).toContain('Night skincare plan (2026-12-07 to 2027-01-05): CeraVe retinol (face, avoiding the eye area), then K-SECRET retinal cream');
    expect(text).toContain('- 22:40 Night skincare: CeraVe retinol');
  });
});
