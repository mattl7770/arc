/**
 * What a reassessment changed, in lines he can read before he saves (round 4,
 * L3: "shows what changed before saving"). Pure: the meal as it stands and the
 * proposed rows go in, one line per change comes out.
 *
 * Items are matched by name, case and spacing aside (the one key both sides
 * share; a proposal has no ids). A name on one side only is an add or a
 * removal; a name on both whose energy moved by 5 kcal or more is a change.
 * Rows that did not move are not listed: the full table is below the lines.
 */
export type ChangeSide = { name: string; kcal: number | null };

export type MealChange =
  | { kind: 'added'; name: string; kcal: number | null }
  | { kind: 'removed'; name: string; kcal: number | null }
  | { kind: 'changed'; name: string; from: number | null; to: number | null };

const key = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim();

/** Energy moves smaller than this are not a change worth a line. */
export const CHANGE_KCAL_MIN = 5;

export function mealChanges(
  before: readonly ChangeSide[],
  after: readonly ChangeSide[]
): MealChange[] {
  const out: MealChange[] = [];
  const left = new Map<string, ChangeSide[]>();
  for (const item of before) {
    const list = left.get(key(item.name)) ?? [];
    list.push(item);
    left.set(key(item.name), list);
  }
  for (const item of after) {
    const match = left.get(key(item.name))?.shift();
    if (!match) {
      out.push({ kind: 'added', name: item.name, kcal: item.kcal });
      continue;
    }
    const moved =
      (match.kcal === null) !== (item.kcal === null) ||
      (match.kcal !== null &&
        item.kcal !== null &&
        Math.abs(match.kcal - item.kcal) >= CHANGE_KCAL_MIN);
    if (moved) out.push({ kind: 'changed', name: item.name, from: match.kcal, to: item.kcal });
  }
  for (const rest of left.values()) {
    for (const item of rest) out.push({ kind: 'removed', name: item.name, kcal: item.kcal });
  }
  return out;
}

const kcalText = (kcal: number | null) =>
  kcal === null ? 'no energy recorded' : `${Math.round(kcal)} kcal`;

/** One change as a line: "Added Fries, 380 kcal" · "Removed Bun" · "Burger 600 → 650 kcal". */
export function changeLine(change: MealChange): string {
  if (change.kind === 'added') return `Added ${change.name}, ${kcalText(change.kcal)}`;
  if (change.kind === 'removed') return `Removed ${change.name}, ${kcalText(change.kcal)}`;
  const from = change.from === null ? 'no energy' : String(Math.round(change.from));
  const to = change.to === null ? 'no energy' : `${Math.round(change.to)} kcal`;
  return `${change.name}: ${from} → ${to}`;
}
