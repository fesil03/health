import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { activityStats, lastDays, loadActivity, monthlyAverages } from '../src/lib/activity';
import { HealthDB } from '../src/lib/db';
import type { HealthRecord } from '../src/lib/model';

const steps = (day: string, n: number, extra: Record<string, unknown> = {}, id = `samsung:steps_daily:${day}`): HealthRecord => ({
  id,
  kind: 'steps_daily',
  day,
  at: `${day}T00:00:00`,
  updatedAt: 1,
  deviceId: 'x',
  source: 'samsung',
  data: { steps: n, distanceM: n * 0.7, ...extra }
});

describe('activity', () => {
  it('averages the days that have data, leaving out today', async () => {
    const db = new HealthDB(`a-${Math.random()}`);
    await db.saveLocal([
      steps('2026-11-26', 3000), // today, still running
      steps('2026-11-25', 8000, { activeMin: 42 }),
      steps('2026-11-24', 6000),
      // day 23 missing: not counted as zero
      steps('2026-11-19', 10000),
      steps('2026-11-18', 2000), // 8 days back: outside the week
      steps('2026-11-01', 9000)
    ]);
    const byDay = await loadActivity(db);
    const s = activityStats(byDay, '2026-11-26');
    expect(s.today?.steps).toBe(3000);
    expect(s.week).toEqual({ value: 8000, days: 3 });
    expect(s.month?.days).toBe(5);
    expect(s.month?.value).toBe((8000 + 6000 + 10000 + 2000 + 9000) / 5);
    expect(s.weekKm?.value).toBeCloseTo(5.6);

    const last = lastDays(byDay, '2026-11-26', 4);
    expect(last.map((d) => [d.day, d.data?.steps ?? null])).toEqual([
      ['2026-11-23', null],
      ['2026-11-24', 6000],
      ['2026-11-25', 8000],
      ['2026-11-26', 3000]
    ]);
  });

  it('gives a daily average per month, null for months without data', async () => {
    const db = new HealthDB(`a-${Math.random()}`);
    await db.saveLocal([steps('2026-02-01', 4000), steps('2026-02-28', 6000), steps('2026-12-31', 7000), steps('2027-01-01', 99999)]);
    const m = monthlyAverages(await loadActivity(db), 2026);
    expect(m[0]).toBeNull();
    expect(m[1]).toBe(5000);
    expect(m[11]).toBe(7000);
  });

  it('ignores deleted records', async () => {
    const db = new HealthDB(`a-${Math.random()}`);
    await db.saveLocal([{ ...steps('2026-11-25', 8000), deleted: true }]);
    expect((await loadActivity(db)).size).toBe(0);
  });
});
