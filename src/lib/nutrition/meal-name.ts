/**
 * The local meal-naming rule (round 4, L6; owner, 2026-12-11: "adding a food
 * should rename the meal"). When a meal's contents change and no model call is
 * running for that change, its name is rebuilt from its items:
 *
 *   one item       "Burger"
 *   two            "Burger & fries"
 *   three, short   "Burger, fries & shake"   (the list fits {@link LIST_MAX} chars)
 *   otherwise      "Protein bar + 2 more"
 *
 * The biggest item by energy leads (an unpriced one sorts last); ties keep the
 * order they were logged in. A combine's stand-in "(as logged)" reads as the
 * meal it stood for. Two rows of the same name count once.
 *
 * Pure and deterministic, so db/nutrition-v2.test.mjs pins it. A name he typed
 * is never passed here: `refreshMealName` (src/lib/db/repositories/nutrition.ts)
 * checks `meals.name_typed` (0073) first.
 */

/** The longest "A, b & c" the rule writes before it says "+ N more" instead. */
export const LIST_MAX = 32;

export type NameableItem = { name: string; kcal: number | null };

/** Capitalised words that stay capitalised mid-name: "Greek yogurt", "Caesar salad". */
const PROPER_LEADS = new Set([
  'american',
  'cajun',
  'caesar',
  'california',
  'chinese',
  'dijon',
  'english',
  'french',
  'greek',
  'indian',
  'italian',
  'japanese',
  'korean',
  'lebanese',
  'mexican',
  'persian',
  'spanish',
  'swiss',
  'thai',
  'turkish',
  'vietnamese',
]);

/** "Fries" → "fries" when it reads as an ordinary word; "BBQ wings" and
 *  "Greek yogurt" stay as they are. */
function lowerLead(name: string): string {
  const first = name.split(' ')[0] ?? '';
  if (!/^[A-Z][a-z]+$/.test(first) || PROPER_LEADS.has(first.toLowerCase())) return name;
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function upperLead(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * The name the rule gives a meal holding `items` (top-level rows, in logged
 * order, a dish's kcal being its parts' sum), or null when there is nothing to
 * name it after — the meal then keeps the name it has.
 */
export function mealNameFromItems(items: readonly NameableItem[]): string | null {
  const seen = new Set<string>();
  const named = items
    .map((item, index) => ({
      name: item.name
        .replace(/ \(as logged\)$/, '')
        .replace(/\s+/g, ' ')
        .trim(),
      kcal: item.kcal,
      index,
    }))
    .filter((item) => {
      const key = item.name.toLowerCase();
      if (item.name === '' || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (b.kcal ?? -1) - (a.kcal ?? -1) || a.index - b.index)
    .map((item) => item.name);
  if (named.length === 0) return null;
  const lead = upperLead(named[0]!);
  if (named.length === 1) return lead;
  const rest = named.slice(1).map(lowerLead);
  if (named.length === 2) {
    const pair = `${lead} & ${rest[0]}`;
    if (pair.length <= LIST_MAX) return pair;
  }
  if (named.length === 3) {
    const list = `${lead}, ${rest[0]} & ${rest[1]}`;
    if (list.length <= LIST_MAX) return list;
  }
  return `${lead} + ${named.length - 1} more`;
}
