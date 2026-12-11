/**
 * Rotations (round 4, P1/P3): which session of an ordered list comes next.
 *
 * A rotation item cycles through sessions — Push, Pull, Legs — each one a
 * saved workout. The item's cadence decides which DAYS it lands on; this file
 * decides which SESSION, from the record of what was done. Pure: the history
 * is handed in (src/lib/db/repositories/mission-generate.ts reads it), so
 * db/protocols.test.mjs drives every rule here without a database.
 *
 * ## The rule: a pass through the list
 *
 * Walk the completed sessions oldest first, collecting them into the current
 * PASS. When the pass holds every session in the list, it is complete and a new
 * one starts. The next session is the first in list order not yet in the
 * current pass.
 *
 * That one rule gives each behaviour the owner asked for:
 *
 *   - **a missed session waits** (P3). Nothing was completed, so nothing moved:
 *     Pull stays next until Pull is done, and the week's count ends short;
 *   - **a session done out of order does not lose the one it jumped.** If the
 *     Coach picked Legs on a day Pull was next, Legs joins the pass and Pull is
 *     still next tomorrow. A "one after the last done" rule would have skipped
 *     Pull for the rest of the cycle;
 *   - **an edit to the list is read against the list as it is now.** A done
 *     session no longer in the list is ignored; a session added mid-pass is
 *     simply not in it yet, so it comes up in its place in the order.
 *
 * It is arithmetic over facts, not a judgment: whether today should be Pull at
 * all, or a rest day, is the Coach's call (the daily pick), never this file's.
 */
import type { RotationSession } from './types';

/**
 * The session ids done in the current, unfinished pass through `sessions`.
 * `done` is every completed session of this item, OLDEST FIRST.
 */
export function rotationPass(
  sessions: readonly RotationSession[],
  done: readonly string[]
): Set<string> {
  const known = new Set(sessions.map((session) => session.id));
  let pass = new Set<string>();
  for (const id of done) {
    if (!known.has(id)) continue;
    pass.add(id);
    if (pass.size === known.size) pass = new Set<string>();
  }
  return pass;
}

/**
 * The next session in order, or null for an empty list. `done` is every
 * completed session of this item, oldest first.
 */
export function rotationNext<T extends RotationSession>(
  sessions: readonly T[],
  done: readonly string[]
): T | null {
  if (sessions.length === 0) return null;
  const pass = rotationPass(sessions, done);
  return sessions.find((session) => !pass.has(session.id)) ?? sessions[0]!;
}

/**
 * The session a finished workout stands for on a rotation row: the row's own
 * session when the workout is its workout (a list may name one workout twice),
 * else the first session in order that names it, else null — a workout the
 * rotation does not name is not one of its sessions.
 */
export function sessionForRoutine(
  sessions: readonly { id: string; routine_id: string }[],
  routineId: string | null,
  ownSessionId: string | null
): string | null {
  if (routineId === null) return null;
  const own = sessions.find((s) => s.id === ownSessionId);
  if (own && own.routine_id === routineId) return own.id;
  return sessions.find((s) => s.routine_id === routineId)?.id ?? null;
}
