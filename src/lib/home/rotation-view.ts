/**
 * What Home and the item sheet show for a linked row or a rotation (round 4,
 * C1/P1/P2), as pure functions so db/protocols.test.mjs pins them.
 *
 *   - A row LINKED to a saved workout, while open, is a door into the logger
 *     on that workout: tapping it opens `/workout-live?routineId=…`, which
 *     pre-fills the workout's exercises and target sets (C2: last time's
 *     weights and reps stay grey hints; a ✓ on an untouched set accepts them).
 *     A live session already open is resumed instead — the logger has one
 *     draft slot, and the Train hub's "already in progress" rule holds.
 *   - A rotation's row prints the Coach's one line of why when the Coach
 *     picked today's session, and offers every session plus a rest day.
 */
import type { MissionItem } from '@/types/home';

export type Href = { pathname: string; params?: Record<string, string> };

/**
 * Where tapping an OPEN linked row goes, or null when the tap should stay the
 * toggle (no link, or the row is already acted on — un-ticking stays a tap).
 */
export function linkedRowHref(
  item: Pick<MissionItem, 'routineId' | 'status'>,
  liveSessionOpen: boolean
): Href | null {
  if (!item.routineId || item.status !== 'pending') return null;
  return liveSessionOpen
    ? { pathname: '/workout-live', params: { resume: '1' } }
    : { pathname: '/workout-live', params: { routineId: item.routineId } };
}

/** The Coach's why on a rotation row, when the Coach picked its session. */
export function pickWhyLine(item: Pick<MissionItem, 'rotation' | 'status'>): string | null {
  const rotation = item.rotation;
  if (!rotation || rotation.pickBy !== 'coach' || !rotation.pickWhy) return null;
  return rotation.pickWhy;
}

/** One choice in the session chooser. `session` null is the rest day. */
export type SessionChoice = { label: string; session: string | null; current: boolean };

/**
 * The chooser's options for one rotation: each session in order (the order's
 * next one marked), then a rest day. `current` marks what today shows.
 */
export function sessionChoices(rotation: {
  sessions: { id: string; title: string }[];
  next: { id: string };
  row: { sessionId: string | null } | null;
  resting: boolean;
}): SessionChoice[] {
  const showing = rotation.resting ? null : (rotation.row?.sessionId ?? null);
  return [
    ...rotation.sessions.map((s) => ({
      label: s.id === rotation.next.id ? `${s.title} (next in order)` : s.title,
      session: s.id,
      current: !rotation.resting && s.id === showing,
    })),
    { label: 'Rest day', session: null, current: rotation.resting },
  ];
}

/** The line Home draws for a rotation a rest-day pick took off today. */
export function restLine(rotation: {
  title: string;
  pick: { by: 'coach' | 'owner'; why: string | null } | null;
}): { title: string; note: string; why: string | null } {
  const coach = rotation.pick?.by === 'coach';
  return {
    title: `Rest day · ${rotation.title}`,
    note: coach ? 'Coach pick · not counted' : 'Your pick · not counted',
    why: coach ? (rotation.pick?.why ?? null) : null,
  };
}
