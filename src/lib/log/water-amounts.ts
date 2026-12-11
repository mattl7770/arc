/**
 * The water quick amounts — **one table, three screens**.
 *
 * Glass / Bottle / Large in the user's DISPLAY unit, as per-unit literals rather
 * than a converted figure: a metric bottle is 500 ml, not the 473 that 16 oz
 * rounds to, and a rounded conversion would log a number the user did not
 * choose.
 *
 * It lives here because three surfaces now offer the same three amounts and they
 * have to agree about what a bottle is:
 *
 *   - `app/water.tsx` — the record's Add block (each amount commits);
 *   - `app/metric-entry.tsx` — the keypad's additive estimates (each amount ADDS
 *     to the readout; the `+` on those faces is load-bearing, and the fact that
 *     they add rather than commit is a property of that screen, not of this
 *     table);
 *   - `src/components/log/quick-add-grid.tsx` — the Log tab's water row, four
 *     cells on the sheet at all times (each commits, like the water screen).
 *     Until 2026-09-21 these were behind a long-press there, which is the bug
 *     the owner reported off device; the table is unchanged, only its visibility.
 *
 * Two copies agreed by luck; a third would not have. The amounts are the only
 * thing shared — every screen keeps its own treatment, its own `+` semantics and
 * its own layout.
 *
 * Pure and DB-free: the caller resolves the user's volume unit
 * (`resolveDisplay(water, units)`) and indexes this with it.
 */

import type { Database } from '@/lib/db/database';
import { getPreferences, getWaterButtons } from '@/lib/db/repositories/user';
import { mostLoggedWaterAmounts } from '@/lib/db/repositories/water';
import { metricByKey, resolveDisplay, roundForDisplay } from '@/lib/log/metrics';

/** One labelled amount, in the display unit that keys it. */
export type WaterQuickAmount = { label: string; amount: number };

/** The three amounts, per volume unit. Keyed by `units.volume`. */
export const WATER_QUICK_AMOUNTS: Record<'oz' | 'ml', readonly WaterQuickAmount[]> = {
  oz: [
    { label: 'Glass', amount: 8 },
    { label: 'Bottle', amount: 16 },
    { label: 'Large', amount: 24 },
  ],
  ml: [
    { label: 'Glass', amount: 240 },
    { label: 'Bottle', amount: 500 },
    { label: 'Large', amount: 750 },
  ],
};

/*
 * `defaultWaterAmount(unit)` — "the amount a surface falls back to when it has
 * nothing else to go on, a Glass" — lived here from 2026-09-14 and is deleted
 * on 2026-09-21 with its one caller. It existed for the Log tab's Water tile,
 * which DERIVED the amount it would log and needed something to fall back to on
 * an empty record. That tile is gone: the Log tab now shows all three vessels
 * plus Other…, so there is no derivation left to fall back from and no surface
 * that has "nothing to go on".
 *
 * Nothing else called it. `app/water.tsx`'s first-run stamp still reaches for
 * `WATER_QUICK_AMOUNTS[unit][0]!` directly, as it always did — a single use is
 * not a duplication, and re-exporting a one-line accessor to serve it would put
 * the helper back with the same caller count it is being removed for.
 */

// --- His own amounts (round 4, E1) -------------------------------------------

/** The labels for amounts that are not the stock three, smallest first. */
const RANKED_LABELS = ['Small', 'Medium', 'Large'] as const;

/**
 * The three buttons, from display amounts in order of preference (his set
 * amounts, or his most-logged first). Pure.
 *
 * - Duplicates count once, and so does anything within 10% of an amount
 *   already there (the same vessel, read in the other unit).
 * - Fewer than three are topped up from the stock amounts, so a new install, or
 *   one amount of history, still offers three.
 * - Shown smallest first. The stock three keep their vessel names (Glass,
 *   Bottle, Large); any other set reads Small, Medium, Large, because a learned
 *   12 oz is not a "glass" ARC can vouch for.
 */
export function waterButtons(unit: 'oz' | 'ml', preferred: readonly number[]): WaterQuickAmount[] {
  const stock = WATER_QUICK_AMOUNTS[unit];
  const amounts: number[] = [];
  for (const n of [...preferred, ...stock.map((q) => q.amount)]) {
    if (amounts.length >= 3) break;
    if (!Number.isFinite(n) || n <= 0) continue;
    // Within 10% of one already there is the same vessel: a learned 16.9 oz
    // (a 500 ml bottle read in ounces) stands in for the stock 16 rather than
    // sitting beside it.
    if (amounts.some((a) => Math.abs(a - n) <= a * 0.1)) continue;
    amounts.push(n);
  }
  amounts.sort((a, b) => a - b);
  const isStock = amounts.every((n, i) => n === stock[i]?.amount);
  return amounts.map((amount, i) => ({
    label: isStock ? stock[i]!.label : RANKED_LABELS[i]!,
    amount,
  }));
}

/**
 * The buttons every water surface draws — the Log tab, the water screen and
 * the keypad — read fresh: the Settings amounts when he has set them, else his
 * three most-logged of the last 30 days, else 8/16/24 oz (240/500/750 ml).
 * Converted to the display unit as printed (`roundForDisplay`), so the button
 * reads what the row it writes will read.
 */
export function readWaterButtons(db: Database, today: string): WaterQuickAmount[] {
  const units = getPreferences(db).units;
  const unit = units.volume === 'ml' ? 'ml' : 'oz';
  const spec = resolveDisplay(metricByKey('water')!, units);
  let ml: number[] = [];
  try {
    ml = getWaterButtons(db) ?? mostLoggedWaterAmounts(db, today);
  } catch (error) {
    console.warn('[water] could not read the button amounts', error);
  }
  return waterButtons(
    unit,
    ml.map((v) => roundForDisplay(spec, v))
  );
}
