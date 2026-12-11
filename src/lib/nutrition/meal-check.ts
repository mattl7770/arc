/**
 * A meal the offline queue filled in, waiting for him to check it (round 4,
 * L7; migration 0072).
 *
 * The owner's decision: *"Offline-queued meal lands on its own with a 'check'
 * mark until opened; any question the estimator would have asked waits on the
 * meal."* Three moments:
 *
 *   1. **Lands.** The drain applies the estimate as it always did and stamps
 *      `meals.estimate_check` with `{seen: false, questions}` — the questions
 *      the estimator returned, which used to be thrown away.
 *   2. **Opened.** The meal screen marks it seen: the row's mark goes. When
 *      there are no questions the column clears outright.
 *   3. **Answered or dismissed.** The questions wait on the meal screen. Answer
 *      opens the Adjust screen with the meal's own items as the review and the
 *      waiting questions over them — the same chips and the same arithmetic as
 *      an interactive estimate, so an answer costs no model call. Saving that
 *      review, or Dismiss, clears the column.
 *
 * Depends only on the {@link Database} interface, so db/nutrition-v2.test.mjs
 * runs it against node:sqlite.
 */
import type { Database } from '@/lib/db/database';

import type { EstimateQuestion, MealEstimate, MealEstimateItem } from './estimate';
import type { MealItemNode } from './composite';
import type { MealItemWithServing } from './types';

export type EstimateCheck = { seen: boolean; questions: EstimateQuestion[] };

/** The column, read strictly: anything unreadable is "nothing to check". */
export function parseEstimateCheck(raw: string | null | undefined): EstimateCheck | null {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EstimateCheck>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      seen: parsed.seen === true,
      questions: Array.isArray(parsed.questions) ? parsed.questions : [],
    };
  } catch {
    return null;
  }
}

/** Does the meal's row wear the check mark? Landed, and not yet opened. */
export function needsCheck(meal: { estimate_check?: string | null }): boolean {
  const check = parseEstimateCheck(meal.estimate_check);
  return check !== null && !check.seen;
}

/** The drain's stamp: landed, unseen, with whatever the estimator asked. */
export function markEstimateLanded(
  db: Database,
  mealId: string,
  questions: readonly EstimateQuestion[]
): void {
  const value: EstimateCheck = { seen: false, questions: [...questions] };
  db.run('UPDATE meals SET estimate_check = ? WHERE id = ?', [JSON.stringify(value), mealId]);
}

export function readEstimateCheck(db: Database, mealId: string): EstimateCheck | null {
  const row = db.get<{ estimate_check: string | null }>(
    'SELECT estimate_check FROM meals WHERE id = ?',
    [mealId]
  );
  return parseEstimateCheck(row?.estimate_check);
}

/**
 * The meal was opened: the mark goes. Questions stay until answered or
 * dismissed; with none, the column clears. Returns what is still waiting.
 * Writes nothing when there is nothing to change, so an ordinary meal's
 * `updated_at` never moves for being looked at.
 */
export function markEstimateCheckSeen(db: Database, mealId: string): EstimateCheck | null {
  const check = readEstimateCheck(db, mealId);
  if (check === null) return null;
  if (check.questions.length === 0) {
    clearEstimateCheck(db, mealId);
    return null;
  }
  if (!check.seen) {
    const next: EstimateCheck = { seen: true, questions: check.questions };
    db.run('UPDATE meals SET estimate_check = ? WHERE id = ?', [JSON.stringify(next), mealId]);
    return next;
  }
  return check;
}

/** Answered or dismissed: nothing waits on the meal any more. */
export function clearEstimateCheck(db: Database, mealId: string): void {
  db.run('UPDATE meals SET estimate_check = NULL WHERE id = ? AND estimate_check IS NOT NULL', [
    mealId,
  ]);
}

/**
 * The meal's items AS LOGGED, in the estimator's shape, so the Adjust screen
 * can build its review rows with the same builder an estimate uses
 * (`rowsFromEstimate`) and the waiting questions can act on them. Pure.
 *
 * The rows keep their catalog link (`foodId`) and confidence, so saving the
 * review without answering changes nothing about how an item is priced.
 */
export function estimateFromLogged(
  name: string,
  tree: readonly MealItemNode[],
  questions: readonly EstimateQuestion[]
): MealEstimate {
  const priced = (i: MealItemWithServing) => ({
    name: i.name,
    amount: i.amount,
    unit: i.unit,
    kcal: i.kcal ?? 0,
    protein_g: i.protein_g ?? 0,
    carbs_g: i.carbs_g ?? 0,
    fat_g: i.fat_g ?? 0,
    fiber_g: i.fiber_g,
    confidence: i.confidence ?? 'medium',
    foodId: i.food_id,
    micros: i.micros,
  });
  const pieces = (i: MealItemWithServing) =>
    i.serving_qty != null && i.piece_name != null
      ? { name: i.piece_name, count: i.serving_qty }
      : null;
  const items: MealEstimateItem[] = tree.map((node) =>
    node.kind === 'composite'
      ? {
          ...priced(node.item),
          kcal: null,
          protein_g: null,
          carbs_g: null,
          fat_g: null,
          amount: null,
          foodId: null,
          components: node.components.map(priced),
          pieces: pieces(node.item),
        }
      : {
          ...priced(node.item),
          kcal: node.item.kcal,
          protein_g: node.item.protein_g,
          carbs_g: node.item.carbs_g,
          fat_g: node.item.fat_g,
          components: null,
          pieces: pieces(node.item),
        }
  );
  return { title: name, items, notes: null, questions: [...questions] };
}
