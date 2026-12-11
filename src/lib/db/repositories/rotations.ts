/**
 * Rotations on a day (round 4, P1–P3): what each rotation shows today, and the
 * one write that changes it — choosing today's session, or a rest day.
 *
 * Two surfaces call {@link chooseRotationSession}: Home (the owner's tap, on
 * the row's sheet or on a rest line) and the coach pass (a `PLAN PICK` line,
 * src/lib/home/plan-lines.ts, applied after the pass returns). Neither shows a
 * card, by the owner's answer to P2: choosing inside the protocol is not an
 * edit to the protocol. Changing the protocol itself still goes through
 * `update_protocol` and its card.
 *
 * What the refusals are for — none of them is a judgment about training:
 *
 *   - `not-today`  the rotation does not land today (its week is met, its day
 *                  is not this one, the protocol is paused or ended);
 *   - `settled`    today's row was already ticked, skipped or partly done:
 *                  the record of what happened is not re-labelled;
 *   - `owner`      he chose today himself, and a pass does not overrule him;
 *   - `session`    the session named is not in the rotation.
 */
import type { Database } from '../database';
import { parseProtocolContent } from '@/lib/protocols/content';
import { phaseOn } from '@/lib/protocols/phase';
import type { RotationSession } from '@/lib/protocols/types';

import { listMission } from './mission';
import {
  quotaDoneThisWeek,
  quotaKey,
  rederiveMissionForDay,
  rotationOrderNext,
} from './mission-generate';
import { getCurrentVersion, listProtocols } from './protocols';
import {
  PICK_WHY_MAX,
  readRotationPicks,
  rotationKey,
  writeRotationPick,
  type RotationPick,
  type RotationPickBy,
} from './rotation-picks';

/** One rotation, as today stands. */
export type RotationToday = {
  key: string;
  protocolId: string;
  protocolName: string;
  itemId: string;
  /** The item's own title ("Lift"). */
  title: string;
  /** In order, with the workouts' current names; deleted workouts left out. */
  sessions: { id: string; title: string; routineId: string }[];
  /** The cadence's weekly count, when it is an N-per-week quota. */
  perWeek: number | null;
  /** Completed this week, today included. */
  doneThisWeek: number;
  /** The session the order gives today, whatever was picked. */
  next: { id: string; title: string; routineId: string };
  /** Today's pick, if someone made one. */
  pick: RotationPick | null;
  /** Today's row, when the rotation has one on the list. */
  row: { id: string; status: string; sessionId: string | null } | null;
  /** A rest-day pick took it off today. */
  resting: boolean;
};

type LiveSession = RotationSession & { routineId: string };

function liveSessions(db: Database, sessions: RotationSession[]): LiveSession[] {
  const names = new Map(
    db.all<{ id: string; name: string }>('SELECT id, name FROM routines').map((r) => [r.id, r.name])
  );
  return sessions
    .filter((s) => names.has(s.routine_id))
    .map((s) => ({ ...s, title: names.get(s.routine_id) ?? s.title, routineId: s.routine_id }));
}

const view = (s: LiveSession) => ({ id: s.id, title: s.title, routineId: s.routineId });

/**
 * Every rotation that is ON today: one with a row on today's list, or one a
 * rest-day pick took off it. Read-only. `today` is the logical day.
 */
export function rotationsToday(db: Database, today: string): RotationToday[] {
  const picks = readRotationPicks(db, today);
  const mission = listMission(db, today);
  const done = quotaDoneThisWeek(db, today);
  const out: RotationToday[] = [];
  for (const protocol of listProtocols(db)) {
    if (!protocol.isActive || protocol.versionNumber === null) continue;
    const content = parseProtocolContent(getCurrentVersion(db, protocol.id)?.content ?? null);
    const state = phaseOn(content, protocol.startedOn ?? today, today);
    if (state.kind !== 'running') continue;
    for (const item of state.window.phase.items) {
      if (!item.sessions || item.sessions.length === 0) continue;
      const sessions = liveSessions(db, item.sessions);
      if (sessions.length === 0) continue;
      const key = rotationKey(protocol.id, item.id);
      const pick = picks.get(key) ?? null;
      const row = mission.find(
        (m) => m.protocolId === protocol.id && m.itemId === item.id && m.carriedDays === undefined
      );
      const resting = !row && pick !== null && pick.session === null;
      if (!row && !resting) continue;
      const next = rotationOrderNext(db, protocol.id, item.id, sessions, today) ?? sessions[0]!;
      out.push({
        key,
        protocolId: protocol.id,
        protocolName: protocol.name,
        itemId: item.id,
        title: item.title,
        sessions: sessions.map(view),
        next: view(next),
        perWeek: item.cadence.kind === 'quota' ? item.cadence.per_week : null,
        doneThisWeek: done.get(quotaKey(protocol.id, item.id)) ?? 0,
        pick,
        row: row ? { id: row.id, status: row.status, sessionId: row.rotation?.sessionId ?? null } : null,
        resting,
      });
    }
  }
  return out;
}

export type ChooseResult =
  | { ok: true; rotation: RotationToday | null }
  | { ok: false; reason: 'not-today' | 'settled' | 'owner' | 'session' };

/**
 * Choose today's session of one rotation (`sessionId`), or a rest day (null),
 * and re-derive today so the list shows it at once. The Coach's `why` is kept
 * (trimmed, at most {@link PICK_WHY_MAX} characters, or refused upstream); the
 * owner's pick carries none.
 */
export function chooseRotationSession(
  db: Database,
  today: string,
  protocolId: string,
  itemId: string,
  sessionId: string | null,
  by: RotationPickBy,
  why: string | null = null
): ChooseResult {
  const rotation = rotationsToday(db, today).find(
    (r) => r.protocolId === protocolId && r.itemId === itemId
  );
  if (!rotation) return { ok: false, reason: 'not-today' };
  if (rotation.row && rotation.row.status !== 'pending') return { ok: false, reason: 'settled' };
  if (by === 'coach' && rotation.pick?.by === 'owner') return { ok: false, reason: 'owner' };
  if (sessionId !== null && !rotation.sessions.some((s) => s.id === sessionId)) {
    return { ok: false, reason: 'session' };
  }
  const line = by === 'coach' && why ? why.trim().slice(0, PICK_WHY_MAX) : null;
  writeRotationPick(db, today, rotation.key, {
    session: sessionId,
    why: line && line.length > 0 ? line : null,
    by,
  });
  rederiveMissionForDay(db, today);
  return {
    ok: true,
    rotation:
      rotationsToday(db, today).find((r) => r.protocolId === protocolId && r.itemId === itemId) ??
      null,
  };
}
