import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import { deleteRecord } from '../lib/log';
import type { SkincarePlan, SkincareProduct } from '../lib/presets';
import { nightOf, planNight, skincareRecords, tickSkincare } from '../lib/skincare';
import { scheduleSync } from '../lib/syncClient';
import { addDays, nowNaive } from '../lib/time';
import { GlyphIcon } from './Glyphs';
import { shortDay } from './format';
import { useToast } from './kit';

function Tick({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full border-2 ${on ? 'border-lume bg-lume text-dial-deep' : 'border-steel-dim/60'}`}
    >
      {on && (
        <svg viewBox="0 0 16 16" className="h-4 w-4">
          <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  );
}

/**
 * The skincare product for the viewed night, with a tick. Until 04:00 the night isn't over, so
 * today's view and the day before both show tonight (the evening before).
 * Tapping another product records that one instead; tapping the ticked one unticks it.
 */
export function SkincareCard({ plan, day, deviceId }: { plan: SkincarePlan; day: string; deviceId: string }) {
  const toast = useToast();
  const tonight = nightOf(nowNaive());
  // After midnight, today and yesterday both point at the night still in progress
  const night = day >= tonight ? tonight : day;
  const p = useLiveQuery(async () => planNight(plan, await skincareRecords(db), night), [JSON.stringify(plan), night]);
  if (!p) return null;

  const title = night === tonight ? 'Skincare tonight' : night === addDays(tonight, -1) ? "Last night's skincare" : `Skincare, ${shortDay(night)}`;
  // The product due tonight first, then the others
  const rows = [p.due, ...plan.products.filter((x) => x.id !== p.due.id)];

  async function tap(x: SkincareProduct) {
    if (p!.done?.data.productId === x.id) {
      await deleteRecord(db, deviceId, p!.done);
      scheduleSync();
      return;
    }
    const rec = await tickSkincare({ db, deviceId, at: nowNaive() }, night, x);
    scheduleSync();
    toast({
      text: `${x.name} done`,
      actions: [{ label: 'Undo', run: () => void deleteRecord(db, deviceId, rec).then(() => scheduleSync()) }]
    });
  }

  return (
    <section className="section" aria-label={title} data-testid="skincare">
      <div className="mb-3 flex items-center gap-2">
        <GlyphIcon lane="skincare" />
        <h2 className="title">{title}</h2>
      </div>
      <ul className="space-y-2">
        {rows.map((x) => {
          const on = p.done?.data.productId === x.id;
          const isDue = x.id === p.due.id;
          const dim = !isDue && !on;
          return (
            <li key={x.id}>
              <button
                aria-pressed={on}
                aria-label={`${x.name}${on ? ', done' : isDue ? ', due tonight' : ''}`}
                onClick={() => void tap(x)}
                className={`flex w-full items-center gap-3 rounded-2xl border text-left active:bg-dial-raised ${
                  dim ? 'border-transparent px-3.5 py-2' : 'border-dial-rule p-3.5'
                } ${on ? 'border-lume/60' : ''}`}
              >
                <Tick on={on} />
                <span className="min-w-0 flex-1">
                  <span className={dim ? 'text-sm text-steel' : 'font-semibold text-ink'}>{x.name}</span>
                  {!dim && <span className="block text-sm text-steel">{x.how}</span>}
                  {dim && <span className="block text-xs text-steel-dim">Used this one instead? Tap it.</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {plan.products.length > 1 && <p className="meta mt-2.5">Next night: {p.next.name}</p>}
    </section>
  );
}
