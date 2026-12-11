/**
 * The meal-templates data layer (0018): reusable named meals a user builds once
 * and logs repeatedly ("Protein oats", "Post-workout shake").
 *
 * A template is a STAMP, not a link: logging from it creates independent
 * `meals` + `meal_items` (via the nutrition repo's logMealWithItems), so
 * editing or deleting a template never rewrites meals already logged from it —
 * the same snapshot discipline meal_items already follow. Templates can be
 * built from scratch or captured retroactively from a logged meal
 * (saveMealAsTemplate — MacroFactor's "bundle these into a combo").
 *
 * Depends only on the {@link Database} interface — never op-sqlite — so it runs
 * on device and against node:sqlite in db/nutrition-v2.test.mjs.
 */
import type { Database } from '../database';
import { newId } from '../id';
import { normalizeFoodName } from './foods';
import { leafMealItems } from '@/lib/nutrition/composite';

import { listMealItems, logMealWithItems, repeatMicros } from './nutrition';
import type {
  MealTemplateItemRow,
  MealTemplateRow,
  MealTemplateSummary,
  NewMealItem,
  NewMealTemplate,
} from '@/lib/nutrition/types';

function insertTemplateItem(db: Database, templateId: string, item: NewMealItem): string {
  const id = newId(db);
  // A count of pieces travels WITH its noun (0065): `2 eggs` saved into a
  // template is still two eggs when it is logged back out. The pair is written
  // whole — a noun with no count names nothing — exactly as `insertMealItem`
  // writes it.
  const noun = item.piece_name?.trim() || null;
  const pieceName = item.serving_qty != null ? noun : null;
  db.run(
    `INSERT INTO meal_template_items (id, template_id, food_id, name, amount, unit, serving_qty,
       kcal, protein_g, carbs_g, fat_g, fiber_g, micros, piece_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      templateId,
      item.food_id ?? null,
      item.name,
      item.amount ?? null,
      item.unit ?? 'g',
      item.serving_qty ?? null,
      item.kcal ?? null,
      item.protein_g ?? null,
      item.carbs_g ?? null,
      item.fat_g ?? null,
      item.fiber_g ?? null,
      item.micros ?? null,
      pieceName,
    ]
  );
  return id;
}

/** Create a template and its items in one transaction; returns the new id. */
export function createTemplate(db: Database, template: NewMealTemplate): string {
  const id = newId(db);
  db.transaction(() => {
    db.run(`INSERT INTO meal_templates (id, name, name_norm, notes) VALUES (?, ?, ?, ?)`, [
      id,
      template.name,
      normalizeFoodName(template.name),
      template.notes ?? null,
    ]);
    for (const item of template.items) insertTemplateItem(db, id, item);
  });
  return id;
}

/**
 * Capture a logged meal as a reusable template — its items snapshot across
 * (including micros), confidence dropped (a template is a curated recipe, not
 * an estimate). Returns the new template id, or null if the meal is gone or
 * has no items (a free-form meal has nothing itemized to templatize).
 */
export function saveMealAsTemplate(db: Database, mealId: string, name: string): string | null {
  // LEAVES only (0058): `meal_template_items` cannot express a composite, so a
  // pizza saves as its parts rather than as a header with no numbers. Honest —
  // a template IS a curated list of priced lines — and nothing moves, because
  // the parts are exactly the rows the meal's own totals were summed from.
  const items = leafMealItems(listMealItems(db, mealId));
  if (items.length === 0) return null;
  return createTemplate(db, {
    name,
    items: items.map((i) => ({
      food_id: i.food_id,
      name: i.name,
      amount: i.amount,
      unit: i.unit,
      serving_qty: i.serving_qty,
      // A plain item's count of pieces rides with its noun (0065). A part's is
      // NULL by construction, and a header — the one other row that counts —
      // is not a leaf, so a dish's slices still flatten away with its name.
      piece_name: i.piece_name,
      kcal: i.kcal,
      protein_g: i.protein_g,
      carbs_g: i.carbs_g,
      fat_g: i.fat_g,
      fiber_g: i.fiber_g,
      micros: i.micros,
    })),
  });
}

export function getTemplate(db: Database, id: string): MealTemplateRow | undefined {
  return db.get<MealTemplateRow>('SELECT * FROM meal_templates WHERE id = ?', [id]);
}

export function listTemplateItems(db: Database, templateId: string): MealTemplateItemRow[] {
  return db.all<MealTemplateItemRow>(
    'SELECT * FROM meal_template_items WHERE template_id = ? ORDER BY created_at, id',
    [templateId]
  );
}

/** Templates newest-first, each with its rolled-up totals + item count. */
export function listTemplates(db: Database): MealTemplateSummary[] {
  const rows = db.all<
    MealTemplateRow & {
      kcal: number | null;
      protein_g: number | null;
      carbs_g: number | null;
      fat_g: number | null;
      item_count: number;
    }
  >(
    `SELECT t.*,
            sum(ti.kcal)      AS kcal,
            sum(ti.protein_g) AS protein_g,
            sum(ti.carbs_g)   AS carbs_g,
            sum(ti.fat_g)     AS fat_g,
            count(ti.id)      AS item_count
     FROM meal_templates t
     LEFT JOIN meal_template_items ti ON ti.template_id = t.id
     GROUP BY t.id
     ORDER BY t.created_at DESC, t.id`
  );
  return rows.map(({ kcal, protein_g, carbs_g, fat_g, item_count, ...template }) => ({
    template,
    kcal,
    protein_g,
    carbs_g,
    fat_g,
    itemCount: item_count,
  }));
}

export function renameTemplate(
  db: Database,
  id: string,
  meta: { name: string; notes?: string | null }
): void {
  db.run('UPDATE meal_templates SET name = ?, name_norm = ?, notes = ? WHERE id = ?', [
    meta.name,
    normalizeFoodName(meta.name),
    meta.notes ?? null,
    id,
  ]);
}

/** Delete a template; its items follow via ON DELETE CASCADE. Logged meals are
 * untouched — the template was only ever a stamp. */
export function deleteTemplate(db: Database, id: string): void {
  db.run('DELETE FROM meal_templates WHERE id = ?', [id]);
}

/**
 * Log a real meal from a template onto `date` at `time`. The template's items
 * are copied as fresh meal_items (snapshots, not links), so the logged meal
 * stands on its own and later template edits never touch it. The meal is named
 * after the template. A template is a plan, and a micro key its item never
 * recorded is filled from the linked food as it stands now (`repeatMicros`):
 * the 'Morning latte' saved before 0063 logs with its caffeine. Returns the new
 * meal id, or null if the template is gone or empty.
 */
export function logMealFromTemplate(
  db: Database,
  templateId: string,
  date: string,
  time: string | null
): string | null {
  const template = getTemplate(db, templateId);
  if (!template) return null;
  const items = templateItemsToLog(db, templateId);
  if (items.length === 0) return null;
  // A saved meal's name is one he chose (0073): never renamed by an add.
  return logMealWithItems(db, { date, time, name: template.name, name_typed: true, items })
    .mealId;
}

/**
 * A template's items as items to log — what {@link logMealFromTemplate} logs,
 * and what Add food adds when a saved meal is picked from search (2026-10-21,
 * item 74). Empty when the template is gone or holds nothing.
 */
export function templateItemsToLog(db: Database, templateId: string): NewMealItem[] {
  return listTemplateItems(db, templateId).map((i) => ({
    food_id: i.food_id,
    name: i.name,
    amount: i.amount,
    unit: i.unit,
    serving_qty: i.serving_qty,
    // `2 eggs` logs as two eggs (0065); NULL keeps a serving count a serving
    // count, through the live join.
    piece_name: i.piece_name,
    kcal: i.kcal,
    protein_g: i.protein_g,
    carbs_g: i.carbs_g,
    fat_g: i.fat_g,
    fiber_g: i.fiber_g,
    micros: repeatMicros(db, i),
  }));
}
