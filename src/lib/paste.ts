// Parsers for the blocks Claude writes in the chat: `#meal v1`, `#labs v1` and `#weight v1`.
import type { BodyData, HealthRecord, LabData, LabMarker, MealData } from './model';
import { dayOf } from './time';

export interface ParsedMeal {
  at: string | null; // local naive; null = use "now"
  data: MealData;
  /** Stable name for this meal (`ref:` line). A later block with the same ref replaces it. */
  ref?: string;
}
export interface ParsedLabs {
  date: string;
  data: LabData;
}
export interface ParsedWeight {
  at: string;
  data: BodyData;
}
export interface PasteResult {
  meals: ParsedMeal[];
  labs: ParsedLabs[];
  weights: ParsedWeight[];
  /** Refs of meals to remove (`ref:` + `delete: yes`). Only the Claude inbox applies these. */
  removals: string[];
  errors: string[];
}

type Tag = 'meal' | 'labs' | 'weight';

const num = (s: string | undefined): number | null => {
  if (!s) return null;
  const m = /-?\d+(?:[.,]\d+)?/.exec(s.replace(/\s/g, ''));
  return m ? Number(m[0].replace(',', '.')) : null;
};
const yes = (s: string | undefined): boolean | null => {
  if (!s) return null;
  if (/^(y|yes|true|sim|s|1)$/i.test(s.trim())) return true;
  if (/^(n|no|false|não|nao|0)$/i.test(s.trim())) return false;
  return null;
};

/** "2026-11-07 13:14" / "2026-11-07T13:14" -> naive local. */
function parseTime(s: string | undefined): string | null {
  const m = /(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/.exec(s ?? '');
  if (!m) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4].padStart(2, '0')}:${m[5]}:00`;
}

/**
 * One weigh-in per line: "2026-09-03 08:12 | 72.4 | 18.5" (kg, then body fat %, which is optional).
 * Also takes 2026/09/03, no time (filed at 08:00), "kg"/"%" units, decimal commas, and tabs or ";".
 */
function parseWeightLine(line: string): ParsedWeight | string | null {
  const cells = line.split(/[|\t;]/).map((c) => c.trim()).filter(Boolean);
  const d = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2}))?/.exec(cells[0] ?? '');
  if (!d) return /^(date|data|-+)/i.test(cells[0] ?? '') ? null : `Couldn't read the date in "${line}". Use YYYY-MM-DD.`;
  const day = `${d[1]}-${d[2].padStart(2, '0')}-${d[3].padStart(2, '0')}`;
  const real = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== day) return `"${cells[0]}" isn't a real date.`;
  if (d[4] != null && (Number(d[4]) > 23 || Number(d[5]) > 59)) return `"${cells[0]}" isn't a real time.`;
  const at = `${day}T${(d[4] ?? '08').padStart(2, '0')}:${d[5] ?? '00'}:00`;
  // The weight may share the first cell with the date ("2026-09-03 08:12 72.4 kg")
  const rest = [cells[0].slice(d[0].length), ...cells.slice(1)].map((c) => c.trim()).filter(Boolean);
  const kg = num(rest[0]);
  const fat = num(rest[1]);
  if (kg == null || kg < 20 || kg > 300) return `No weight in kg found in "${line}".`;
  if (fat != null && (fat < 2 || fat > 70)) return `Body fat ${fat}% in "${line}" looks wrong.`;
  return { at, data: { kg, fatPct: fat } };
}

/** Splits text into blocks starting with #meal, #labs or #weight; tolerates code fences and full-width colons. */
function blocks(text: string): { tag: Tag; lines: string[] }[] {
  const out: { tag: Tag; lines: string[] }[] = [];
  let cur: { tag: Tag; lines: string[] } | null = null;
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    const line = raw.replace(/：/g, ':').trim();
    if (!line || line.startsWith('```')) continue;
    const head = /^#(meal|labs|weight)\b/i.exec(line);
    if (head) {
      cur = { tag: head[1].toLowerCase() as Tag, lines: [] };
      out.push(cur);
    } else if (cur) cur.lines.push(line);
  }
  return out;
}

function kv(lines: string[]): { map: Record<string, string>; rest: string[] } {
  const map: Record<string, string> = {};
  const rest: string[] = [];
  for (const l of lines) {
    const m = /^([a-z_ ]+?)\s*:\s*(.*)$/i.exec(l);
    if (m && !l.includes('|')) map[m[1].trim().toLowerCase().replace(/ /g, '_')] = m[2].trim();
    else rest.push(l);
  }
  return { map, rest };
}

const MEAL_KEYS = ['time', 'meal', 'items', 'kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g', 'oil_heavy', 'note', 'ref', 'delete'];

/** Id of a meal: from its ref when it has one, else from its time and items. */
export const mealId = (at: string, items: string, ref?: string) =>
  ref ? contentId('meal', `ref|${ref}`) : contentId('meal', `${at}|${items}`);

export function parsePaste(text: string): PasteResult {
  const res: PasteResult = { meals: [], labs: [], weights: [], removals: [], errors: [] };
  const found = blocks(text);
  if (!found.length) res.errors.push('No #meal, #labs or #weight block found.');
  for (const b of found) {
    if (b.tag === 'weight') {
      for (const l of b.lines) {
        const w = parseWeightLine(l);
        if (typeof w === 'string') res.errors.push(w);
        else if (w) res.weights.push(w);
      }
      continue;
    }
    const { map, rest } = kv(b.lines);
    if (b.tag === 'meal') {
      if (yes(map.delete)) {
        if (map.ref) res.removals.push(map.ref);
        else res.errors.push('A #meal block with "delete: yes" needs a "ref" line.');
        continue;
      }
      if (!map.items) {
        res.errors.push('A #meal block has no "items" line.');
        continue;
      }
      const extra = Object.entries(map)
        .filter(([k]) => !MEAL_KEYS.includes(k))
        .map(([k, v]) => `${k}: ${v}`);
      const note = [map.note, ...extra, ...rest].filter(Boolean).join('; ');
      res.meals.push({
        at: parseTime(map.time),
        data: {
          meal: map.meal || 'meal',
          items: map.items,
          kcal: num(map.kcal),
          proteinG: num(map.protein_g),
          carbsG: num(map.carbs_g),
          fatG: num(map.fat_g),
          fiberG: num(map.fiber_g),
          oilHeavy: yes(map.oil_heavy),
          ...(note ? { note } : {})
        },
        ...(map.ref ? { ref: map.ref } : {})
      });
    } else {
      const date = /(\d{4}-\d{2}-\d{2})/.exec(map.date ?? '')?.[1];
      if (!date) {
        res.errors.push('A #labs block has no valid "date: YYYY-MM-DD" line.');
        continue;
      }
      const markers: LabMarker[] = [];
      for (const l of rest) {
        const cells = l.split('|').map((c) => c.trim());
        if (cells.length < 2 || /^marker$/i.test(cells[0]) || /^-+$/.test(cells[0])) continue;
        const [marker, value = '', unit = '', lo, hi] = cells;
        markers.push({ marker, value, num: num(value), unit, refLow: num(lo), refHigh: num(hi) });
      }
      if (!markers.length) {
        res.errors.push(`The #labs block for ${date} has no marker rows.`);
        continue;
      }
      res.labs.push({ date, data: { lab: map.lab || 'Lab', markers } });
    }
  }
  return res;
}

/** Stable id from content, so pasting the same block twice doesn't duplicate it. */
export function contentId(prefix: string, s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return `${prefix}:${(h >>> 0).toString(36)}`;
}

export function pasteToRecords(p: PasteResult, deviceId: string, nowAt: string, now = Date.now()): HealthRecord[] {
  const out: HealthRecord[] = [];
  for (const m of p.meals) {
    const at = m.at ?? nowAt;
    out.push({
      id: mealId(at, m.data.items, m.ref),
      kind: 'meal',
      day: dayOf(at),
      at,
      updatedAt: now,
      deviceId,
      source: 'paste',
      data: m.data
    });
  }
  for (const l of p.labs) {
    out.push({
      id: contentId('lab', `${l.date}|${l.data.lab}`),
      kind: 'lab',
      day: l.date,
      at: `${l.date}T08:00:00`,
      updatedAt: now,
      deviceId,
      source: 'paste',
      data: l.data
    });
  }
  for (const w of p.weights) {
    out.push({
      id: contentId('body', `${w.at}|${w.data.kg}|${w.data.fatPct ?? ''}`),
      kind: 'body',
      day: dayOf(w.at),
      at: w.at,
      updatedAt: now,
      deviceId,
      source: 'paste',
      data: w.data
    });
  }
  return out;
}

export interface PastePlanItem {
  rec: HealthRecord;
  /** already in the app (and not deleted): skipped, so edits made in the app are kept */
  exists: boolean;
}

/** What a paste would add: every block with a flag for ones already logged. */
export async function planPaste(
  db: {
    records: {
      bulkGet(ids: string[]): Promise<(HealthRecord | undefined)[]>;
      where(index: string): { equals(key: unknown): { toArray(): Promise<HealthRecord[]> } };
    };
  },
  p: PasteResult,
  deviceId: string,
  nowAt: string,
  now = Date.now()
): Promise<PastePlanItem[]> {
  const recs = pasteToRecords(p, deviceId, nowAt, now);
  const existing = await db.records.bulkGet(recs.map((r) => r.id));
  const seen = new Set<string>();
  const out: PastePlanItem[] = [];
  for (const [i, rec] of recs.entries()) {
    let exists = !!existing[i] && !existing[i]!.deleted;
    // A weigh-in typed in by hand has a random id: also match the same weight on the same day.
    if (!exists && rec.kind === 'body') {
      const kg = (rec.data as BodyData).kg;
      const sameDay = await db.records.where('[kind+day]').equals(['body', rec.day]).toArray();
      exists = sameDay.some((r) => !r.deleted && Math.abs(((r.data as BodyData).kg ?? -1) - (kg ?? -2)) < 0.05);
    }
    if (seen.has(rec.id)) continue; // the same line pasted twice
    seen.add(rec.id);
    out.push({ rec, exists });
  }
  return out;
}

/** "2 meals, 1 lab result set and 30 weigh-ins" */
export function describeCounts(meals: number, labs: number, weights = 0): string {
  const parts = [];
  if (meals) parts.push(`${meals} ${meals === 1 ? 'meal' : 'meals'}`);
  if (labs) parts.push(`${labs} lab result ${labs === 1 ? 'set' : 'sets'}`);
  if (weights) parts.push(`${weights} ${weights === 1 ? 'weigh-in' : 'weigh-ins'}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
}
