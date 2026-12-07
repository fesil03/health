import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { activityStats, fmtKm, fmtSteps, lastDays, loadActivity, monthlyAverages } from '../lib/activity';
import { db } from '../lib/db';
import { todayLocal } from '../lib/time';
import { shortDay } from './format';
import { Chip } from './kit';
import { StepBars, type Bar } from './StepBars';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function Tile({ label, value, sub }: { label: string; value: string; sub?: string | null }) {
  return (
    <div>
      <p className="text-xs text-steel">{label}</p>
      <p className="cond text-2xl font-bold tabular-nums text-ink">{value}</p>
      {sub && <p className="text-xs text-steel">{sub}</p>}
    </div>
  );
}

/** Steps and distance from the watch: today, averages, the last 30 days and the year by month. */
export function Activity() {
  const byDay = useLiveQuery(() => loadActivity(db));
  const [view, setView] = useState<'month' | 'year'>('month');
  if (!byDay?.size) return null;

  const today = todayLocal();
  const s = activityStats(byDay, today);
  const year = Number(today.slice(0, 4));

  const days = lastDays(byDay, today, 30);
  const dayBars: Bar[] = days.map(({ day, data }, i) => ({
    key: day,
    label: i % 7 === 2 || i === days.length - 1 ? String(Number(day.slice(8))) : '',
    title: day === today ? 'Today so far' : shortDay(day),
    value: data?.steps ?? null,
    detail: [fmtKm(data?.distanceM), data?.activeMin != null ? `${data.activeMin} min active` : null].filter(Boolean).join(', ')
  }));
  const months = monthlyAverages(byDay, year);
  const monthBars: Bar[] = months.map((v, m) => ({
    key: `${year}-${m}`,
    label: MONTHS[m][0],
    title: `${MONTHS[m]} ${year}, daily average`,
    value: v
  }));
  const yearAvg = (() => {
    const vals = months.filter((v): v is number => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  })();

  return (
    <section className="section" aria-label="Activity">
      <h2 className="h2">Activity</h2>
      <div className="mb-4 grid grid-cols-3 gap-3" data-testid="activity-tiles">
        <Tile label="Today so far" value={s.today ? fmtSteps(s.today.steps) : '–'} sub={fmtKm(s.today?.distanceM)} />
        <Tile
          label="Last 7 days"
          value={s.week ? fmtSteps(s.week.value) : '–'}
          sub={s.weekKm ? `${s.weekKm.value.toFixed(1)} km a day` : 'a day'}
        />
        <Tile label="Last 30 days" value={s.month ? fmtSteps(s.month.value) : '–'} sub="a day" />
      </div>

      <div className="mb-2 flex gap-2" role="group" aria-label="Chart range">
        <Chip active={view === 'month'} onClick={() => setView('month')}>
          30 days
        </Chip>
        <Chip active={view === 'year'} onClick={() => setView('year')}>
          {year} by month
        </Chip>
      </div>
      {view === 'month' ? (
        <StepBars bars={dayBars} average={s.month?.value ?? null} unit="steps" testId="steps-30" />
      ) : (
        <StepBars bars={monthBars} average={yearAvg} unit="steps a day" testId="steps-year" />
      )}
      <p className="mt-1 text-xs text-steel-dim">The line is the average. Tap a bar to read it.</p>

      <details className="mt-2">
        <summary className="cursor-pointer text-sm text-steel">See the numbers</summary>
        <table className="mt-2 w-full text-sm" data-testid="steps-table">
          <thead className="text-left text-steel">
            <tr>
              <th className="pb-1 font-normal">Day</th>
              <th className="pb-1 text-right font-normal">Steps</th>
              <th className="pb-1 text-right font-normal">Distance</th>
            </tr>
          </thead>
          <tbody>
            {[...days].reverse().map(({ day, data }) => (
              <tr key={day} className="border-t border-dial-rule">
                <td className="py-1">{day === today ? 'Today' : shortDay(day)}</td>
                <td className="py-1 text-right tabular-nums">{data ? fmtSteps(data.steps) : '–'}</td>
                <td className="py-1 text-right tabular-nums">{fmtKm(data?.distanceM) ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
