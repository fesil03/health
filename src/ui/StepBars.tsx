import { useState } from 'react';

export const ACTIVITY_COLOR = '#2FAFA6'; // checked against the dark surface: lightness, chroma, contrast

export interface Bar {
  key: string;
  label: string; // axis label, may be ''
  title: string; // full name for the readout, e.g. "Tue 17 Nov"
  value: number | null;
  detail?: string | null; // extra readout text, e.g. "8.6 km"
}

/** Round up to a tidy axis top: 12,000 / 16,000 / 20,000… */
function niceMax(v: number) {
  const step = v > 20000 ? 5000 : v > 8000 ? 4000 : 2000;
  return Math.max(step, Math.ceil(v / step) * step);
}

const W = 340;
const H = 150;
const TOP = 10;
const AXIS = 22; // room for the x labels
const RIGHT = 40; // room for the y labels

/**
 * Single-series column chart: 4px rounded tops, square at the baseline, 2px gaps, bars capped
 * at 24px. Tap, hover or focus a bar to read it; the readout starts on the last bar with data.
 */
export function StepBars({ bars, average, unit, testId }: { bars: Bar[]; average?: number | null; unit: string; testId?: string }) {
  const lastWithData = [...bars].reverse().find((b) => b.value != null)?.key ?? null;
  const [sel, setSel] = useState<string | null>(null);
  const active = bars.find((b) => b.key === (sel ?? lastWithData)) ?? null;

  const max = niceMax(Math.max(1, ...bars.map((b) => b.value ?? 0), average ?? 0));
  const plotW = W - RIGHT;
  const plotH = H - TOP - AXIS;
  const slot = plotW / bars.length;
  const barW = Math.min(24, slot - 2);
  const y = (v: number) => TOP + plotH - (v / max) * plotH;

  return (
    <div data-testid={testId}>
      <p className="mb-1 min-h-[2.5rem] text-sm" aria-live="polite">
        {active && (
          <>
            <span className="cond text-xl font-bold text-ink">
              {active.value == null ? 'No data' : `${Math.round(active.value).toLocaleString('en-US')} ${unit}`}
            </span>
            <span className="ml-2 text-steel">
              {active.title}
              {active.detail ? `, ${active.detail}` : ''}
            </span>
          </>
        )}
      </p>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="group" aria-label={`${unit} per bar`}>
        {/* gridlines: baseline, middle, top */}
        {[0, max / 2, max].map((g) => (
          <g key={g}>
            <line x1={0} x2={plotW} y1={y(g)} y2={y(g)} stroke="#2B3D5C" strokeWidth={1} />
            {/* the average's own label wins where the two would collide */}
            {(average == null || Math.abs(y(average) - 3 - (y(g) + 4)) > 11) && (
              <text x={plotW + 6} y={y(g) + 4} fontSize={10} fill="#7C899D">
                {g >= 1000 ? `${g / 1000}k` : g}
              </text>
            )}
          </g>
        ))}
        {bars.map((b, i) => {
          const x = i * slot + (slot - barW) / 2;
          const v = b.value ?? 0;
          const top = y(v);
          const h = TOP + plotH - top;
          const r = Math.min(4, barW / 2, h);
          const on = active?.key === b.key;
          return (
            <g
              key={b.key}
              tabIndex={0}
              role="img"
              aria-label={`${b.title}: ${b.value == null ? 'no data' : `${Math.round(b.value).toLocaleString('en-US')} ${unit}`}`}
              onPointerEnter={() => setSel(b.key)}
              onClick={() => setSel(b.key)}
              onFocus={() => setSel(b.key)}
              className="cursor-pointer outline-none"
            >
              {/* hit area: the whole slot, taller than the bar */}
              <rect x={i * slot} y={TOP} width={slot} height={plotH} fill="transparent" />
              {b.value != null && h > 0 && (
                <path
                  d={`M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + h} Z`}
                  fill={ACTIVITY_COLOR}
                  opacity={on ? 1 : 0.72}
                />
              )}
              {b.label && (
                <text x={i * slot + slot / 2} y={H - 6} fontSize={10} fill={on ? '#F2EFE6' : '#7C899D'} textAnchor="middle">
                  {b.label}
                </text>
              )}
            </g>
          );
        })}
        {average != null && (
          <g aria-hidden="true">
            <line x1={0} x2={plotW} y1={y(average)} y2={y(average)} stroke="#E9D9AE" strokeWidth={1} opacity={0.7} />
            <text x={plotW + 6} y={y(average) - 3} fontSize={10} fill="#E9D9AE">
              avg
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}
