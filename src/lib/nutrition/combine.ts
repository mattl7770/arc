/**
 * Combining meals, decided — which of a day's meals can become one, which one
 * survives, and what the result will read as (owner, device, 2026-09-23:
 * *"some way to easily combine multiple food logs that are the same meal"*).
 *
 * Pure and DB-free, like `remaining.ts` and `composite.ts`: the Eat tab reads
 * the plan to draw its sentence and its button, and `combineMeals`
 * (src/lib/db/repositories/nutrition.ts) runs the SAME plan before it writes, so
 * the sentence above the control and the write it performs cannot disagree.
 *
 * ## The rules, and why each one
 *
 * - **The earliest meal survives**, in the day list's own order — timed meals
 *   by minutes since the day began (his `dayStartsAt`, so with a 04:00 start a
 *   01:00 snack is later than a 22:00 dinner), untimed ones after them, then by
 *   when they were logged. Its id,
 *   its date and its time are the result's. "The earliest time" is the only
 *   default that needs no explaining: the meal started when its first part was
 *   eaten. Keeping that meal's ROW (not minting a new one) is what keeps every
 *   reference to it pointing at something. **One caller names the meal
 *   instead** (`keepId`): the auto-join (item 58), which always keeps the
 *   EXISTING meal — a food logged at 12:30 beside a 13:00 Lunch joins Lunch,
 *   and Lunch keeps its id, its 13:00 and its rating. A food logged near a
 *   meal never changes that meal's id or time; only a combine the user asked
 *   for picks by clock.
 * - **The name is the earliest meal's until the user types another** — the
 *   same rule the barcode scanner uses for a multi-scan meal (A4): the thing
 *   that started it names it, and a rename is one field away.
 * - **Same day only.** A meal belongs to one day's totals; combining across a
 *   boundary would silently move energy between days. The Eat tab only ever
 *   offers one day's meals, so this is the backstop, not the UI's rule.
 * - **Not while an estimate is pending (0057).** A queued estimate is applied
 *   with `replaceMealItems` onto ITS meal when it lands — onto a combined meal
 *   that would replace every other meal's items with the one estimate. So the
 *   waiting meal is refused, by name, until its numbers are in.
 * - **At most one recipe.** `meals.recipe_id` is how "times cooked" is counted
 *   (0031); a meal carries one. Two meals cooked from two different recipes
 *   combined into one would un-cook one of them, so they are refused rather
 *   than one being chosen silently. Two meals from the SAME recipe combine and
 *   keep it.
 */
import { dayStartMinutes } from '@/lib/db/date';

import { fmtInt } from './format';
import type { MealRow } from './types';

/** What the planner needs of a meal — a `MealRow` satisfies it. */
export type CombinableMeal = Pick<
  MealRow,
  'id' | 'date' | 'time' | 'name' | 'kcal' | 'recipe_id' | 'created_at'
>;

/** `"HH:MM"` → minutes since the logical day began, or null for junk. With the
 *  day starting at 04:00, 23:50 is 1190 and 00:20 is 1220: the same day, in
 *  eating order. `dayStartsAt` omitted reads the installed boundary. */
export function minutesIntoDay(time: string, dayStartsAt?: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  const start = dayStartMinutes(dayStartsAt);
  return (hours * 60 + minutes - start + 24 * 60) % (24 * 60);
}

/**
 * The day list's own order (`listTodayMeals`): timed meals by minutes since the
 * day began, untimed after them, then by when they were logged, then by id. The
 * first meal in this order is the one a combine keeps.
 *
 * By minutes since `dayStartsAt`, not by clock text (round 4, F1): with the day
 * starting at 04:00 a 01:00 snack belongs AFTER a 22:00 dinner, and sorting the
 * text put it first. The SQL in `listTodayMeals` computes the same key.
 */
export function mealListOrder(
  a: CombinableMeal,
  b: CombinableMeal,
  dayStartsAt?: string
): number {
  const aUntimed = a.time === null ? 1 : 0;
  const bUntimed = b.time === null ? 1 : 0;
  if (aUntimed !== bUntimed) return aUntimed - bUntimed;
  if (a.time !== b.time) {
    const at = minutesIntoDay(a.time ?? '', dayStartsAt) ?? -1;
    const bt = minutesIntoDay(b.time ?? '', dayStartsAt) ?? -1;
    if (at !== bt) return at - bt;
    return (a.time ?? '') < (b.time ?? '') ? -1 : 1;
  }
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** A plan that can be carried out. */
export type CombineOk<M extends CombinableMeal = CombinableMeal> = {
  kind: 'ok';
  /** The meal whose row, id, date and time the result keeps. */
  keep: M;
  /** The others, in list order — their rows go, their items move. */
  absorb: M[];
  count: number;
  /** The result's time: the kept meal's — the earliest, unless `keepId` named one. */
  time: string | null;
  /** The energy the chosen meals add up to now, over the ones that recorded
   *  any — and so the energy the result will carry. Null when none did. */
  kcal: number | null;
};

export type CombinePlan<M extends CombinableMeal = CombinableMeal> =
  /** Fewer than two chosen — nothing to combine yet. */
  | { kind: 'too-few'; count: number }
  /** Chosen, and not combinable; `reason` is the sentence the screen shows. */
  | { kind: 'refused'; reason: string }
  | CombineOk<M>;

/**
 * Plan a combine of `chosen` — every meal in it, in any order.
 *
 * `pending` is the set of meal ids still waiting on a queued estimate
 * (`pendingEstimateMealIds`); a chosen meal in it refuses the whole plan.
 *
 * `keepId`, when it names one of the chosen meals, is the meal that survives
 * in place of the earliest; the others are absorbed in list order. An id that
 * is not among them is ignored, and the earliest is kept.
 */
export function planCombine<M extends CombinableMeal>(
  chosen: readonly M[],
  pending: ReadonlySet<string> = new Set(),
  keepId: string | null = null,
  dayStartsAt?: string
): CombinePlan<M> {
  const unique = [...new Map(chosen.map((m) => [m.id, m])).values()];
  if (unique.length < 2) return { kind: 'too-few', count: unique.length };

  const sorted = [...unique].sort((a, b) => mealListOrder(a, b, dayStartsAt));
  const named = sorted.find((m) => m.id === keepId);
  const ordered = named ? [named, ...sorted.filter((m) => m !== named)] : sorted;
  const keep = ordered[0]!;

  if (ordered.some((m) => m.date !== keep.date)) {
    return {
      kind: 'refused',
      // The fact and the rule, once each. It used to state the rule twice, the
      // second time as its own consequence; slop pass 4,
      // docs/ai-slop-candidates-2026-09.md §11.
      reason: 'These were logged on different days, and a meal belongs to one day.',
    };
  }

  const waiting = ordered.find((m) => pending.has(m.id));
  if (waiting) {
    return {
      kind: 'refused',
      reason: `“${waiting.name}” is still waiting on its estimate. Combine it once its numbers are in.`,
    };
  }

  const cooked = ordered.filter((m) => m.recipe_id !== null);
  const first = cooked[0];
  const other = cooked.find((m) => m.recipe_id !== first?.recipe_id);
  if (first && other) {
    return {
      kind: 'refused',
      reason: `“${first.name}” and “${other.name}” were each cooked from a recipe, and a meal carries one recipe — so they stay separate.`,
    };
  }

  let kcal: number | null = null;
  for (const meal of ordered) {
    if (meal.kcal != null) kcal = (kcal ?? 0) + meal.kcal;
  }

  return {
    kind: 'ok',
    keep,
    absorb: ordered.slice(1),
    count: ordered.length,
    time: keep.time,
    kcal,
  };
}

/**
 * A combine refused before anything was written. Its message is a sentence the
 * Eat tab shows as it stands — the plan's own reason, or why the plan could not
 * be made — so the screen never has to show an exception's text.
 */
export class CombineRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'CombineRefused';
  }
}

/**
 * The name a combine writes: what was typed, trimmed — or, when the field is
 * untouched or emptied, the kept meal's own name. Never empty, because
 * `meals.name` is `NOT NULL` and nothing derives one.
 */
export function combinedName(typed: string | null, keep: CombinableMeal): string {
  const trimmed = (typed ?? '').trim();
  return trimmed === '' ? keep.name : trimmed;
}

/**
 * The consequence, in future tense, for the line above the control
 * (00-design-spec.md §5: a pending write states what it will do before it does
 * it). It names the name, the time and the energy, and says the day's total
 * does not move — which is the thing a person hesitating over this is checking.
 */
export function combineConsequence(plan: CombineOk, name: string): string {
  const when = plan.time !== null ? `at ${plan.time}` : 'with no time';
  const energy =
    plan.kcal !== null
      ? `${fmtInt(plan.kcal)} kcal, so the day’s total does not change`
      : 'no energy recorded';
  return `On combine: these ${plan.count} become one meal, “${name}”, ${when} — ${energy}. Their items and photos move into it.`;
}
