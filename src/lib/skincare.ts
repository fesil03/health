// Night skincare: products used in turn, one per night (e.g. retinol A → retinal B → A → B).
// Each night has one fixed record, so ticking it on two devices doesn't count it twice.
// The product for tonight follows the last one actually used, so a skipped night doesn't
// throw the rotation off.
import type { HealthDB } from './db';
import { newRecord, type Ctx } from './log';
import type { HealthRecord, SkincareData } from './model';
import type { SkincarePlan, SkincareProduct } from './presets';
import { addDays, dayOf } from './time';

export const skincareId = (night: string) => `skincare:night:${night}`;

/** The night a time belongs to: until 04:00 it is still the evening before. */
export function nightOf(now: string): string {
  const day = dayOf(now);
  return Number(now.slice(11, 13)) < 4 ? addDays(day, -1) : day;
}

export interface NightPlan {
  night: string;
  /** Product due tonight, by rotation */
  due: SkincareProduct;
  /** What was actually used tonight, if ticked */
  done: HealthRecord<SkincareData> | null;
  /** Product due the next night, assuming tonight goes as ticked (or as due) */
  next: SkincareProduct;
  /** Uses of each product from the plan's start to its end (or so far) */
  counts: Map<string, number>;
  ended: boolean;
}

const nextAfter = (products: SkincareProduct[], productId: string | undefined) => {
  const i = products.findIndex((p) => p.id === productId);
  return products[i < 0 ? 0 : (i + 1) % products.length];
};

/** Works out tonight from the plan and every skincare record (deleted ones are ignored). */
export function planNight(plan: SkincarePlan, recs: HealthRecord[], night: string): NightPlan | null {
  if (!plan.active || !plan.products.length || night < plan.start) return null;
  const used = (recs.filter((r) => r.kind === 'skincare' && !r.deleted && r.day >= plan.start) as HealthRecord<SkincareData>[]).sort((a, b) =>
    a.day.localeCompare(b.day)
  );
  const before = used.filter((r) => r.day < night).at(-1);
  const due = nextAfter(plan.products, before?.data.productId);
  const done = used.find((r) => r.day === night) ?? null;
  const next = nextAfter(plan.products, done ? done.data.productId : due.id);
  const counts = new Map(plan.products.map((p) => [p.id, 0]));
  for (const r of used) if ((!plan.end || r.day <= plan.end) && counts.has(r.data.productId)) counts.set(r.data.productId, counts.get(r.data.productId)! + 1);
  return { night, due, done, next, counts, ended: !!plan.end && night > plan.end };
}

/** Ticks a product for a night, replacing whatever was ticked that night. */
export async function tickSkincare(ctx: Ctx, night: string, product: SkincareProduct): Promise<HealthRecord<SkincareData>> {
  const at = nightOf(ctx.at) === night ? ctx.at : `${night}T22:00:00`;
  const rec = { ...newRecord<SkincareData>({ ...ctx, at }, 'skincare', { productId: product.id, name: product.name }, skincareId(night)), day: night };
  await ctx.db.saveLocal([rec as HealthRecord]);
  return rec;
}

export async function skincareRecords(db: HealthDB): Promise<HealthRecord[]> {
  return db.records.where('kind').equals('skincare').toArray();
}
