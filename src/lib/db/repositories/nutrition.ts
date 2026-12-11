/**
 * The Nutrition sub-app's data layer: meals in, the day's intake out.
 *
 * Meals live in their own `meals` table (0002_nutrition.sql) — a record of what
 * was actually eaten — not in `log_entries` (whose type='meal' rows are
 * *planned* mission items on Home). Manual entry writes here today; the
 * photo / natural-language path (Phase 3, Coach) and meal templates will write
 * the same rows with their own `source`, so nothing here is manual-entry-shaped.
 *
 * Like every repository, this depends only on the {@link Database} interface —
 * never op-sqlite — so the same code runs on device and against node:sqlite in
 * db/nutrition.test.mjs.
 */
import type { Database, Scalar } from '../database';
import { dayStartMinutes, getDayStartsAt, localDaysList, todayISODate } from '../date';
import { newId } from '../id';
import type { DateString, TimeString } from '../types';
import { CombineRefused, combinedName, planCombine } from '@/lib/nutrition/combine';
import { assembleMealItems } from '@/lib/nutrition/composite';
import {
  type DayAlcohol,
  DRINK_PIECE,
  type DrinkKind,
  type DrinksInput,
  clampDrinks,
  drinkKindNamed,
  drinksFromGrams,
  drinksItem,
  isNightOutMealName,
  nightOutMealName,
} from '@/lib/nutrition/drinks';
import { isValidClock } from '@/lib/nutrition/meal-time';
import { ratedItems, withRatedItems } from '@/lib/nutrition/ratings';
import {
  type MicroKey,
  type Micros,
  mergeMicros,
  microsForAmount,
  parseMicros,
  scaleMicros,
  serializeMicros,
  sumMicros,
} from '@/lib/nutrition/micros';
import { mealNameFromItems, type NameableItem } from '@/lib/nutrition/meal-name';
import type {
  DayTotals,
  MealItemRow,
  MealItemWithServing,
  MealPhotoRow,
  MealRow,
  NewMeal,
  NewMealItem,
  NewMealItemComponent,
  NewMealPhoto,
  NewMealWithItems,
  NewNutritionTargets,
  NutritionHistoryDay,
  NutritionTargetsRow,
} from '@/lib/nutrition/types';

/** Persist one eaten meal; returns its id. Absent macros store as NULL. */
export function logMeal(db: Database, meal: NewMeal): string {
  const id = newId(db);
  db.run(
    `INSERT INTO meals (id, date, time, name, kcal, protein_g, carbs_g, fat_g, source, notes,
                        name_typed)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
    [
      id,
      meal.date,
      meal.time,
      meal.name,
      meal.kcal ?? null,
      meal.protein_g ?? null,
      meal.carbs_g ?? null,
      meal.fat_g ?? null,
      meal.notes ?? null,
      meal.name_typed === false ? 0 : 1,
    ]
  );
  return id;
}

/**
 * The day's meals in eating order — by minutes since the day began, untimed
 * meals last, ties by insertion. `date` is the logical day (todayISODate),
 * passed in so the headless tests are deterministic.
 *
 * Minutes since `dayStartsAt`, not clock text (round 4, F1): with the day
 * starting at 04:00, a 01:00 snack is the LAST thing eaten on that day and
 * sorts after a 22:00 dinner. The key is `mealListOrder`'s
 * (src/lib/nutrition/combine.ts), so the list and the meal a combine keeps
 * agree. `dayStartsAt` omitted reads the installed boundary.
 */
export function listTodayMeals(
  db: Database,
  date: string,
  dayStartsAt: string = getDayStartsAt()
): MealRow[] {
  return db.all<MealRow>(
    `SELECT * FROM meals WHERE date = ?
     ORDER BY (time IS NULL),
              (CAST(substr(time, 1, 2) AS INTEGER) * 60 + CAST(substr(time, 4, 2) AS INTEGER)
                 - ? + 1440) % 1440,
              time, created_at, id`,
    [date, dayStartMinutes(dayStartsAt)]
  );
}

/**
 * The timing of every meal filed under `from`..`to` (inclusive, `YYYY-MM-DD`) —
 * the four columns the Eat tab's expected intake curve learns from
 * (src/lib/nutrition/pace-curve.ts). An index range on `meals_date_idx`; at a
 * few meals a day, four weeks is about a hundred rows.
 */
export type MealTiming = {
  date: string;
  time: string | null;
  kcal: number | null;
  protein_g: number | null;
};

export function mealTimingBetween(db: Database, from: string, to: string): MealTiming[] {
  return db.all<MealTiming>(
    `SELECT date, time, kcal, protein_g FROM meals WHERE date >= ? AND date <= ? ORDER BY date, time`,
    [from, to]
  );
}

/**
 * Summed intake for the day's "Today" card. sum() skips NULL macros (a meal
 * with no recorded protein doesn't zero the day) and the coalesce makes an
 * empty day read as zeros rather than NULLs.
 */
export function todayTotals(db: Database, date: string): DayTotals {
  const row = db.get<DayTotals>(
    `SELECT
       coalesce(sum(kcal), 0)      AS kcal,
       coalesce(sum(protein_g), 0) AS protein_g,
       coalesce(sum(carbs_g), 0)   AS carbs_g,
       coalesce(sum(fat_g), 0)     AS fat_g,
       count(*)                    AS mealCount
     FROM meals WHERE date = ?`,
    [date]
  );
  return row ?? { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, mealCount: 0 };
}

/**
 * The first day a meal was ever logged, or null on a database that holds none —
 * the back bound of the history screen's day picker (C1).
 *
 * The picker needs a floor for the same reason app/water.tsx clips its by-day
 * list to `waterRecordStart`: without one the back arrow steps for ever through
 * days that never existed, and "Nothing logged on Tuesday" stops being a fact
 * about the record and becomes a fact about the calendar. `date` sorts
 * chronologically as text, which is the whole reason the schema stores it that
 * way, so this is `min()` and an index hit rather than a scan through rows.
 */
export function firstMealDate(db: Database): string | null {
  const row = db.get<{ date: string | null }>(`SELECT min(date) AS date FROM meals`);
  return row?.date ?? null;
}

export interface DayIntakePoint {
  date: string;
  kcal: number;
  protein_g: number;
  /**
   * How many meals were logged that day — the "has data" signal. Kept separate
   * from `kcal` because a meal can be saved with only a name (kcal NULL, summing
   * to 0), so a zero kcal total does NOT mean the day is empty.
   */
  mealCount: number;
}

/**
 * Daily kcal + protein + meal count for the last `days` calendar days, oldest ->
 * `today` inclusive, zero-filled for days with no meals — the Nutrition trend
 * chart's data source. `today` is injectable so the headless tests are
 * deterministic.
 */
export function dailyIntakeSeries(
  db: Database,
  days: number = 7,
  today: string = todayISODate()
): DayIntakePoint[] {
  const dates = localDaysList(today, days);
  const rows = db.all<{ date: string; kcal: number; protein_g: number; mealCount: number }>(
    `SELECT date,
            coalesce(sum(kcal), 0)      AS kcal,
            coalesce(sum(protein_g), 0) AS protein_g,
            count(*)                    AS mealCount
     FROM meals
     WHERE date >= ? AND date <= ?
     GROUP BY date`,
    [dates[0] ?? today, today]
  );
  const byDate = new Map(rows.map((r) => [r.date, r]));
  return dates.map((date) => {
    const row = byDate.get(date);
    return {
      date,
      kcal: row?.kcal ?? 0,
      protein_g: row?.protein_g ?? 0,
      mealCount: row?.mealCount ?? 0,
    };
  });
}

// === Itemized meals (0008: foods + meal_items) ===============================
//
// A meal MAY be itemized: child meal_items rows, each a food+portion snapshot.
// When a meal has items, its own kcal/macro columns are maintained as the item
// sums — recomputed inside the same transaction as every item change — which
// is exactly what keeps todayTotals / dailyIntakeSeries (above) and the
// Data-tab trend correct without touching them. These functions are the only
// writers of an itemized meal's totals; the manual-entry path (logMeal) never
// creates items, so the two kinds coexist. See docs/nutrition-subapp.md §3.

/** JS-side NULL-skipping sum: absent everywhere → NULL, else sum of knowns. */
function sumOrNull(values: (number | null | undefined)[]): number | null {
  let sum: number | null = null;
  for (const v of values) {
    if (v != null) sum = (sum ?? 0) + v;
  }
  return sum;
}

/** A composite header (0058) — an item supplied with parts beneath it. */
function isCompositeInput(item: NewMealItem): boolean {
  return Array.isArray(item.components) && item.components.length > 0;
}

/**
 * The rows that carry NUMBERS, flattened out of a supplied tree (0058).
 *
 * A composite HEADER contributes nothing — its macros are NULL by invariant 2
 * — so every place that sums a supplied list sums this instead. One helper, so
 * the two places that pre-compute a meal's totals cannot disagree with the
 * `is_composite = 0` filter the recompute uses.
 */
function leafItems(items: NewMealItem[]): NewMealItemComponent[] {
  return items.flatMap((item) => (isCompositeInput(item) ? (item.components ?? []) : [item]));
}

function insertMealItem(
  db: Database,
  mealId: string,
  item: NewMealItem,
  /** The composite this row is a part of, or null for a top-level row. */
  parentItemId: string | null = null
): string {
  const id = newId(db);
  // A HEADER carries no numbers of its own (0058, invariant 2). Not "we ignore
  // them at read time" — they are never written, so a query that forgets the
  // is_composite filter under-counts by zero instead of doubling the pizza.
  const header = parentItemId === null && isCompositeInput(item);
  // A header MAY carry a COUNT of what it is (0059): `serving_qty` and the noun
  // it counts. That is a fact about the whole dish, not a number that sums, so
  // invariant 2 does not reach it — no sum anywhere reads `serving_qty`, and the
  // only two non-display readers inner-join on `food_id`, which a header lacks.
  //
  // The pair is written only WHOLE. A noun with no count names nothing, so
  // `piece_name` rides on a non-null `serving_qty`; on a part it is always
  // NULL — a slice is not a fraction of the cheese.
  //
  // A PLAIN top-level item may carry the pair too (2026-09-25, the owner:
  // *"read them as a count too: '2 eggs'"*). The two vocabularies still never
  // share a MEANING: with `piece_name` set, `serving_qty` counts pieces; with it
  // NULL, it counts the catalog food's serving through the live join, exactly
  // as before. Every reader keys off `piece_name` to tell which (`portionLabel`,
  // the recents rails, meal-detail's editor, the template copy).
  const count = item.serving_qty ?? null;
  const noun = item.piece_name?.trim() || null;
  const pieceName = parentItemId === null && count != null ? noun : null;
  db.run(
    `INSERT INTO meal_items (id, meal_id, food_id, name, amount, unit, serving_qty,
       kcal, protein_g, carbs_g, fat_g, fiber_g, confidence, micros,
       parent_item_id, is_composite, piece_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      mealId,
      // A header is a dish, not a catalog food: grounding never prices one
      // (groundMealEstimate skips an item that has components), so it carries
      // no food_id to mislead a later re-price.
      header ? null : (item.food_id ?? null),
      item.name,
      // Invariant 5: the amount IS summable, so a header keeps its own null and
      // the reader derives the total from the parts.
      header ? null : (item.amount ?? null),
      // Absent unit is grams (0047) — every item logged before that column
      // existed was grams, and so is every caller that never states one.
      item.unit ?? 'g',
      count,
      header ? null : (item.kcal ?? null),
      header ? null : (item.protein_g ?? null),
      header ? null : (item.carbs_g ?? null),
      header ? null : (item.fat_g ?? null),
      header ? null : (item.fiber_g ?? null),
      header ? null : (item.confidence ?? null),
      header ? null : (item.micros ?? null),
      parentItemId,
      header ? 1 : 0,
      pieceName,
    ]
  );
  if (header) {
    for (const component of item.components ?? []) {
      insertMealItem(db, mealId, component, id);
    }
  }
  return id;
}

/**
 * Re-derive a meal's macro columns from its items. SQLite's sum() already
 * NULL-skips (and yields NULL over zero rows), so a meal emptied of items
 * returns to free-form NULLs — "not recorded", never a fake 0. Callers wrap
 * this in the same transaction as the item change.
 */
function recomputeMealTotals(db: Database, mealId: string): void {
  // `AND is_composite = 0` — CHILDREN ONLY (0058). A composite header's macros
  // are already NULL, so this filter is the second belt rather than the first;
  // it is here so the intent is legible at the call site and so the query stays
  // right if a header ever acquires a number.
  db.run(
    `UPDATE meals SET
       kcal      = (SELECT sum(kcal)      FROM meal_items WHERE meal_id = ? AND is_composite = 0),
       protein_g = (SELECT sum(protein_g) FROM meal_items WHERE meal_id = ? AND is_composite = 0),
       carbs_g   = (SELECT sum(carbs_g)   FROM meal_items WHERE meal_id = ? AND is_composite = 0),
       fat_g     = (SELECT sum(fat_g)     FROM meal_items WHERE meal_id = ? AND is_composite = 0)
     WHERE id = ?`,
    [mealId, mealId, mealId, mealId, mealId]
  );
}

/**
 * Persist a meal and its items in one transaction — a CHECK violation on any
 * item rolls the whole meal back (the workout+sets pattern). The meal's macro
 * columns are written as the item sums up front, so a reader that lands
 * between commits still never sees a half-summed meal.
 */
export function logMealWithItems(
  db: Database,
  meal: NewMealWithItems
): { mealId: string; itemIds: string[] } {
  const mealId = newId(db);
  const itemIds: string[] = [];
  db.transaction(() => {
    db.run(
      `INSERT INTO meals (id, date, time, name, kcal, protein_g, carbs_g, fat_g, source, notes,
                          recipe_id, name_typed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        mealId,
        meal.date,
        meal.time,
        meal.name,
        // Leaves only — a composite header contributes nothing (0058).
        sumOrNull(leafItems(meal.items).map((i) => i.kcal)),
        sumOrNull(leafItems(meal.items).map((i) => i.protein_g)),
        sumOrNull(leafItems(meal.items).map((i) => i.carbs_g)),
        sumOrNull(leafItems(meal.items).map((i) => i.fat_g)),
        meal.source ?? 'manual',
        meal.notes ?? null,
        meal.recipe_id ?? null,
        meal.name_typed === true ? 1 : 0,
      ]
    );
    for (const item of meal.items) itemIds.push(insertMealItem(db, mealId, item));
  });
  return { mealId, itemIds };
}

/**
 * Append one item to a meal and fold it into the meal's totals.
 *
 * If the meal was FREE-FORM with typed totals (manual entry), the first added
 * item would otherwise hand ownership of the totals to the items and silently
 * destroy what the user typed — so those totals are first preserved as their
 * own "(as logged)" item. The egg you forgot adds to the 800-kcal dinner; it
 * doesn't replace it.
 */
export function addMealItem(db: Database, mealId: string, item: NewMealItem): string {
  let id = '';
  db.transaction(() => {
    const existing = db.get<{ n: number }>(
      'SELECT count(*) AS n FROM meal_items WHERE meal_id = ?',
      [mealId]
    );
    if ((existing?.n ?? 0) === 0) {
      const meal = getMeal(db, mealId);
      if (
        meal &&
        (meal.kcal !== null ||
          meal.protein_g !== null ||
          meal.carbs_g !== null ||
          meal.fat_g !== null)
      ) {
        insertMealItem(db, mealId, {
          name: `${meal.name} (as logged)`,
          kcal: meal.kcal,
          protein_g: meal.protein_g,
          carbs_g: meal.carbs_g,
          fat_g: meal.fat_g,
        });
      }
    }
    id = insertMealItem(db, mealId, item);
    recomputeMealTotals(db, mealId);
  });
  return id;
}

/** Rewrite an item's portion + macro snapshot (the caller re-scales via
 * src/lib/nutrition/servings.ts) and re-derive the meal's totals.
 *
 * **The caller says what `serving_qty` counts** (2026-09-25). With no
 * `piece_name`, it is the catalog food's SERVING count, and the noun is cleared:
 * a noun left beside a serving count would read it as pieces — `2 × '3 slices'`
 * printed as `2 slices`. With one, it is a count of PIECES, and the pair is
 * written whole: that is meal-detail's grams edit on `2 eggs`, which re-prices
 * the eggs and keeps the count (bigger eggs, not more of them). A count that
 * CHANGES is {@link setItemCount}'s, which scales the row with it. The pair is
 * kept only where {@link insertMealItem} would keep it — a top-level row with a
 * count — so a part never gains a noun here either. */
export function updateMealItemPortion(
  db: Database,
  itemId: string,
  portion: Pick<
    NewMealItem,
    'amount' | 'serving_qty' | 'kcal' | 'protein_g' | 'carbs_g' | 'fat_g' | 'fiber_g' | 'micros'
  > & { piece_name?: string | null }
): void {
  const row = db.get<{ meal_id: string; parent_item_id: string | null }>(
    'SELECT meal_id, parent_item_id FROM meal_items WHERE id = ?',
    [itemId]
  );
  if (!row) return;
  const count = portion.serving_qty ?? null;
  const noun =
    row.parent_item_id === null && count != null ? portion.piece_name?.trim() || null : null;
  db.transaction(() => {
    // `unit` is deliberately absent: re-portioning answers "how much", and a
    // portion does not change what it is measured in (see rescaleLoggedItem).
    db.run(
      `UPDATE meal_items SET amount = ?, serving_qty = ?, piece_name = ?, kcal = ?,
         protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, micros = ?
       WHERE id = ?`,
      [
        portion.amount ?? null,
        count,
        noun,
        portion.kcal ?? null,
        portion.protein_g ?? null,
        portion.carbs_g ?? null,
        portion.fat_g ?? null,
        portion.fiber_g ?? null,
        portion.micros ?? null,
        itemId,
      ]
    );
    recomputeMealTotals(db, row.meal_id);
  });
}

/**
 * Replace a meal's ENTIRE item list in one transaction, then re-derive its
 * totals. Returns the new item ids.
 *
 * Written for the plain-text AI revision (`app/meal-revise.tsx`, owner request
 * 2026-08-12: *"Actually, that was cooked in olive oil not butter"*), where the
 * model returns the whole corrected list rather than a patch. Wholesale
 * replacement is the honest shape for that: an instruction like "that was olive
 * oil, not butter" can remove one item, add another and re-price a third, and a
 * diff applied item-by-item would have to guess which of those it was doing.
 *
 * **Nothing outside `meal_items` moves.** The meal's identity, date, time,
 * name, notes, `source` and `recipe_id` are the user's, and a revision to what
 * was in the bowl is not permission to restamp any of them. The totals follow
 * because they are DERIVED from the items — `recomputeMealTotals` in the same
 * transaction, so no reader can land on a half-summed meal.
 *
 * **An empty list is refused, not honoured.** Deleting every item silently
 * returns the meal to free-form NULL totals, which looks identical to a meal
 * nobody priced — so a revision that resolves to nothing throws and the caller
 * keeps what it had. Emptying a meal is what `removeMealItem` and Delete are
 * for, and both are deliberate acts on this screen.
 */
export function replaceMealItems(db: Database, mealId: string, items: NewMealItem[]): string[] {
  if (items.length === 0) {
    throw new Error('a revision must leave at least one item — delete the meal instead');
  }
  const itemIds: string[] = [];
  db.transaction(() => {
    db.run('DELETE FROM meal_items WHERE meal_id = ?', [mealId]);
    for (const item of items) itemIds.push(insertMealItem(db, mealId, item));
    recomputeMealTotals(db, mealId);
  });
  return itemIds;
}

/**
 * Remove one item; the meal's totals follow (all-NULL once emptied).
 *
 * Removing a composite HEADER takes its parts with it, by the 0058 FK cascade
 * (`PRAGMA foreign_keys = ON`, CLAUDE.md §9). Removing the LAST part of a
 * composite removes the composite too — invariant 4: a header over nothing is a
 * row named "Pepperoni pizza" with no numbers, which is indistinguishable from
 * an unpriced item and would silently drop the meal out of countdown mode.
 */
export function removeMealItem(db: Database, itemId: string): void {
  const row = db.get<{ meal_id: string; parent_item_id: string | null }>(
    'SELECT meal_id, parent_item_id FROM meal_items WHERE id = ?',
    [itemId]
  );
  if (!row) return;
  db.transaction(() => {
    db.run('DELETE FROM meal_items WHERE id = ?', [itemId]);
    if (row.parent_item_id !== null) {
      const left = db.get<{ n: number }>(
        'SELECT count(*) AS n FROM meal_items WHERE parent_item_id = ?',
        [row.parent_item_id]
      );
      if ((left?.n ?? 0) === 0) db.run('DELETE FROM meal_items WHERE id = ?', [row.parent_item_id]);
    }
    recomputeMealTotals(db, row.meal_id);
  });
}

/**
 * "I ate half the pizza": multiply every component of one composite by
 * `factor` — amount, macros and micros — in one transaction (0058).
 *
 * **Proportional is the only honest reading.** Halving the crust and not the
 * cheese would be a claim about *which* half, which nothing knows.
 *
 * **Nothing is rounded on write.** The macro columns are `real` and rendering
 * rounds, so ×0.5 then ×2 returns exactly where it started. Round here and the
 * pizza loses a gram every time the owner changes his mind.
 *
 * **It scales the components' CURRENT values, not a hidden original.** There is
 * no base column and there should not be one: the current state is the only
 * state the record has, and a hidden original would make the visible numbers
 * stop being the record. So a part corrected by hand first (the pepperoni taken
 * off half) is halved from the corrected number, which is the owner's own
 * answer to this question.
 *
 * **The COUNT moves with the parts (0059).** A count is a fact about the whole
 * dish, so whatever scales the whole scales it: half of six slices is three, and
 * a third of eight is the honest 2.7. The correspondence the count declares —
 * "the parts, as they stand, are N pieces" — is preserved by scaling both, which
 * is exactly what keeps `kcal ÷ serving_qty` constant across any run of chips.
 *
 * **…except when the dish was re-WEIGHED (`keepCount`, 2026-10-21 review).**
 * The ½ ⅓ ¼ chips say "I ate a share", and a share of eight slices is fewer
 * slices. Typing the whole dish's weight (meal-detail's Whole dish field) says
 * "it weighed this much": the same eight slices, each heavier or lighter — the
 * rule `setCompositeCount` states for a part corrected by hand ("you still ate
 * three slices, they were lighter"). So that path keeps the count, and the
 * grams per piece, which is derived, moves instead.
 */
export function scaleCompositeItem(
  db: Database,
  parentItemId: string,
  factor: number,
  opts: { keepCount?: boolean } = {}
): void {
  if (!Number.isFinite(factor) || factor <= 0) {
    throw new Error(`scaleCompositeItem: ${factor} is not a portion of anything.`);
  }
  const parent = db.get<{ meal_id: string; is_composite: number }>(
    'SELECT meal_id, is_composite FROM meal_items WHERE id = ?',
    [parentItemId]
  );
  if (!parent || parent.is_composite !== 1) return;
  const components = db.all<MealItemRow>(
    'SELECT * FROM meal_items WHERE parent_item_id = ? ORDER BY created_at, rowid',
    [parentItemId]
  );
  db.transaction(() => {
    for (const c of components) {
      const s = (v: number | null): number | null => (v == null ? null : v * factor);
      db.run(
        // `piece_name = NULL` beside `serving_qty = NULL`: a part never carries
        // the pair — a slice is not a fraction of the cheese (0059).
        `UPDATE meal_items SET amount = ?, serving_qty = NULL, piece_name = NULL, kcal = ?,
           protein_g = ?, carbs_g = ?, fat_g = ?, fiber_g = ?, micros = ?
         WHERE id = ?`,
        [
          // A component with no amount still scales its macros — an "≈300 kcal"
          // part has no portion to move, but it is still half as much food.
          s(c.amount),
          s(c.kcal),
          s(c.protein_g),
          s(c.carbs_g),
          s(c.fat_g),
          s(c.fiber_g),
          serializeMicros(scaleMicros(parseMicros(c.micros), factor)),
          c.id,
        ]
      );
    }
    // The header's count, where it has one — unless the dish was re-weighed.
    // Nothing is rounded here either, for the same reason: ×0.5 then ×2 must
    // return to exactly 8.
    if (!opts.keepCount) {
      db.run(
        'UPDATE meal_items SET serving_qty = serving_qty * ? WHERE id = ? AND serving_qty IS NOT NULL',
        [factor, parentItemId]
      );
    }
    recomputeMealTotals(db, parent.meal_id);
  });
}

/**
 * The count on a composite header — "this pizza is 8 slices", then "I ate 3"
 * (0059, backlog "Slices as a food unit").
 *
 * **The first count DECLARES; every later one PRESERVES.** A composite's parts
 * are the whole dish as the model priced it, so a count typed onto an UNCOUNTED
 * composite can only mean *"what is priced here is N pieces"* — never *"I ate
 * N"*. Taking it the second way on a photographed whole pizza would write
 * `3 × slice` over eight slices of macros and count the whole pizza into the
 * day: the headline disagreeing with the parts, which 0058 built two belts to
 * make impossible. So:
 *
 * - **no count yet** → write the pair, scale NOTHING. Every part and the meal's
 *   own kcal come out byte-identical.
 * - **already counted** → scale every part by `count / current` and then write
 *   the count outright, so 3 → 4 → 3 lands on exactly 3 rather than on a product
 *   of two floats.
 *
 * The grams-per-piece is never stored — it is `amount ÷ serving_qty`, derived
 * every render. A stored copy would disagree with the first the moment a part
 * was hand-edited, which is the one edit allowed to move it (a part correction
 * never moves its siblings and never pushes back onto the parent: you still ate
 * three slices, they were lighter).
 */
export function setCompositeCount(
  db: Database,
  parentItemId: string,
  count: number,
  pieceName?: string
): void {
  if (!Number.isFinite(count) || count <= 0) {
    throw new Error(`setCompositeCount: ${count} is not a count of anything.`);
  }
  const parent = db.get<{
    serving_qty: number | null;
    piece_name: string | null;
    is_composite: number;
  }>('SELECT serving_qty, piece_name, is_composite FROM meal_items WHERE id = ?', [parentItemId]);
  if (!parent || parent.is_composite !== 1) return;
  // A count needs a noun to read as a count at all, so a declaration that names
  // none gets the neutral `piece` and the noun control renames it. A re-count
  // that names none keeps the noun the dish already has.
  const given = pieceName?.trim();
  const noun = given !== undefined && given !== '' ? given : (parent.piece_name ?? 'piece');
  const current = parent.serving_qty;
  if (current != null && current > 0) {
    // Counted already: the parts follow the count, so the two keep describing
    // the same food. `scaleCompositeItem` moves the count too, which is why the
    // explicit write below is what settles the final value.
    scaleCompositeItem(db, parentItemId, count / current);
  }
  db.run('UPDATE meal_items SET serving_qty = ?, piece_name = ? WHERE id = ?', [
    count,
    noun,
    parentItemId,
  ]);
}

/**
 * Clear a composite's count, scaling nothing (0059).
 *
 * The route back from a count that was wrong — the model said 8, the pizza was
 * 6. Empty means "no count", so the NEXT number declares afresh and moves
 * nothing; re-declaring by typing over the 8 would scale the parts by 6/8 on a
 * dish that was never eight slices. The parts are untouched here because
 * forgetting how many pieces a dish was is not eating any of it.
 */
export function clearCompositeCount(db: Database, parentItemId: string): void {
  db.run(
    'UPDATE meal_items SET serving_qty = NULL, piece_name = NULL WHERE id = ? AND is_composite = 1',
    [parentItemId]
  );
}

/**
 * The count on ANY top-level item — a composite header (`setCompositeCount`,
 * unchanged) or, since 2026-09-25, a PLAIN item counted in its own pieces:
 * `2 eggs`, then "I ate 3" (the owner: *"read them as a count too"*).
 *
 * The same principle as the dish's, applied to one row: the first count
 * DECLARES what the portion, as it stands, is — nothing scales — and every later
 * one PRESERVES that by scaling the row itself (amount, macros, fiber, micros)
 * by `count / current`, then writing the count outright so 2 → 3 → 2 lands on
 * exactly 2. Proportional, from the row's CURRENT values, and unrounded, for
 * `scaleCompositeItem`'s reasons.
 *
 * **Which count is "current" is the noun's call.** A plain item's `serving_qty`
 * WITHOUT a `piece_name` is a count of the catalog food's SERVING (`2 × 1 egg`)
 * — another vocabulary — so it is not a count to scale from: a first piece count
 * on such a row declares, and the serving count it replaces is the same portion
 * said in pieces. A part never takes a count (a slice is not a fraction of the
 * cheese), so a part id is refused by doing nothing.
 */
export function setItemCount(
  db: Database,
  itemId: string,
  count: number,
  pieceName?: string
): void {
  if (!Number.isFinite(count) || count <= 0) {
    throw new Error(`setItemCount: ${count} is not a count of anything.`);
  }
  const row = db.get<MealItemRow>('SELECT * FROM meal_items WHERE id = ?', [itemId]);
  if (!row || row.parent_item_id !== null) return;
  if (row.is_composite === 1) {
    setCompositeCount(db, itemId, count, pieceName);
    return;
  }
  const given = pieceName?.trim();
  const noun = given !== undefined && given !== '' ? given : (row.piece_name ?? 'piece');
  const current = row.piece_name != null ? row.serving_qty : null;
  db.transaction(() => {
    if (current != null && current > 0) {
      const factor = count / current;
      const s = (v: number | null): number | null => (v == null ? null : v * factor);
      db.run(
        `UPDATE meal_items SET amount = ?, kcal = ?, protein_g = ?, carbs_g = ?, fat_g = ?,
           fiber_g = ?, micros = ?
         WHERE id = ?`,
        [
          s(row.amount),
          s(row.kcal),
          s(row.protein_g),
          s(row.carbs_g),
          s(row.fat_g),
          s(row.fiber_g),
          serializeMicros(scaleMicros(parseMicros(row.micros), factor)),
          itemId,
        ]
      );
    }
    db.run('UPDATE meal_items SET serving_qty = ?, piece_name = ? WHERE id = ?', [
      count,
      noun,
      itemId,
    ]);
    recomputeMealTotals(db, row.meal_id);
  });
}

/**
 * Clear a top-level item's count of pieces, scaling nothing — a composite's
 * (`clearCompositeCount`) or a plain item's (2026-09-25). The portion stays
 * exactly where it is and reads in grams again: forgetting how many eggs it
 * was is not eating any fewer of them. A plain item's SERVING count (no noun)
 * is not a piece count and is left alone.
 */
export function clearItemCount(db: Database, itemId: string): void {
  db.run(
    `UPDATE meal_items SET serving_qty = NULL, piece_name = NULL
     WHERE id = ? AND parent_item_id IS NULL AND (is_composite = 1 OR piece_name IS NOT NULL)`,
    [itemId]
  );
}

/** A meal's items in logged order, each joined with its catalog food's
 * serving name (NULL for free-form items or a since-deleted food). */
export function listMealItems(db: Database, mealId: string): MealItemWithServing[] {
  return db.all<MealItemWithServing>(
    `SELECT mi.*, f.serving_name AS food_serving_name
     FROM meal_items mi
     LEFT JOIN foods f ON f.id = mi.food_id
     WHERE mi.meal_id = ?
     ORDER BY mi.created_at, mi.rowid`,
    [mealId]
  );
}

/**
 * meal_id → item count for one day — the "Eaten today" list's "· N items".
 *
 * `AND mi.parent_item_id IS NULL` — **a different filter from the sums, for a
 * different question** (0058). The sums want LEAVES, because leaves carry the
 * numbers; this tally wants what the collapsed ledger DRAWS, which is one row
 * per pizza. A meal holding one three-part composite reads "1 item", not "4",
 * because four is not a number anything on that screen shows. Both filters
 * carry this note, because they will otherwise be "corrected" to match.
 */
export function mealItemCounts(db: Database, date: string): Record<string, number> {
  const rows = db.all<{ meal_id: string; n: number }>(
    `SELECT mi.meal_id, count(*) AS n
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND mi.parent_item_id IS NULL
     GROUP BY mi.meal_id`,
    [date]
  );
  return Object.fromEntries(rows.map((r) => [r.meal_id, r.n]));
}

/**
 * meal_id → the metrics whose total is **knowingly short**, for one day.
 *
 * An itemized meal's macro columns are sums over its items, and those sums SKIP
 * NULL. So a meal can carry a perfectly non-null kcal that is short by every
 * ingredient nobody priced — which is exactly what `logRecipe` writes when a
 * recipe is partially resolved: the counted lines land with snapshots, the rest
 * land as name-only items with NULL macros, and the meal's own kcal is the sum
 * of the counted half.
 *
 * That is honest as a LEDGER (the row shows what is known, and the recipe screen
 * discloses the undercount), but it is not honest as a MINUEND: subtracting it
 * from a target over-states what is left, silently, on the days the user did the
 * most work. `src/lib/nutrition/remaining.ts` takes this map so the countdown
 * can refuse those meals the same way it refuses a meal with no numbers at all.
 *
 * A meal with no items at all (the manual-entry path) simply does not appear —
 * its columns are what the user typed, and NULL there is already handled.
 *
 * **`AND mi.is_composite = 0` (0058).** A composite HEADER's macros are NULL by
 * design — it is a name over its parts, not a row of numbers — so without this
 * filter every meal holding a pizza would be marked knowingly short on every
 * metric, and the Eat tab's hero would quietly stop counting down for a meal
 * that is fully priced. Same filter as `recomputeMealTotals`, same reason, and
 * deliberately NOT the same filter as `mealItemCounts` (see its note).
 */
export function partialMealMetrics(
  db: Database,
  date: string
): Record<string, Partial<Record<'kcal' | 'protein_g' | 'carbs_g' | 'fat_g', boolean>>> {
  const rows = db.all<{
    meal_id: string;
    kcal: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
  }>(
    `SELECT mi.meal_id                            AS meal_id,
            max(mi.kcal IS NULL)                  AS kcal,
            max(mi.protein_g IS NULL)             AS protein_g,
            max(mi.carbs_g IS NULL)               AS carbs_g,
            max(mi.fat_g IS NULL)                 AS fat_g
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND mi.is_composite = 0
     GROUP BY mi.meal_id`,
    [date]
  );
  const out: Record<
    string,
    Partial<Record<'kcal' | 'protein_g' | 'carbs_g' | 'fat_g', boolean>>
  > = {};
  for (const row of rows) {
    const partial: Partial<Record<'kcal' | 'protein_g' | 'carbs_g' | 'fat_g', boolean>> = {};
    if (row.kcal) partial.kcal = true;
    if (row.protein_g) partial.protein_g = true;
    if (row.carbs_g) partial.carbs_g = true;
    if (row.fat_g) partial.fat_g = true;
    if (Object.keys(partial).length > 0) out[row.meal_id] = partial;
  }
  return out;
}

export function getMeal(db: Database, id: string): MealRow | undefined {
  return db.get<MealRow>('SELECT * FROM meals WHERE id = ?', [id]);
}

/**
 * Move a logged meal to a different day and/or wall-clock time — the owner's
 * "change the time of a meal" (2026-08-12).
 *
 * **Why the date moves with the time.** The case that motivated it is a meal
 * eaten at 00:40 that belongs to the evening before, and re-timing it to 23:40
 * without also moving the day writes a *worse* lie than the one being fixed. So
 * this takes both, and the day boundary is a supported crossing.
 *
 * **Why one UPDATE is the whole implementation, and how that was established.**
 * Nothing in this schema denormalises a day's nutrition: `todayTotals`,
 * `dailyIntakeSeries` and `nutritionHistory` all group `meals` by the `date`
 * column at read time, `meal_items` carry no date of their own (they hang off
 * the meal), and a meal touches neither `daily_logs` nor `log_entries` — which
 * db/nutrition.test.mjs §8 asserts directly. So re-dating a meal moves its
 * energy off one day's totals and onto another's by construction, on both days
 * at once, with nothing to recompute. That is verified rather than assumed:
 * db/nutrition.test.mjs walks the totals of both days across a move.
 *
 * **Separate from {@link updateMealMeta}** rather than folded into it: that one
 * rewrites name and notes too, so a time editor calling it would have to
 * re-send the name it never asked about — the exact shape that turns a typo fix
 * into silent destruction elsewhere in this codebase (see the note in
 * repositories/recipes.ts).
 *
 * Throws on an impossible clock. The schema's GLOB CHECK only tests the SHAPE
 * `[0-9][0-9]:[0-9][0-9]`, which `99:99` passes, so this is the layer where
 * hours are hours. The editor gates its Save on the same predicate; this is the
 * backstop that makes the guarantee true for every future caller.
 */
export function updateMealTime(
  db: Database,
  id: string,
  when: { date: DateString; time: TimeString | null }
): void {
  if (!isValidClock(when.time)) {
    throw new Error(`updateMealTime: "${when.time}" is not a valid HH:MM clock time.`);
  }
  db.run('UPDATE meals SET date = ?, time = ? WHERE id = ?', [when.date, when.time, id]);
}

/**
 * Rename a logged meal — the owner's *"add functionality to be able to change
 * the name of a meal"* (2026-08-15).
 *
 * **What a meal's name already was, before this existed.** `meals.name` is free
 * text and `NOT NULL` (0002_nutrition.sql) — a real column, not a slot enum and
 * not a title derived from the items. It is written once, by whichever path
 * created the row: the manual form's `Meal` field, the template's name, the
 * recipe's title through `logRecipe`, the name the estimator's model gave the
 * plate, or the source meal's name through `relogMeal`. So a rename is one
 * UPDATE of one column and needed **no migration**.
 *
 * **There is no derived title to fall back to, so an empty name is REFUSED
 * rather than cleared.** Nothing in this schema can reconstruct a name: an
 * itemized meal could be described by its items, but inventing "Chicken + rice"
 * on the user's behalf is a fabricated record, and a free-form meal has nothing
 * at all to derive from. The column is `NOT NULL` precisely because a nameless
 * meal is not a state this app has — it is the row's identity in the
 * Eaten-today list, in this screen's header, in VoiceOver and in the default
 * name offered when the meal is saved as a template or a recipe. So a blank
 * name writes nothing and the meal keeps the name it has. The editor gates its
 * Save on the same predicate; this is the backstop that makes the guarantee
 * true for every future caller (the shape {@link updateMealTime} uses for an
 * impossible clock).
 *
 * **Nothing else moves.** One column in one statement: the date, time, notes,
 * `source`, `recipe_id`, totals, items and photos are all untouched by
 * construction, and db/nutrition.test.mjs §13 walks each of them across a
 * rename. **Separate from {@link updateMealMeta}** for the reason
 * {@link updateMealTime} is separate from it — that one rewrites the time and
 * notes as well, so a rename calling it would have to re-send a clock it never
 * asked about, which is how a typo fix becomes silent destruction elsewhere.
 */
export function updateMealName(db: Database, id: string, name: string): void {
  const trimmed = name.trim();
  if (trimmed === '') {
    throw new Error('updateMealName: a meal keeps its name — "" is not one.');
  }
  // His rename (0073, round 4 L6): a name he typed is never rewritten when the
  // meal's contents change.
  // The same name written again changes nothing (a stamp, not a record): the
  // combine's Undo reads it as unchanged, so the flag stays where it was.
  db.run('UPDATE meals SET name = ?, name_typed = 1 WHERE id = ? AND name IS NOT ?', [
    trimmed,
    id,
    trimmed,
  ]);
}

/**
 * The top-level rows of a meal as the naming rule reads them: in logged order,
 * a dish's energy being its parts' sum.
 */
function nameableItems(db: Database, mealId: string): NameableItem[] {
  return db.all<NameableItem>(
    `SELECT mi.name,
            CASE WHEN mi.is_composite = 0 THEN mi.kcal
                 ELSE (SELECT sum(p.kcal) FROM meal_items p WHERE p.parent_item_id = mi.id) END
              AS kcal
       FROM meal_items mi
      WHERE mi.meal_id = ? AND mi.parent_item_id IS NULL
      ORDER BY mi.created_at, mi.rowid`,
    [mealId]
  );
}

/**
 * Rename a meal after its contents changed (round 4, L6): to `modelTitle` when
 * a model call was already running for the change (a whole-meal reassessment),
 * else by the local rule (`mealNameFromItems`, src/lib/nutrition/meal-name.ts).
 *
 * **A name he typed is never touched** (`name_typed`, 0073), and a meal with
 * nothing to name it after keeps its name. Returns the name written, or null
 * when nothing was. Leaves `name_typed` at 0: the next change renames again.
 */
export function refreshMealName(
  db: Database,
  mealId: string,
  modelTitle: string | null = null
): string | null {
  const meal = getMeal(db, mealId);
  if (!meal || meal.name_typed === 1) return null;
  const titled = (modelTitle ?? '').replace(/\s+/g, ' ').trim();
  const next = titled !== '' ? titled : mealNameFromItems(nameableItems(db, mealId));
  if (next === null || next === meal.name) return null;
  db.run('UPDATE meals SET name = ? WHERE id = ?', [next, mealId]);
  return next;
}

/** Edit a meal's descriptive fields; totals belong to items/logMeal, not here. */
export function updateMealMeta(
  db: Database,
  id: string,
  meta: { name: string; time: string | null; notes?: string | null }
): void {
  db.run('UPDATE meals SET name = ?, time = ?, notes = ? WHERE id = ?', [
    meta.name,
    meta.time,
    meta.notes ?? null,
    id,
  ]);
}

/** Delete a meal; its items follow via ON DELETE CASCADE. */
export function deleteMeal(db: Database, id: string): void {
  db.run('DELETE FROM meals WHERE id = ?', [id]);
}

/**
 * The micros a REPEAT log writes: "Log again" ({@link relogMeal}) and a
 * template (`logMealFromTemplate`, meal-templates.ts). Review finding on 0063,
 * 2026-09-23.
 *
 * Every key the snapshot records is copied as it was logged. A key it does NOT
 * record is filled from the linked catalog food as the food stands now, for the
 * snapshot's own amount. Without this a catalog update never reached a repeat
 * meal: 0063 gave the seed latte its caffeine, but a latte logged before it
 * carried `{"calcium_mg":272}` into every Log again and every template saved
 * from it, and each copy handed the gap on to the next.
 *
 * **Fill, never re-price.** A figure the snapshot has is the figure it keeps (a
 * 0 included), so this adds what was never recorded and changes nothing that
 * was: key by key, the snapshot first (`mergeMicros`). It is the figure a fresh
 * log of the same food at the same amount would write for that key, and only
 * where that arithmetic is the food's own: the item is linked, it has an amount,
 * and it is in the food's basis (0047 converts nothing, so an item logged in ml
 * against a food now measured in grams gets nothing). Micros only: the macros
 * are the snapshot's arithmetic and are copied untouched.
 *
 * The meal or template being copied is not written. History keeps its snapshot.
 */
export function repeatMicros(
  db: Database,
  item: {
    food_id: string | null;
    amount: number | null;
    unit?: 'g' | 'ml' | null;
    micros: string | null;
  }
): string | null {
  if (item.food_id == null || item.amount == null || !(item.amount > 0)) return item.micros;
  const food = db.get<{ basis: string; micros: string | null }>(
    'SELECT basis, micros FROM foods WHERE id = ?',
    [item.food_id]
  );
  if (!food || food.micros == null || food.basis !== (item.unit ?? 'g')) return item.micros;
  const own = parseMicros(item.micros);
  const fromFood = microsForAmount(food.micros, item.amount);
  const fills = (Object.keys(fromFood) as MicroKey[]).some((key) => own[key] == null);
  // Nothing to add: the stored text goes through byte for byte.
  if (!fills) return item.micros;
  return serializeMicros(mergeMicros(own, fromFood));
}

/**
 * "Log again": duplicate a past meal (items and all) onto `date` at `time` —
 * the copy-from-yesterday loop. Snapshots are copied, not re-priced: you get
 * the meal as it was logged — including AI provenance, so a duplicated
 * estimate still reads as an estimate ('ai_suggested' survives; every other
 * source becomes 'manual', because re-logging a synced/imported meal by hand
 * IS a manual act). The one addition is a micro key the snapshot never
 * recorded and its food now does ({@link repeatMicros}). Returns the new meal
 * id, or null if the source is gone.
 */
export function relogMeal(
  db: Database,
  mealId: string,
  date: string,
  time: string | null
): string | null {
  const meal = getMeal(db, mealId);
  if (!meal) return null;
  const source = meal.source === 'ai_suggested' ? 'ai_suggested' : 'manual';
  const items = db.all<MealItemWithServing>(
    // Insertion order — a whole batch shares one millisecond created_at, and a
    // UUID tie-break would scramble it (rowid is monotonic per insert).
    'SELECT * FROM meal_items WHERE meal_id = ? ORDER BY created_at, rowid',
    [mealId]
  );
  if (items.length === 0) {
    // Direct insert rather than logMeal, which stamps source='manual'.
    const id = newId(db);
    db.run(
      `INSERT INTO meals (id, date, time, name, kcal, protein_g, carbs_g, fat_g, source, notes,
                          recipe_id, name_typed)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        date,
        time,
        meal.name,
        meal.kcal,
        meal.protein_g,
        meal.carbs_g,
        meal.fat_g,
        source,
        meal.notes,
        meal.recipe_id,
        meal.name_typed,
      ]
    );
    return id;
  }
  // "Log again" of a cooked recipe is cooking it again — provenance carries.
  return logMealWithItems(db, {
    date,
    time,
    name: meal.name,
    notes: meal.notes,
    source,
    recipe_id: meal.recipe_id,
    // The copy's name is the original's, typed or not (0073).
    name_typed: meal.name_typed === 1,
    items: copyMealItems(db, items),
  }).mealId;
}

/**
 * A logged meal's items as items to log again — what `relogMeal` copies, and
 * what Add food adds when a past meal is picked from search (2026-10-21, item
 * 74). The TREE carries (0058): re-logging a pizza re-logs a pizza, not four
 * loose rows — `assembleMealItems` is the single reader that knows the shape.
 * Snapshots, not re-priced, plus any micro key the food records now and the
 * snapshot never did ({@link repeatMicros}). `items` is in insertion order.
 */
export function copyMealItems(db: Database, items: MealItemWithServing[]): NewMealItem[] {
  const copy = (i: MealItemWithServing) => ({
    food_id: i.food_id,
    name: i.name,
    amount: i.amount,
    unit: i.unit,
    serving_qty: i.serving_qty,
    kcal: i.kcal,
    protein_g: i.protein_g,
    carbs_g: i.carbs_g,
    fat_g: i.fat_g,
    fiber_g: i.fiber_g,
    confidence: i.confidence,
    // As logged, plus any key the food records now and the snapshot never did.
    micros: repeatMicros(db, i),
    // A re-logged pizza is a counted pizza (0059). The noun rides with the count
    // it names; on a part or a plain item both are already what they were.
    piece_name: i.piece_name,
  });
  return assembleMealItems(items).map((node) =>
    node.kind === 'composite'
      ? { ...copy(node.item), components: node.components.map(copy) }
      : copy(node.item)
  );
}

// === Taking back, putting back, combining (owner, device, 2026-09-23) ========
//
// *"undo for removing a food"* and *"some way to easily combine multiple food
// logs that are the same meal"*. docs/nutrition-subapp.md §14 is the account.
//
// **An Undo puts back the ROWS, not a copy of them.** Re-logging what was
// removed through `insertMealItem` would mint new ids, new `created_at` stamps
// and a new place in the meal — a different record that happens to carry the
// same numbers. So a removal first reads every row it is about to delete,
// every column of it plus its `rowid`, and the Undo re-inserts those rows
// verbatim: the same ids, the same snapshot figures (macros, micros, amount,
// unit, count, piece name), the same `created_at`, and — where the `rowid` is
// still free — the same `rowid`, which is the tie-break every item read orders
// by (`ORDER BY created_at, rowid`: a batch logged in one millisecond is put
// back in its own order, not at the end of it).
//
// **The removal itself is the screen's own function.** `takeMealItem` reads,
// then calls `removeMealItem`; `takeMeal` reads, then calls `deleteMeal`. So the
// write is the one the meal screen always made and the Coach's registry still
// makes (docs/coach-domains.md, the parity rule) — the reading beforehand is
// the only thing added.

/** A row exactly as it stood: every column, and its `rowid`. */
export type TakenRow = { __rowid: number } & Record<string, Scalar>;

/** The four tables a meal's record spans (0002, 0014, 0033, 0057). */
type MealTable = 'meals' | 'meal_items' | 'meal_photos' | 'pending_estimates' | 'food_log_ratings';

function takeRows(db: Database, table: MealTable, where: string, params: Scalar[]): TakenRow[] {
  return db.all<TakenRow>(
    `SELECT rowid AS __rowid, * FROM ${table} WHERE ${where} ORDER BY rowid`,
    params
  );
}

/**
 * {@link takeRows} over a table a database may predate — `meal_photos` (0033),
 * `pending_estimates` (0057) and `food_log_ratings` (0066). The same tolerance `deleteMealWithPhotos`
 * always had: the meal must still go, and parts it cannot have are none.
 */
function takeRowsIfPresent(
  db: Database,
  table: 'meal_photos' | 'pending_estimates' | 'food_log_ratings',
  where: string,
  params: Scalar[]
): TakenRow[] {
  try {
    return takeRows(db, table, where, params);
  } catch {
    return [];
  }
}

/**
 * Re-insert one taken row verbatim — every column it had, and its `rowid` when
 * nothing has taken it since (a row inserted during the window may have: SQLite
 * without AUTOINCREMENT hands out max(rowid)+1). Without the `rowid` the row
 * still lands with its own `created_at`, which is the primary order key.
 *
 * Column names come from the row the database itself returned, never from
 * input, and are quoted.
 */
function putRow(db: Database, table: MealTable, row: TakenRow): void {
  const { __rowid, ...columns } = row;
  const names = Object.keys(columns);
  const values: Scalar[] = names.map((name) => columns[name] ?? null);
  const free =
    db.get<{ one: number }>(`SELECT 1 AS one FROM ${table} WHERE rowid = ?`, [__rowid]) ===
    undefined;
  const list = names.map((name) => `"${name.replace(/"/g, '""')}"`);
  const all = free ? ['rowid', ...list] : list;
  const params = free ? [__rowid, ...values] : values;
  db.run(
    `INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
    params
  );
}

/**
 * A reference the `ON DELETE SET NULL` rule would have cleared had the row been
 * there when its target went — a recipe (`meals.recipe_id`, 0031) or a catalog
 * food (`meal_items.food_id`, 0014) deleted while the Undo was open. Putting the
 * row back with the reference cleared is exactly the state it would be in had
 * it never been removed; putting it back with the reference would fail the FK.
 */
function clearedIfGone(
  db: Database,
  row: TakenRow,
  column: 'recipe_id' | 'food_id',
  table: 'recipes' | 'foods'
): TakenRow {
  const id = row[column];
  if (id == null) return row;
  const there = db.get<{ one: number }>(`SELECT 1 AS one FROM ${table} WHERE id = ?`, [id]);
  return there ? row : { ...row, [column]: null };
}

/** Headers and plain items before parts: a part's parent must exist first. */
function parentsFirst(rows: TakenRow[]): TakenRow[] {
  return [
    ...rows.filter((row) => row.parent_item_id == null),
    ...rows.filter((row) => row.parent_item_id != null),
  ];
}

function marks(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}

/**
 * Whether two readings of the same rows say the same thing: every column but
 * `updated_at`, and the `rowid`, row by row in `rowid` order. It is how an Undo
 * knows the record is still the one it was offered against. The write stamp is
 * left out because it is not the record — a no-op UPDATE moves it and changes
 * nothing anyone logged.
 */
function sameRecord(a: readonly TakenRow[], b: readonly TakenRow[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((row, index) => {
    const other = b[index]!;
    const keys = new Set([...Object.keys(row), ...Object.keys(other)]);
    keys.delete('updated_at');
    for (const key of keys) {
      if ((row[key] ?? null) !== (other[key] ?? null)) return false;
    }
    return true;
  });
}

/** Every item a meal holds, every column, as {@link sameRecord} compares them. */
function itemRecord(db: Database, mealId: string): TakenRow[] {
  return takeRows(db, 'meal_items', 'meal_id = ?', [mealId]);
}

/**
 * Items read earlier, as they should read NOW if nothing touched them: a
 * catalog food deleted in between was cleared by `ON DELETE SET NULL`, which
 * is the database keeping its own rule, not anyone changing the meal.
 */
function itemsAsExpected(db: Database, rows: readonly TakenRow[]): TakenRow[] {
  return rows.map((row) => clearedIfGone(db, row, 'food_id', 'foods'));
}

/** What one item's removal took — everything {@link removeMealItem} deleted. */
export type TakenMealItems = {
  mealId: string;
  /** The item the user removed, as the Undo row names it. */
  name: string;
  /** Its energy over the rows that carry numbers; null when none was priced. */
  kcal: number | null;
  rows: TakenRow[];
  /** The items the removal LEFT, every column — the meal the Undo expects to
   *  find. Anything else there refuses it (see {@link restoreMealItems}). */
  left: TakenRow[];
  /** The meal's four totals before the removal, and after it. */
  totalsBefore: MealTotals;
  totalsAfter: MealTotals;
};

type MealTotals = Pick<MealRow, 'kcal' | 'protein_g' | 'carbs_g' | 'fat_g'>;

function mealTotals(db: Database, mealId: string): MealTotals | undefined {
  return db.get<MealTotals>('SELECT kcal, protein_g, carbs_g, fat_g FROM meals WHERE id = ?', [
    mealId,
  ]);
}

const sameTotals = (a: MealTotals | undefined, b: MealTotals): boolean =>
  a !== undefined &&
  a.kcal === b.kcal &&
  a.protein_g === b.protein_g &&
  a.carbs_g === b.carbs_g &&
  a.fat_g === b.fat_g;

/**
 * Remove one item the way the meal screen always has — {@link removeMealItem},
 * so a header takes its parts and a last part takes its header — having first
 * read every row that call is about to delete. Returns what {@link
 * restoreMealItems} needs to put them back, or null when there was no such item.
 */
export function takeMealItem(db: Database, itemId: string): TakenMealItems | null {
  const item = db.get<{ meal_id: string; parent_item_id: string | null; name: string }>(
    'SELECT meal_id, parent_item_id, name FROM meal_items WHERE id = ?',
    [itemId]
  );
  if (!item) return null;
  const ids = [itemId];
  if (item.parent_item_id !== null) {
    const left = db.get<{ n: number }>(
      'SELECT count(*) AS n FROM meal_items WHERE parent_item_id = ?',
      [item.parent_item_id]
    );
    // Invariant 4: the last part takes its header with it, so the header is
    // part of what was taken.
    if ((left?.n ?? 0) <= 1) ids.push(item.parent_item_id);
  }
  const rows = takeRows(
    db,
    'meal_items',
    `id IN (${marks(ids)}) OR parent_item_id IN (${marks(ids)})`,
    [...ids, ...ids]
  );
  const totalsBefore = mealTotals(db, item.meal_id)!;
  removeMealItem(db, itemId);
  return {
    mealId: item.meal_id,
    name: item.name,
    kcal: sumOrNull(
      rows.filter((row) => row.is_composite === 0).map((row) => row.kcal as number | null)
    ),
    rows,
    left: itemRecord(db, item.meal_id),
    totalsBefore,
    totalsAfter: mealTotals(db, item.meal_id)!,
  };
}

/**
 * Put back what {@link takeMealItem} took.
 *
 * **Refuses, writing nothing, unless the meal is exactly as the removal left
 * it** — the same items, every column (bar the write stamp) the same. The meal
 * screen closes the Undo on its own next write, but not every write is the
 * screen's: a queued revision drained on return to the foreground runs
 * `replaceMealItems` under a screen that is still showing the offer. Putting a
 * row back beside what replaced it would build a meal nobody logged and count
 * the removed item twice; putting a part back under a header that was replaced
 * would fail its foreign key. So it throws, as {@link uncombineMeals} does, and
 * the Undo row says it could not.
 *
 * **The totals go back to the exact figures they had.** Re-deriving them
 * instead would be right in arithmetic and wrong in the last bit: a meal
 * written by `logMealWithItems` carries totals summed in JS, while
 * `recomputeMealTotals` sums in SQLite, and the two can differ by one ulp — a
 * "189.4" that is not the 189.4 it was. Only when the totals themselves were
 * written since (the items being unchanged) are they re-derived from the items.
 */
export function restoreMealItems(db: Database, taken: TakenMealItems): void {
  if (!getMeal(db, taken.mealId)) {
    throw new Error('restoreMealItems: the meal these belonged to is gone.');
  }
  if (!sameRecord(itemRecord(db, taken.mealId), itemsAsExpected(db, taken.left))) {
    throw new Error('restoreMealItems: the meal has changed since, so it stays as it is.');
  }
  db.transaction(() => {
    const untouched = sameTotals(mealTotals(db, taken.mealId), taken.totalsAfter);
    for (const row of parentsFirst(taken.rows)) {
      putRow(db, 'meal_items', clearedIfGone(db, row, 'food_id', 'foods'));
    }
    if (untouched) {
      const t = taken.totalsBefore;
      db.run('UPDATE meals SET kcal = ?, protein_g = ?, carbs_g = ?, fat_g = ? WHERE id = ?', [
        t.kcal,
        t.protein_g,
        t.carbs_g,
        t.fat_g,
        taken.mealId,
      ]);
    } else {
      recomputeMealTotals(db, taken.mealId);
    }
  });
}

/** What a whole meal's removal took: the meal and every part of it. */
export type TakenMeal = {
  meal: TakenRow;
  items: TakenRow[];
  photos: TakenRow[];
  /** A queued estimate (0057) — at most one, by its UNIQUE meal_id. */
  pending: TakenRow[];
  /** Its "was this right?" verdict (0066) — at most one, by its UNIQUE meal_id. */
  ratings: TakenRow[];
};

/**
 * Delete a meal the way the meal screen always has — {@link deleteMeal}, whose
 * CASCADE takes its items, its photo rows, a queued estimate and its rating —
 * having first
 * read every one of those rows. The FILES are not touched here: the database
 * layer knows no directory, and a file removed now is the one thing an Undo
 * could not bring back (src/lib/media/meal-photo-store.ts holds them).
 */
export function takeMeal(db: Database, mealId: string): TakenMeal | null {
  const meal = takeRows(db, 'meals', 'id = ?', [mealId])[0];
  if (!meal) return null;
  const taken: TakenMeal = {
    meal,
    items: takeRows(db, 'meal_items', 'meal_id = ?', [mealId]),
    photos: takeRowsIfPresent(db, 'meal_photos', 'meal_id = ?', [mealId]),
    pending: takeRowsIfPresent(db, 'pending_estimates', 'meal_id = ?', [mealId]),
    ratings: takeRowsIfPresent(db, 'food_log_ratings', 'meal_id = ?', [mealId]),
  };
  deleteMeal(db, mealId);
  return taken;
}

/** The photo files a taken meal's rows named — what its removal will clear. */
export function takenPhotoFileNames(taken: TakenMeal): string[] {
  return taken.photos.map((row) => String(row.file_name));
}

/** The queued photo a taken meal's estimate named, if it had one. */
export function takenPendingFileNames(taken: TakenMeal): string[] {
  return taken.pending
    .map((row) => row.file_name)
    .filter((name): name is string => typeof name === 'string');
}

/**
 * Put back what {@link takeMeal} took, in one transaction: the meal row with
 * its own totals (verbatim — a free-form meal's typed numbers have no items to
 * re-derive them from), then its items parents-first, its photo rows, its
 * queued estimate and its rating. The day's totals are sums over `meals` rows, so they return
 * to exactly the figure they had.
 */
export function restoreMeal(db: Database, taken: TakenMeal): void {
  db.transaction(() => {
    putRow(db, 'meals', clearedIfGone(db, taken.meal, 'recipe_id', 'recipes'));
    for (const row of parentsFirst(taken.items)) {
      putRow(db, 'meal_items', clearedIfGone(db, row, 'food_id', 'foods'));
    }
    for (const row of taken.photos) putRow(db, 'meal_photos', row);
    for (const row of taken.pending) putRow(db, 'pending_estimates', row);
    for (const row of taken.ratings) putRow(db, 'food_log_ratings', row);
  });
}

/** What {@link combineMeals} did, held so {@link uncombineMeals} can undo it. */
export type CombinedMeals = {
  /** The meal that survived — the earliest, or the one `keepId` named
   *  (src/lib/nutrition/combine.ts). */
  keptId: string;
  /** Its row as it stood before, restored verbatim by the Undo. */
  kept: TakenRow;
  /** The items it held before — they stay with it when the combine is undone. */
  keptItemIds: string[];
  /** Its "was this right?" row (0066) as it stood before, if it had one — the
   *  combine may extend its snapshots, and the Undo puts it back verbatim. */
  keptRatings: TakenRow[];
  /** `ratings`: an absorbed meal's "was this right?" row (0066) as it stood
   *  before — moved onto the kept meal, or taken by the CASCADE — which the
   *  Undo puts back on its own meal. */
  absorbed: { meal: TakenRow; itemIds: string[]; photoIds: string[]; ratings: TakenRow[] }[];
  /** The "(as logged)" items written for free-form meals — deleted by the Undo. */
  standInIds: string[];
  /** The combined meal as the combine LEFT it — its row, every item and its
   *  rating, every column. The Undo runs only while the meal still reads
   *  exactly this. */
  result: { meal: TakenRow; items: TakenRow[]; ratings: TakenRow[] };
  /** The name the result took. */
  name: string;
  count: number;
};

/**
 * Several of one day's meals become one — owner, device, 2026-09-23: *"some way
 * to easily combine multiple food logs that are the same meal"*. ONE
 * transaction; the plan is `planCombine`'s, the same one the Eat tab drew its
 * sentence from.
 *
 * **What survives.** The earliest meal's ROW: its id, date and time. The name
 * is `options.name` when one was typed, else that meal's own. Notes are kept,
 * every one, in list order. `source` is `'ai_suggested'` when any of them was —
 * a meal holding an estimate reads as one, as `relogMeal` keeps it. The one
 * `recipe_id` (the plan refuses two different ones) is kept.
 *
 * **What moves.** Every `meal_items` row — headers and parts together, so a
 * composite stays in one meal (0058 invariant 3) — and every `meal_photos` row,
 * by `UPDATE … SET meal_id`: the same ids, the same `rowid`s, the same
 * `created_at`, so the combined meal lists its items in the order they were
 * logged and a photo's retention clock (its own `created_at`, 0033) does not
 * move. Then the absorbed rows are deleted, holding nothing.
 *
 * **What a free-form meal becomes.** A meal with no items keeps its typed totals
 * on its own row, which `recomputeMealTotals` does not read — so each becomes
 * one item, `<name> (as logged)`, carrying those totals: `addMealItem`'s rule
 * for the same problem. A meal whose totals were never recorded still becomes
 * that item, name only, because what was eaten is a record even unpriced; the
 * day's countdown already refused that meal, and refuses the item the same way
 * (`partialMealMetrics`).
 *
 * **What else pointed at the absorbed meals** — checked against every foreign
 * key (docs/nutrition-subapp.md §14): items and photos move; a queued estimate
 * is refused by the plan before anything is written; templates, recipes and
 * reports copy numbers and hold no meal id; the Coach's conversation keeps the
 * ids it was handed as history (`ai_messages` is append-only), and a later read
 * by an absorbed id says the meal is gone.
 *
 * **The "was this right?" rating (0066)** — one per meal, by its UNIQUE
 * `meal_id`, so the result carries one. The kept meal's own rating wins when
 * it has one, and an absorbed meal's goes with its row (the Undo puts it
 * back): the kept meal is the one whose estimate he judged as the meal he is
 * now looking at. When the kept meal has none, the first absorbed meal's (list
 * order) MOVES onto it, by id, rather than being lost to the CASCADE once the
 * Undo closes. Whichever survives, an Off rating's snapshots then take the
 * OTHER meals' items, appended to `before_items` (and to `after_items` when a
 * fix is already recorded): those items were never part of the estimate he
 * called off, so a correction window still open on the meal screen must not
 * read them as a "missed" food (`settleMealRating`), and a fix already
 * recorded keeps saying exactly what it said. Each appended entry is marked
 * `joined` (`withRatedItems`), so editing or deleting one there instead of
 * Undo is not reported to the estimator as a correction either.
 *
 * `options.keepId` names the meal that survives instead of the earliest — the
 * auto-join's, so a food logged near a meal never changes that meal's id,
 * time or name (src/lib/nutrition/undo-offers.ts).
 *
 * Throws {@link CombineRefused}, writing nothing, when the plan refuses or a
 * meal is no longer there; its message is the sentence the Eat tab shows.
 */
export function combineMeals(
  db: Database,
  mealIds: readonly string[],
  options: { name?: string | null; keepId?: string | null } = {}
): CombinedMeals {
  const found = [...new Set(mealIds)].map((id) => getMeal(db, id));
  if (found.some((meal) => meal === undefined)) {
    throw new CombineRefused('One of those meals is no longer logged, so nothing was combined.');
  }
  const meals = found as MealRow[];
  const plan = planCombine(meals, pendingAmong(db, meals), options.keepId ?? null);
  if (plan.kind === 'too-few') throw new CombineRefused('It takes two meals to combine.');
  if (plan.kind === 'refused') throw new CombineRefused(plan.reason);

  const { keep, absorb } = plan;
  const all = [keep, ...absorb];
  // A name typed for the combine is his (0073). Without one, the kept meal's
  // name stands when he typed it; otherwise the result is renamed by the local
  // rule once the items have moved (round 4, L6), below.
  const typedName = (options.name ?? '').trim() !== '';
  let name = combinedName(options.name ?? null, keep);
  const itemIdsOf = (mealId: string): string[] =>
    db
      .all<{ id: string }>('SELECT id FROM meal_items WHERE meal_id = ? ORDER BY rowid', [mealId])
      .map((row) => row.id);
  const photoIdsOf = (mealId: string): string[] =>
    takeRowsIfPresent(db, 'meal_photos', 'meal_id = ?', [mealId]).map((row) => String(row.id));

  const ratingsOf = (mealId: string): TakenRow[] =>
    takeRowsIfPresent(db, 'food_log_ratings', 'meal_id = ?', [mealId]);

  const kept = takeRows(db, 'meals', 'id = ?', [keep.id])[0]!;
  const keptItemIds = itemIdsOf(keep.id);
  const keptRatings = ratingsOf(keep.id);
  const absorbed = absorb.map((meal) => ({
    meal: takeRows(db, 'meals', 'id = ?', [meal.id])[0]!,
    itemIds: itemIdsOf(meal.id),
    photoIds: photoIdsOf(meal.id),
    ratings: ratingsOf(meal.id),
  }));
  const freeForm = all.filter(
    (meal, index) => (index === 0 ? keptItemIds : absorbed[index - 1]!.itemIds).length === 0
  );
  const notes = all
    .map((meal) => meal.notes?.trim() ?? '')
    .filter((note, index, list) => note !== '' && list.indexOf(note) === index);
  const source = all.some((meal) => meal.source === 'ai_suggested') ? 'ai_suggested' : keep.source;
  const recipeId = all.find((meal) => meal.recipe_id !== null)?.recipe_id ?? null;

  // The rating the result carries (see the header): the kept meal's, else the
  // first absorbed meal's. An Off one takes the other meals' items into its
  // snapshots, read here — before anything moves — meal by meal, as the
  // rating's own snapshot reads a meal (a dish as its parts' sum).
  const rating = keptRatings[0] ?? absorbed.find((a) => a.ratings.length > 0)?.ratings[0];
  const ratedMealId = rating ? String(rating.meal_id) : null;
  const ratingId = rating ? String(rating.id) : null;
  const joinedItems =
    rating && rating.rating === 'bad' && rating.before_items != null
      ? all
          .filter((meal) => meal.id !== ratedMealId)
          .flatMap((meal) => ratedItems(assembleMealItems(listMealItems(db, meal.id))))
      : [];

  const standInIds: string[] = [];
  db.transaction(() => {
    if (rating && ratingId !== null && ratedMealId !== keep.id) {
      // Moved BEFORE its meal is deleted, or the CASCADE would take it.
      db.run('UPDATE food_log_ratings SET meal_id = ? WHERE id = ?', [keep.id, ratingId]);
    }
    if (rating && ratingId !== null && joinedItems.length > 0) {
      db.run('UPDATE food_log_ratings SET before_items = ?, after_items = ? WHERE id = ?', [
        withRatedItems(rating.before_items as string | null, joinedItems),
        withRatedItems(rating.after_items as string | null, joinedItems),
        ratingId,
      ]);
    }
    for (const meal of freeForm) {
      const id = insertMealItem(db, keep.id, {
        name: `${meal.name} (as logged)`,
        kcal: meal.kcal,
        protein_g: meal.protein_g,
        carbs_g: meal.carbs_g,
        fat_g: meal.fat_g,
      });
      // Stamped with its meal's own `created_at`, so the result lists what was
      // eaten in the order it was logged rather than the typed totals last.
      db.run('UPDATE meal_items SET created_at = ? WHERE id = ?', [meal.created_at, id]);
      standInIds.push(id);
    }
    for (const meal of absorb) {
      db.run('UPDATE meal_items SET meal_id = ? WHERE meal_id = ?', [keep.id, meal.id]);
      db.run('UPDATE meal_photos SET meal_id = ? WHERE meal_id = ?', [keep.id, meal.id]);
      db.run('DELETE FROM meals WHERE id = ?', [meal.id]);
    }
    if (!typedName && keep.name_typed !== 1) {
      name = mealNameFromItems(nameableItems(db, keep.id)) ?? name;
    }
    db.run(
      'UPDATE meals SET name = ?, notes = ?, source = ?, recipe_id = ?, name_typed = ? WHERE id = ?',
      [
        name,
        notes.length > 0 ? notes.join('\n\n') : null,
        source,
        recipeId,
        typedName || keep.name_typed === 1 ? 1 : 0,
        keep.id,
      ]
    );
    recomputeMealTotals(db, keep.id);
  });

  return {
    keptId: keep.id,
    kept,
    keptItemIds,
    keptRatings,
    absorbed,
    standInIds,
    result: {
      meal: takeRows(db, 'meals', 'id = ?', [keep.id])[0]!,
      items: itemRecord(db, keep.id),
      ratings: ratingsOf(keep.id),
    },
    name,
    count: all.length,
  };
}

/** Which of these meals are waiting on a queued estimate (0057) — tolerant of a
 *  database that predates the queue, where the answer is none. */
function pendingAmong(db: Database, meals: readonly Pick<MealRow, 'id'>[]): Set<string> {
  try {
    return new Set(
      db
        .all<{ meal_id: string }>(
          `SELECT meal_id FROM pending_estimates WHERE meal_id IN (${marks(meals)})`,
          meals.map((meal) => meal.id)
        )
        .map((row) => row.meal_id)
    );
  } catch {
    return new Set();
  }
}

/**
 * Undo a combine exactly: the stand-in items go, each absorbed meal's row comes
 * back verbatim and its items and photos move back to it by id — so each keeps
 * its `rowid` and `created_at`, and its old place in its old meal — and the kept
 * meal's own columns are restored as they stood. Every meal row is then what it
 * was, so every day total is what it was.
 *
 * **Refuses when the combined meal has moved on** — unless its row and every
 * item read exactly what the combine left (`combined.result`: every column bar
 * the write stamp). An item added, removed, re-portioned, halved or re-counted;
 * a rename, a new time, a changed note; a revision queued against it: any of
 * these, and the old rows and old totals this function restores would be
 * written over the change — a meal nobody logged, and a day total that no
 * longer adds up. A rating given or changed on the combined meal since is a
 * change too: splitting would have to drop or misplace it. So it throws and
 * writes nothing, the way the Coach's
 * staleness guard refuses a card whose row moved (docs/coach-domains.md). The
 * one change it forgives is the database's own: a catalog food or recipe
 * deleted meanwhile, whose reference `ON DELETE SET NULL` cleared.
 *
 * One cost, stated: the moved rows' `updated_at` records the two moves, because
 * the 0014 trigger stamps every UPDATE. It is a write stamp, not the record.
 */
export function uncombineMeals(db: Database, combined: CombinedMeals): void {
  const meal = takeRows(db, 'meals', 'id = ?', [combined.keptId]);
  const unchanged =
    sameRecord(meal, [clearedIfGone(db, combined.result.meal, 'recipe_id', 'recipes')]) &&
    sameRecord(itemRecord(db, combined.keptId), itemsAsExpected(db, combined.result.items)) &&
    sameRecord(
      takeRowsIfPresent(db, 'food_log_ratings', 'meal_id = ?', [combined.keptId]),
      combined.result.ratings
    ) &&
    pendingAmong(db, [{ id: combined.keptId }]).size === 0;
  if (!unchanged) {
    throw new Error('uncombineMeals: the combined meal has changed since, so it stays as it is.');
  }
  const ratingsTouched =
    combined.keptRatings.length > 0 ||
    combined.result.ratings.length > 0 ||
    combined.absorbed.some((a) => a.ratings.length > 0);
  db.transaction(() => {
    if (ratingsTouched) {
      // The rating the result carries — the kept meal's, extended, or one
      // moved from an absorbed meal — goes first, so every row below can come
      // back under its own id: the kept meal's verbatim here, an absorbed
      // meal's with that meal.
      db.run('DELETE FROM food_log_ratings WHERE meal_id = ?', [combined.keptId]);
      for (const row of combined.keptRatings) putRow(db, 'food_log_ratings', row);
    }
    if (combined.standInIds.length > 0) {
      db.run(
        `DELETE FROM meal_items WHERE id IN (${marks(combined.standInIds)})`,
        combined.standInIds
      );
    }
    for (const a of combined.absorbed) {
      putRow(db, 'meals', clearedIfGone(db, a.meal, 'recipe_id', 'recipes'));
      const id = String(a.meal.id);
      if (a.itemIds.length > 0) {
        db.run(`UPDATE meal_items SET meal_id = ? WHERE id IN (${marks(a.itemIds)})`, [
          id,
          ...a.itemIds,
        ]);
      }
      if (a.photoIds.length > 0) {
        db.run(`UPDATE meal_photos SET meal_id = ? WHERE id IN (${marks(a.photoIds)})`, [
          id,
          ...a.photoIds,
        ]);
      }
      for (const row of a.ratings) putRow(db, 'food_log_ratings', row);
    }
    const kept = clearedIfGone(db, combined.kept, 'recipe_id', 'recipes');
    const RESTORED = [
      'date',
      'time',
      'name',
      'kcal',
      'protein_g',
      'carbs_g',
      'fat_g',
      'source',
      'notes',
      'recipe_id',
      'name_typed',
    ] as const;
    db.run(`UPDATE meals SET ${RESTORED.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
      ...RESTORED.map((column) => kept[column] ?? null),
      combined.keptId,
    ]);
  });
}

/**
 * The day's fiber, summed from meal items (meals carry no fiber column — only
 * itemized/AI meals know it). Zero on a day with none recorded — which is why
 * nothing that prints or reports the day's fiber reads it any more: see
 * {@link dayFiberRecorded}, which says NULL there instead.
 */
export function dayFiberTotal(db: Database, date: string): number {
  const row = db.get<{ fiber: number | null }>(
    `SELECT sum(mi.fiber_g) AS fiber
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ?`,
    [date]
  );
  return row?.fiber ?? 0;
}

/**
 * The day's fiber as {@link dayFiberTotal} sums it — but NULL, not 0, when no
 * item today recorded any (2026-09-23). The Eat tab now prints fiber under its
 * macro bars on every day, and a 0 there would claim a day of zero-fiber foods
 * when the truth is that nothing logged carried a fiber figure at all.
 *
 * Every reader that prints or reports the day's fiber takes this one — the Eat
 * tab, the micronutrients screen, the Coach's `nutritionTargets.fiber` and
 * `keyMicros`, and the `micronutrients` domain — so no two of them can say
 * "not recorded" and "0 g" about the same day (review finding, 2026-09-23).
 */
export function dayFiberRecorded(db: Database, date: string): number | null {
  const row = db.get<{ fiber: number | null }>(
    `SELECT sum(mi.fiber_g) AS fiber
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ?`,
    [date]
  );
  return row?.fiber ?? null;
}

/**
 * Every item of the day that records micros or fiber, with its meal — what
 * `mealKeyMicroLabels` (src/lib/nutrition/key-micro.ts) folds into the one
 * notable figure each Eat-tab meal row prints (2026-09-23). A composite header
 * stores neither, so it drops out here and its parts carry the dish, the way
 * they do in every roll-up. A meal typed as totals has no items and no rows.
 */
export function dayMealItemMicros(
  db: Database,
  date: string
): { meal_id: string; micros: string | null; fiber_g: number | null }[] {
  return db.all<{ meal_id: string; micros: string | null; fiber_g: number | null }>(
    `SELECT mi.meal_id, mi.micros, mi.fiber_g
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND (mi.micros IS NOT NULL OR mi.fiber_g IS NOT NULL)`,
    [date]
  );
}

/**
 * The day's micronutrient totals, summed from item snapshots (0014). Micros
 * are per-portion JSON, so this reads the day's item payloads and folds them in
 * JS (sumMicros skips absent keys). Only itemized/catalog-linked or AI meals
 * carry micros — a purely free-form manual day yields {}, which the UI reads as
 * "no micro data today", never a fake zero panel.
 */
export function dayMicroTotals(db: Database, date: string): Micros {
  const rows = db.all<{ micros: string | null }>(
    `SELECT mi.micros
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND mi.micros IS NOT NULL`,
    [date]
  );
  return sumMicros(rows.map((r) => parseMicros(r.micros)));
}

// --- Drinks (items 61/80, 2026-10-21) -----------------------------------------
//
// Night out's "how many drinks?" (src/lib/nutrition/drinks.ts). The count is
// stored as an ordinary meal item — see that file's header for the shape — so
// nothing here is a new kind of record, only two ways to find one.

/**
 * The item Night out's stepper wrote: a top-level, counted-in-drinks row that
 * records ethanol. Both marks, because each alone is something else can carry —
 * a `2 drinks` piece count from an estimate, or a model's `alcohol_g` on a
 * described pint — and the stepper must never rewrite a row it did not write.
 */
const STEPPER_ITEM_SQL = `mi.parent_item_id IS NULL AND mi.is_composite = 0
  AND mi.piece_name = '${DRINK_PIECE}'
  AND json_type(mi.micros, '$.alcohol_g') IN ('integer', 'real')`;

/**
 * True for a meal (aliased `m`) that holds the stepper's drinks row and
 * NOTHING else — the "Night out · 4 drinks" meal. It is a record of drinks,
 * not of eating: the smart day's "a meal landed" must not read it as one
 * (src/lib/db/repositories/day-plan.ts). A meal the user also put food in is a
 * meal. `IS NOT 1`, because the stepper test is NULL (not false) on an item
 * with no piece name or no micros.
 */
export const NIGHT_OUT_DRINKS_ONLY_MEAL_SQL = `(EXISTS (SELECT 1 FROM meal_items mi
    WHERE mi.meal_id = m.id AND ${STEPPER_ITEM_SQL})
  AND NOT EXISTS (SELECT 1 FROM meal_items mi
    WHERE mi.meal_id = m.id AND (${STEPPER_ITEM_SQL}) IS NOT 1))`;

/**
 * The drinks the Night-out stepper recorded on `date` — what it opens on when
 * its chip is tapped again. Null when it recorded none (or every such row has
 * since been deleted on meal-detail).
 *
 * The count is the row's own `serving_qty`, so a re-count on meal-detail is
 * what the stepper reads back. The kind is read off the item's name; a row the
 * user renamed reads as beer, which only pre-selects a chip.
 */
export function nightOutDrinks(
  db: Database,
  date: string
): { mealId: string; count: number; kind: DrinkKind } | null {
  const rows = db.all<{ meal_id: string; name: string; serving_qty: number | null }>(
    `SELECT mi.meal_id, mi.name, mi.serving_qty
     FROM meal_items mi JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND ${STEPPER_ITEM_SQL}
     ORDER BY mi.created_at, mi.rowid`,
    [date]
  );
  if (rows.length === 0) return null;
  return {
    mealId: rows[0]!.meal_id,
    count: rows.reduce((sum, row) => sum + (row.serving_qty ?? 0), 0),
    kind: drinkKindNamed(rows[0]!.name) ?? 'beer',
  };
}

/**
 * Set the day's Night-out drinks to `input` — create, re-count, or (at 0)
 * remove. One transaction for an existing record.
 *
 *   - **None recorded, count > 0:** a new meal, "Night out · 4 drinks", untimed
 *     (it sorts last on the day, where an evening belongs).
 *   - **Recorded, count > 0:** the stepper's row is replaced by one of the new
 *     count and kind in the SAME meal, so anything else the user added to that
 *     meal stays. The name follows the count only while it is still a name
 *     this code wrote.
 *   - **Count 0:** the stepper's row goes; a meal left empty goes with it,
 *     because an empty meal reads as an unpriced one (removeMealItem's note).
 *
 * Nothing outside `meals` / `meal_items` is touched — not the status, not the
 * mission, not a protocol. db/statuses.test.mjs §13 pins that.
 */
export function setNightOutDrinks(db: Database, date: string, input: DrinksInput): void {
  const count = clampDrinks(input.count);
  const existing = db.all<{ id: string; meal_id: string }>(
    `SELECT mi.id, mi.meal_id
     FROM meal_items mi JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND ${STEPPER_ITEM_SQL}
     ORDER BY mi.created_at, mi.rowid`,
    [date]
  );
  if (existing.length === 0) {
    if (count > 0) {
      logMealWithItems(db, {
        date,
        time: null,
        name: nightOutMealName(count),
        items: [drinksItem({ count, kind: input.kind })],
      });
    }
    return;
  }
  const home = existing[0]!.meal_id;
  const meals = [...new Set(existing.map((row) => row.meal_id))];
  db.transaction(() => {
    for (const row of existing) db.run('DELETE FROM meal_items WHERE id = ?', [row.id]);
    if (count > 0) insertMealItem(db, home, drinksItem({ count, kind: input.kind }));
    for (const mealId of meals) {
      const left = db.get<{ n: number }>('SELECT count(*) AS n FROM meal_items WHERE meal_id = ?', [
        mealId,
      ]);
      if ((left?.n ?? 0) === 0) {
        db.run('DELETE FROM meals WHERE id = ?', [mealId]);
        continue;
      }
      recomputeMealTotals(db, mealId);
      const meal = db.get<{ name: string }>('SELECT name FROM meals WHERE id = ?', [mealId]);
      if (meal && isNightOutMealName(meal.name)) {
        const name = mealId === home && count > 0 ? nightOutMealName(count) : 'Night out';
        if (name !== meal.name) db.run('UPDATE meals SET name = ? WHERE id = ?', [name, mealId]);
      }
    }
  });
}

/**
 * Every gram of ethanol recorded on `date`, from any item — the stepper's, or
 * any other row that carries `alcohol_g` — as grams and standard drinks. Null
 * on a day with none. What the Coach's state block and the next morning's
 * readiness line read: the day's alcohol, not just the stepper's.
 */
export function dayAlcohol(db: Database, date: string): DayAlcohol | null {
  const row = db.get<{ grams: number | null }>(
    `SELECT sum(json_extract(mi.micros, '$.alcohol_g')) AS grams
     FROM meal_items mi JOIN meals m ON m.id = mi.meal_id
     WHERE m.date = ? AND mi.is_composite = 0
       AND json_type(mi.micros, '$.alcohol_g') IN ('integer', 'real')`,
    [date]
  );
  const grams = row?.grams ?? 0;
  return grams > 0 ? { grams, drinks: drinksFromGrams(grams) } : null;
}

/**
 * Per-day nutrition totals for the last `days` calendar days (oldest → `today`
 * inclusive, zero-filled), each paired with the daily targets that governed
 * that day — the cross-day trends screen's data source. Macros come from the
 * `meals` columns (correct for free-form and itemized alike); fiber from the
 * item snapshots. Targets are resolved per day so a history row is judged
 * against its own era's targets, not today's. `today` is injectable so the
 * headless tests are deterministic.
 */
export function nutritionHistory(
  db: Database,
  days: number = 14,
  today: string = todayISODate()
): NutritionHistoryDay[] {
  const dates = localDaysList(today, days);
  const start = dates[0] ?? today;

  const mealRows = db.all<{
    date: string;
    kcal: number;
    protein_g: number;
    carbs_g: number;
    fat_g: number;
    mealCount: number;
  }>(
    `SELECT date,
            coalesce(sum(kcal), 0)      AS kcal,
            coalesce(sum(protein_g), 0) AS protein_g,
            coalesce(sum(carbs_g), 0)   AS carbs_g,
            coalesce(sum(fat_g), 0)     AS fat_g,
            count(*)                    AS mealCount
     FROM meals WHERE date >= ? AND date <= ?
     GROUP BY date`,
    [start, today]
  );
  const byDate = new Map(mealRows.map((r) => [r.date, r]));

  const fiberRows = db.all<{ date: string; fiber: number }>(
    `SELECT m.date AS date, coalesce(sum(mi.fiber_g), 0) AS fiber
     FROM meal_items mi
     JOIN meals m ON m.id = mi.meal_id
     WHERE m.date >= ? AND m.date <= ?
     GROUP BY m.date`,
    [start, today]
  );
  const fiberByDate = new Map(fiberRows.map((r) => [r.date, r.fiber]));

  return dates.map((date) => {
    const row = byDate.get(date);
    const t = activeNutritionTargets(db, date);
    return {
      date,
      kcal: row?.kcal ?? 0,
      protein_g: row?.protein_g ?? 0,
      carbs_g: row?.carbs_g ?? 0,
      fat_g: row?.fat_g ?? 0,
      fiber_g: fiberByDate.get(date) ?? 0,
      mealCount: row?.mealCount ?? 0,
      target: t
        ? {
            kcal: t.kcal,
            protein_g: t.protein_g,
            carbs_g: t.carbs_g,
            fat_g: t.fat_g,
            fiber_g: t.fiber_g,
          }
        : null,
    };
  });
}

// === Meal photos (0033: meal_photos) =========================================
//
// The ROW half of meal photos; the file half and the retention sweep that pairs
// them live in src/lib/media/meal-photo-store.ts, which is the only module that
// touches both. Nothing here knows what a directory is — these functions run
// unchanged against node:sqlite in db/nutrition-v2.test.mjs, which is what lets
// the sweep be tested for real without a device.
//
// `file_name` is a base name, never a path (0033 CHECKs it), because iOS
// re-issues the app container's UUID on every install.

/** Record a photo already written to disk; returns its id. The caller writes
 *  the file FIRST and removes it if this throws — see attachMealPhoto. */
export function insertMealPhoto(db: Database, photo: NewMealPhoto): string {
  const id = newId(db);
  db.run(
    `INSERT INTO meal_photos (id, meal_id, file_name, width, height, source)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, photo.meal_id, photo.file_name, photo.width ?? null, photo.height ?? null, photo.source]
  );
  return id;
}

/**
 * The photo to show on a meal: the most recent one it carries, or undefined.
 *
 * Newest-first rather than oldest so that a second shot of the same meal reads
 * as a correction of the first, which is the only reason anyone takes one.
 */
export function latestMealPhoto(db: Database, mealId: string): MealPhotoRow | undefined {
  return db.get<MealPhotoRow>(
    'SELECT * FROM meal_photos WHERE meal_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
    [mealId]
  );
}

/**
 * Every photo a meal carries, newest first — what the meal screen draws
 * (2026-09-23). A meal is photographed once, when it is estimated; a meal that
 * holds two is one COMBINED from two photographed meals, and each photo is the
 * evidence for its own part of it, so none is hidden behind the newest.
 */
export function listMealPhotos(db: Database, mealId: string): MealPhotoRow[] {
  return db.all<MealPhotoRow>(
    'SELECT * FROM meal_photos WHERE meal_id = ? ORDER BY created_at DESC, rowid DESC',
    [mealId]
  );
}

/** Every file name one meal holds — read BEFORE deleting the meal, because the
 *  0033 CASCADE takes the rows and leaves the files. */
export function mealPhotoFileNames(db: Database, mealId: string): string[] {
  return db
    .all<{ file_name: string }>('SELECT file_name FROM meal_photos WHERE meal_id = ?', [mealId])
    .map((r) => r.file_name);
}

/** Every photo the database still claims — the sweep's reconcile set. Small by
 *  construction: retention keeps it to roughly a week of meals. */
export function allMealPhotos(db: Database): MealPhotoRow[] {
  return db.all<MealPhotoRow>('SELECT * FROM meal_photos ORDER BY created_at');
}

/**
 * Photos taken before `cutoff` (an ISO-8601 instant) — what the retention sweep
 * clears. Compared against the PHOTO's own created_at, never the meal's date:
 * the meal's date is user-editable now, and a corrected meal time must not
 * expire or resurrect an image.
 */
export function expiredMealPhotos(db: Database, cutoff: string): MealPhotoRow[] {
  return db.all<MealPhotoRow>(
    'SELECT * FROM meal_photos WHERE created_at < ? ORDER BY created_at',
    [cutoff]
  );
}

/** Drop one photo row. The file is the caller's to remove — and if it fails to,
 *  the sweep's orphan pass gets it on the next app open. */
export function deleteMealPhoto(db: Database, id: string): void {
  db.run('DELETE FROM meal_photos WHERE id = ?', [id]);
}

// === Daily targets (0009: nutrition_targets) =================================

/** Append a target version (immutable — changes insert, never update). */
export function setNutritionTargets(db: Database, targets: NewNutritionTargets): string {
  const id = newId(db);
  db.run(
    `INSERT INTO nutrition_targets (id, effective_date, kcal, protein_g, carbs_g, fat_g,
       fiber_g, created_by, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      targets.effective_date,
      targets.kcal ?? null,
      targets.protein_g ?? null,
      targets.carbs_g ?? null,
      targets.fat_g ?? null,
      targets.fiber_g ?? null,
      targets.created_by ?? 'user',
      targets.notes ?? null,
    ]
  );
  return id;
}

/**
 * The target set governing `date`: the newest version effective on or before
 * it (created_at breaks same-day ties). undefined until targets are first set
 * — the UI shows real denominators or none, never a seeded placeholder.
 */
export function activeNutritionTargets(
  db: Database,
  date: string
): NutritionTargetsRow | undefined {
  return db.get<NutritionTargetsRow>(
    `SELECT * FROM nutrition_targets
     WHERE effective_date <= ?
     ORDER BY effective_date DESC, created_at DESC, id DESC
     LIMIT 1`,
    [date]
  );
}
