// Daily steps, distance and active time: one steps_daily record per day (Samsung export or the
// watch bridge, which share the id samsung:steps_daily:<day>, so the fuller total wins).
import type { HealthDB } from './db';
import type { StepsData } from './model';
import { addDays } from './time';

export interface ActivityDay extends StepsData {
  day: string;
}

export async function loadActivity(db: HealthDB): Promise<Map<string, ActivityDay>> {
  const recs = await db.records.where('kind').equals('steps_daily').toArray();
  const out = new Map<string, ActivityDay>();
  for (const r of recs) {
    if (r.deleted) continue;
    const d = r.data as StepsData;
    const cur = out.get(r.day);
    if (!cur || d.steps > cur.steps) out.set(r.day, { ...d, day: r.day });
  }
  return out;
}

/** Average of the days that have data in [from, to], or null when none do. */
function avg(byDay: Map<string, ActivityDay>, from: string, to: string, pick: (d: ActivityDay) => number | null | undefined) {
  let sum = 0;
  let n = 0;
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const v = byDay.get(day);
    const x = v ? pick(v) : null;
    if (x != null) {
      sum += x;
      n++;
    }
  }
  return n ? { value: sum / n, days: n } : null;
}

export interface ActivityStats {
  today: ActivityDay | null;
  /** Averages leave out today, which is still running. */
  week: { value: number; days: number } | null;
  month: { value: number; days: number } | null;
  weekKm: { value: number; days: number } | null;
}

export function activityStats(byDay: Map<string, ActivityDay>, today: string): ActivityStats {
  const yesterday = addDays(today, -1);
  return {
    today: byDay.get(today) ?? null,
    week: avg(byDay, addDays(today, -7), yesterday, (d) => d.steps),
    month: avg(byDay, addDays(today, -30), yesterday, (d) => d.steps),
    weekKm: avg(byDay, addDays(today, -7), yesterday, (d) => (d.distanceM == null ? null : d.distanceM / 1000))
  };
}

/** The last n days ending today, oldest first; days without data have steps null. */
export function lastDays(byDay: Map<string, ActivityDay>, today: string, n: number): { day: string; data: ActivityDay | null }[] {
  return Array.from({ length: n }, (_, i) => {
    const day = addDays(today, i - (n - 1));
    return { day, data: byDay.get(day) ?? null };
  });
}

/** Average daily steps for each month of a year (null for months without data). */
export function monthlyAverages(byDay: Map<string, ActivityDay>, year: number): (number | null)[] {
  return Array.from({ length: 12 }, (_, m) => {
    const first = `${year}-${String(m + 1).padStart(2, '0')}-01`;
    const last = addDays(m === 11 ? `${year + 1}-01-01` : `${year}-${String(m + 2).padStart(2, '0')}-01`, -1);
    return avg(byDay, first, last, (d) => d.steps)?.value ?? null;
  });
}

export const fmtSteps = (n: number) => Math.round(n).toLocaleString('en-US');
export const fmtKm = (m: number | null | undefined) => (m == null ? null : `${(m / 1000).toFixed(1)} km`);
