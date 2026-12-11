/**
 * Today's rotation picks (round 4, P2): which session of a rotation today is,
 * or that today is a rest day for it, when someone chose rather than the order.
 *
 * Two people may choose. **The Coach**, in its daily pass, with one line of why
 * and WITHOUT a card (the owner's answer to P2: choosing today's session inside
 * the protocol is not an edit to it); and **the owner**, with a tap, which
 * stands — a later pass does not overrule him (src/lib/db/repositories/rotations.ts
 * refuses it).
 *
 * ## Where it lives, and why there is no migration
 *
 * In `users.preferences.rotationPicks`, as `{ day, picks: { "<protocol>:<item>":
 * pick } }` — the `dayPlan` / `coachPass` pattern for a value that belongs to
 * one day and is replaced whole when the day changes. A pick for another day
 * reads as no pick at all, so yesterday's choice can never steer today. The
 * history of what was actually DONE is the mission rows themselves (each
 * rotation row carries its session), which is all the order needs.
 *
 * The generator reads this (mission-generate.ts `planForDay`) so a pick and the
 * day's plan can never disagree: choosing re-derives today through the one
 * diff every protocol change goes through.
 *
 * Read-only here, apart from {@link writeRotationPick}; the rules about WHEN a
 * pick may be written live in ./rotations.ts.
 */
import type { Database } from '../database';
import { getOrCreateUser } from './user';

/** Who chose. The owner's choice stands over the Coach's for the rest of the day. */
export type RotationPickBy = 'coach' | 'owner';

export type RotationPick = {
  /** The session id chosen, or null for a rest day. */
  session: string | null;
  /** The Coach's one line of why; null on the owner's own pick. */
  why: string | null;
  by: RotationPickBy;
};

/** One rotation's identity in the pick map: protocol and item. */
export const rotationKey = (protocolId: string, itemId: string): string =>
  `${protocolId}:${itemId}`;

/** The longest why-line a pick keeps — the smart-day reason's limit. */
export const PICK_WHY_MAX = 90;

function preferencesOf(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function readPick(value: unknown): RotationPick | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (r['by'] !== 'coach' && r['by'] !== 'owner') return null;
  const session = r['session'];
  if (session !== null && (typeof session !== 'string' || session === '')) return null;
  const why = typeof r['why'] === 'string' && r['why'].trim() !== '' ? r['why'].trim() : null;
  return { session, why, by: r['by'] };
}

/**
 * The picks standing for `date`, keyed by {@link rotationKey}. Empty for any
 * other day. A pure read: it never creates the profile row, so `planForDay`
 * stays a read over the database it is handed.
 */
export function readRotationPicks(db: Database, date: string): Map<string, RotationPick> {
  const row = db.get<{ preferences: string | null }>(
    'SELECT preferences FROM users ORDER BY created_at, id LIMIT 1'
  );
  const section = preferencesOf(row?.preferences)['rotationPicks'];
  const out = new Map<string, RotationPick>();
  if (!section || typeof section !== 'object' || Array.isArray(section)) return out;
  const s = section as Record<string, unknown>;
  if (s['day'] !== date) return out;
  const picks = s['picks'];
  if (!picks || typeof picks !== 'object' || Array.isArray(picks)) return out;
  for (const [key, value] of Object.entries(picks as Record<string, unknown>)) {
    const pick = readPick(value);
    if (pick) out.set(key, pick);
  }
  return out;
}

/**
 * Write (or, with null, clear) one rotation's pick for `date`. Picks standing
 * for another day are dropped in the same write: the section only ever holds
 * one day.
 */
export function writeRotationPick(
  db: Database,
  date: string,
  key: string,
  pick: RotationPick | null
): void {
  const user = getOrCreateUser(db);
  const preferences = preferencesOf(user.preferences);
  const standing = readRotationPicks(db, date);
  if (pick === null) standing.delete(key);
  else standing.set(key, pick);
  if (standing.size === 0) delete preferences['rotationPicks'];
  else preferences['rotationPicks'] = { day: date, picks: Object.fromEntries(standing) };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(preferences), user.id]);
}
