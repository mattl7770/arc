/**
 * WHEN the coach pass runs — the deterministic half of proactivity.
 *
 * This module decides only whether to wake the model, never what it should
 * conclude. Three triggers:
 *
 *   DAILY — once per calendar day, on first app open. Bounded by a stored
 *   date, so re-opening the app ten times costs one pass.
 *
 *   EVENING — the first open after {@link EVENING_FROM} (0064, owner's Q4), when
 *   Coach nudges are on. The last look before tomorrow, so the pass that can
 *   plan tomorrow's notifications. It is also the day's look when it is the
 *   day's first open, so an evening-only day costs one pass, not two.
 *
 *   SIGNAL — an attention router: when something appears that was NOT there at
 *   the last pass, the day deserves a second look without waiting for tomorrow.
 *   Keyed by id so the same standing signal (an HRV trend that persists for a
 *   week) fires once, not every launch. Two sources fed it until 2026-10-21:
 *   watch-tone insights, and a zone change observed today (0060) — see
 *   {@link currentSignals} for why a landing is one and why nothing about it
 *   reaches the brief. The chief-of-staff release made the sources a LIST,
 *   {@link PASS_SIGNAL_SOURCES} — a lab import, a screening coming due, an
 *   appointment within a week — so the next one is one line.
 *
 * State lives in `users.preferences.coachPass` — the unit-preferences pattern,
 * so no migration. Pure over the {@link Database} interface apart from that
 * read/write; headless-tested in db/coach-pass.test.mjs.
 */
import type { Database } from '@/lib/db/database';
import { forwardCursor, getDayStartsAt, logicalDate, todayISODate } from '@/lib/db/date';
import { getNudgeSettings, upcomingNudges } from '@/lib/db/repositories/coach-nudges';
import { timezoneChangesOn } from '@/lib/db/repositories/day-meta';
import { dueScreenings, upcomingAppointments } from '@/lib/db/repositories/screenings';
import { getOrCreateUser } from '@/lib/db/repositories/user';
import { clockOf, inQuietHours } from '@/lib/notifications/nudge-plan';
import { isActionableShift } from '@/lib/timezone/classify';

import { computeFindings } from './findings';
import { computeInsights } from './insights';
import { activeUsageResolution } from './usage-policy';
import type { PassTrigger } from './coach-pass';

export type PassState = {
  /** YYYY-MM-DD of the last pass of any kind. */
  lastDate: string | null;
  /** Insight ids present at the last pass — the attention router's memory. */
  seenSignals: string[];
  /** The logical day of the last EVENING pass (0064). */
  lastEvening: string | null;
  /**
   * The logical day a pass last SPOKE (a silent one leaves it). The morning
   * check-in reads it: a tap after the day's note was written shows that note
   * rather than paying for a second one.
   */
  lastSpoke: string | null;
  /**
   * Check-ins already answered today, as `<key>@<day>` — `morning@2026-09-26`,
   * `reminder:<id>@2026-09-26`. A tap replayed by a relaunch, or tapped twice,
   * is answered once. Only today's are kept.
   */
  checkins: string[];
  /**
   * Finding ids (src/lib/ai/findings.ts) a pass has already been SHOWN and
   * that still stand. The pass's Findings block counts these rather than
   * re-listing them, so a standing duplicate is raised once, not every
   * morning; one that resolves drops out, so if it recurs it is new again.
   * Not a trigger: a new finding waits for the next pass.
   */
  seenFindings: string[];
  /**
   * ISO instant the last pass that reached the model STARTED (round 4, C4) —
   * any kind. New data is data created after it, and the replan waits
   * {@link REPLAN_MIN_GAP_MIN} from it.
   */
  lastRunAt: string | null;
  /** The logical day {@link PassState.replans} counts, and the count. */
  replanDay: string | null;
  replans: number;
};

const EMPTY: PassState = {
  lastDate: null,
  seenSignals: [],
  lastEvening: null,
  lastSpoke: null,
  checkins: [],
  seenFindings: [],
  lastRunAt: null,
  replanDay: null,
  replans: 0,
};

/** The evening pass is the first open at or after this wall-clock time. */
export const EVENING_FROM = '18:00';

/**
 * Is it the evening of the logical day? At or after {@link EVENING_FROM}, or in
 * the small hours before a late day boundary — 01:00 under an 04:00 boundary
 * is still the evening of the day it belongs to. Under the default midnight
 * boundary that second case never arises.
 */
export function isEveningAt(now: Date, dayStartsAt: string = getDayStartsAt()): boolean {
  const clock = clockOf(now);
  if (clock >= EVENING_FROM) return true;
  return dayStartsAt !== '00:00' && clock < dayStartsAt;
}

function parsePreferences(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getPassState(db: Database): PassState {
  const section = parsePreferences(getOrCreateUser(db).preferences)['coachPass'];
  if (!section || typeof section !== 'object' || Array.isArray(section)) return EMPTY;
  const record = section as Record<string, unknown>;
  const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
  return {
    lastDate: typeof record.lastDate === 'string' ? record.lastDate : null,
    seenSignals: strings(record.seenSignals),
    lastEvening: typeof record.lastEvening === 'string' ? record.lastEvening : null,
    lastSpoke: typeof record.lastSpoke === 'string' ? record.lastSpoke : null,
    checkins: strings(record.checkins),
    seenFindings: strings(record.seenFindings),
    lastRunAt: typeof record.lastRunAt === 'string' ? record.lastRunAt : null,
    replanDay: typeof record.replanDay === 'string' ? record.replanDay : null,
    replans:
      typeof record.replans === 'number' && Number.isFinite(record.replans) ? record.replans : 0,
  };
}

export function setPassState(db: Database, state: Partial<PassState>): void {
  const user = getOrCreateUser(db);
  const preferences = parsePreferences(user.preferences);
  preferences.coachPass = { ...EMPTY, ...state };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(preferences), user.id]);
}

/**
 * The signals worth waking the Coach for: anything it should act on.
 *
 * ## Two sources, and why a landing is the second one
 *
 * The first is the watch-tone insights — the attention router this module was
 * written for. The second (0060, owner's Q5(a)) is a **zone change observed
 * today**: a landing is a moment where the day's plan, the reminders and the
 * body's clock have all just moved, and it is neither the daily pass nor a new
 * insight, so nothing would have woken the model for it.
 *
 * What the Coach does with it is entirely the model's call — it is handed the
 * fact through the state block like any other turn and may well decide there is
 * nothing worth saying. **Nothing enters `computeInsights`**, so Home's brief is
 * byte-identical on a seam day, the uncached `Signals:` line does not move, and
 * `get_insights` returns what it returned before. A `timezone-changed` insight
 * with a `kind` the brief excludes was considered and rejected: the precedent
 * exists, but it widens `InsightKind` for something that is not an insight and
 * still lands in a read tool. This is a second source in a function that already
 * returns a sorted list of ids.
 *
 * **Keyed on the ROW ID, not the date**, and that is what makes it fire once per
 * seam rather than once per marked day. A change that crossed the day boundary
 * marks TWO days and both of them see the same id; `markPassRan` stores it on
 * the first, so the second does not re-fire. Once per seam by construction, with
 * no bookkeeping of its own.
 *
 * Reading the row — not the observer's return value — is also what makes the
 * ordering in `app/_layout.tsx` soft: if a resume ever read this before
 * `onForeground` wrote, the landing turn fires on the next foreground instead of
 * never.
 */
export function currentSignals(db: Database, now: Date): string[] {
  return passSignals(db, now)
    .map((signal) => signal.id)
    .sort();
}

/** One thing worth a look: a stable id (the router's memory) and words for the pass. */
export type PassSignal = { id: string; label: string };

/**
 * A source of signals. `waitsOutQuietHours`: a signal from it does not WAKE a
 * pass inside quiet hours (Settings › Coach) — it waits for the next foreground
 * after them. It is still remembered by any pass that runs meanwhile, so a
 * daily pass at 06:00 that already saw it does not pay for a second look at
 * 07:00.
 */
export type PassSignalSource = {
  name: string;
  waitsOutQuietHours: boolean;
  signals: (db: Database, now: Date) => PassSignal[];
};

/** A lab report imported within this many days is news. */
const LAB_IMPORT_FRESH_DAYS = 3;
/** An appointment this close is worth a word ahead of it (owner, 2026-10-21). */
const APPOINTMENT_AHEAD_DAYS = 7;

/**
 * THE TRIGGER LIST (chief-of-staff release, Track 2 item 2). Each entry is one
 * source; adding one is one line here and nothing else — the router, the
 * dedupe and the quiet-hours rule are below and shared. Each id carries what
 * would make it news AGAIN (a screening's due date, an appointment's time), so
 * a rescheduled visit is a new signal and a standing one is not.
 *
 * The record-hygiene findings (src/lib/ai/findings.ts, merged separately)
 * join as one entry — the finding's own stable id is the router's memory, so
 * a finding fires once and a resolved one leaves the set:
 *   { name: 'record finding', waitsOutQuietHours: true, signals: (db, now) =>
 *       computeFindings(db, now).map((f) => ({ id: `finding:${f.id}`, label: … })) },
 * and the same merge wires proposals.ts `setFindingLookup`, so a draft may
 * cite the finding it fixes and refuses at the tap once it is resolved.
 */
export const PASS_SIGNAL_SOURCES: PassSignalSource[] = [
  {
    // Record findings (src/lib/ai/findings.ts). Only 'notice' and 'attention'
    // wake a pass; an 'info' one (a single unlogged day) waits for the daily
    // look, which sees every finding anyway. The finding's stable id is the
    // memory, so it fires once and a resolved one leaves the set.
    name: 'record finding',
    waitsOutQuietHours: true,
    signals: (db, now) =>
      computeFindings(db, now)
        .filter((finding) => finding.severity !== 'info')
        .map((finding) => ({ id: `finding:${finding.id}`, label: finding.headline })),
  },
  {
    // Watch-tone insights. This is also the "experiment ready" trigger: a
    // finished window is the `experiment-ready-<id>` insight, tone watch
    // (insights.ts), so it needs no source of its own.
    name: 'watch insight',
    waitsOutQuietHours: false,
    signals: (db, now) =>
      computeInsights(db, now)
        .filter((insight) => insight.tone === 'watch')
        .map((insight) => ({ id: insight.id, label: insight.headline })),
  },
  {
    name: 'timezone landing',
    waitsOutQuietHours: false,
    // A shift under three hours is noted only (round 4 T3): it does not wake
    // the Coach. The state block still carries it on the next turn.
    signals: (db, now) =>
      timezoneChangesOn(db, todayISODate(now))
        .filter((row) => isActionableShift(row.from_offset_min, row.to_offset_min))
        .map((row) => ({
          id: `timezone-changed:${row.id}`,
          label: "the phone's timezone changed today",
        })),
  },
  {
    name: 'lab import',
    waitsOutQuietHours: true,
    signals: (db, now) =>
      db
        .all<{ id: string; collected_at: string }>(
          'SELECT id, collected_at FROM lab_reports WHERE created_at >= ? ORDER BY created_at',
          [new Date(now.getTime() - LAB_IMPORT_FRESH_DAYS * 86_400_000).toISOString()]
        )
        .map((row) => ({
          id: `lab-import:${row.id}`,
          label: `a lab report was imported (drawn ${row.collected_at})`,
        })),
  },
  {
    name: 'screening due',
    waitsOutQuietHours: true,
    signals: (db, now) =>
      dueScreenings(db, todayISODate(now)).map((row) => ({
        id: `screening-due:${row.id}@${row.next_due}`,
        label:
          row.dueStatus === 'overdue'
            ? `screening "${row.name}" is overdue (was due ${row.next_due})`
            : `screening "${row.name}" is coming due (${row.next_due})`,
      })),
  },
  {
    name: 'appointment ahead',
    waitsOutQuietHours: true,
    signals: (db, now) => {
      const horizon = new Date(now.getTime() + APPOINTMENT_AHEAD_DAYS * 86_400_000).toISOString();
      return upcomingAppointments(db, now.toISOString())
        .filter((row) => row.scheduled_at <= horizon)
        .map((row) => ({
          id: `appointment:${row.id}@${row.scheduled_at}`,
          label: `appointment "${row.title}" on ${logicalDate(new Date(row.scheduled_at))}`,
        }));
    },
  },
];

/**
 * Every current signal, in source order. With `wakingOnly`, the ones allowed
 * to wake a pass now: inside quiet hours the sources that wait them out are
 * left out. A source that throws contributes nothing rather than stopping the
 * router — a broken read must not cost the day its look.
 */
export function passSignals(
  db: Database,
  now: Date,
  options: { wakingOnly?: boolean } = {}
): PassSignal[] {
  let quiet = false;
  if (options.wakingOnly) {
    const settings = getNudgeSettings(db);
    quiet = inQuietHours(clockOf(now), settings.quietStart, settings.quietEnd);
  }
  const out: PassSignal[] = [];
  for (const source of PASS_SIGNAL_SOURCES) {
    if (quiet && source.waitsOutQuietHours) continue;
    try {
      out.push(...source.signals(db, now));
    } catch {
      // see above
    }
  }
  return out;
}

/**
 * Should a pass run right now, and why? Null means no — the common case, and
 * the one that keeps this from becoming noise.
 *
 * A clock rolled BACKWARD (timezone travel, a manual clock change) must not
 * re-fire the day's pass: `lastDate` is compared for inequality only when it
 * is in the past, so a stored date "ahead" of today is left alone.
 */
export function duePass(db: Database, now: Date = new Date()): PassTrigger | null {
  const today = todayISODate(now);
  const state = getPassState(db);

  // The evening look comes first: on a day whose FIRST open is after 18:00 it
  // is also the day's look (markPassRan stamps both), so one pass, not two.
  // Only while nudges are on — planning tomorrow's is what it is for, and the
  // owner's Q4 bought it for that. Same rolled-back-clock rule as lastDate.
  if (
    getNudgeSettings(db).enabled &&
    isEveningAt(now) &&
    (state.lastEvening === null || state.lastEvening < today)
  ) {
    return { kind: 'checkin', part: 'evening' };
  }

  if (state.lastDate === null || state.lastDate < today) return { kind: 'daily' };

  // Same day (or a rolled-back clock): only a NEW signal justifies another pass.
  const seen = new Set(state.seenSignals);
  const fresh = passSignals(db, now, { wakingOnly: true }).filter((signal) => !seen.has(signal.id));
  if (fresh.length > 0) {
    return { kind: 'signal', detail: fresh.map((signal) => signal.label).join('; ') };
  }
  // After a signal: a signal pass sees the new data and the pending nudges too.
  return dueReplan(db, now, state);
}

// --- The replan (round 4, C4) -------------------------------------------------------

/** At most one replan this often, counted from the last pass of ANY kind. */
export const REPLAN_MIN_GAP_MIN = 30;
/** At most this many replans a logical day (owner, 2026-12-11). */
export const REPLANS_PER_DAY = 6;

/**
 * What landed since `since` that a planned notification may be about — the
 * owner's list: a workout, a meal, a status, a ticked row. Labels for the
 * pass; nothing here weighs them.
 */
export function newDataSince(db: Database, since: string): string[] {
  const count = (sql: string) => db.get<{ n: number }>(sql, [since])?.n ?? 0;
  const found: string[] = [];
  const workouts = count('SELECT COUNT(*) AS n FROM workouts WHERE created_at > ?');
  const meals = count('SELECT COUNT(*) AS n FROM meals WHERE created_at > ?');
  const statuses = count('SELECT COUNT(*) AS n FROM day_statuses WHERE updated_at > ?');
  const ticked = count(
    `SELECT COUNT(*) AS n FROM log_entries
     WHERE status IN ('completed', 'skipped') AND updated_at > ?`
  );
  if (workouts > 0) found.push(workouts === 1 ? 'a workout logged' : `${workouts} workouts logged`);
  if (meals > 0) found.push(meals === 1 ? 'a meal logged' : `${meals} meals logged`);
  if (statuses > 0) found.push('a status set or changed');
  if (ticked > 0)
    found.push(ticked === 1 ? 'a row ticked or skipped' : `${ticked} rows ticked or skipped`);
  return found;
}

/**
 * Should new data wake one fresh look at the pending notifications? Only WHEN
 * is decided here; whether to keep, rewrite or drop them is the pass's.
 *
 *   - nudges on, and at least one still ahead that will buzz;
 *   - a pass has run before (its start is what "new" is measured from), at
 *     least {@link REPLAN_MIN_GAP_MIN} minutes ago;
 *   - fewer than {@link REPLANS_PER_DAY} replans today;
 *   - not Lean. Lean is how ARC ran before the usage policy, which had no
 *     replan, and the soft daily budget drops the rest of the day to Lean —
 *     so the budget and the spend ledger stop replans with everything else;
 *   - a workout, meal, status or ticked row created since that pass started.
 *
 * Foreground only, like every pass: iOS gives ARC no background time.
 */
export function dueReplan(
  db: Database,
  now: Date,
  state: PassState = getPassState(db)
): PassTrigger | null {
  if (!getNudgeSettings(db).enabled) return null;
  if (state.lastRunAt === null) return null;
  const since = Date.parse(state.lastRunAt);
  if (!Number.isFinite(since) || now.getTime() - since < REPLAN_MIN_GAP_MIN * 60_000) return null;
  const today = todayISODate(now);
  if (state.replanDay === today && state.replans >= REPLANS_PER_DAY) return null;
  if (activeUsageResolution().effective === 'lean') return null;
  if (upcomingNudges(db, now).length === 0) return null;
  const found = newDataSince(db, state.lastRunAt);
  return found.length > 0 ? { kind: 'replan', detail: found.join('; ') } : null;
}

/**
 * Stamp a pass that reached the model (any kind): its START, so data logged
 * while it ran is still new to the next one. A replan also counts against the
 * day's allowance.
 */
export function stampPassRun(db: Database, startedAt: Date, replan = false): void {
  const state = getPassState(db);
  const today = todayISODate(startedAt);
  const replans = replan ? (state.replanDay === today ? state.replans : 0) + 1 : state.replans;
  setPassState(db, {
    ...state,
    lastRunAt: startedAt.toISOString(),
    ...(replan ? { replanDay: today, replans } : {}),
  });
}

/**
 * Record that a pass just ran. Always stores the CURRENT signal set, so a
 * signal that fired one pass never re-triggers the next — including when the
 * pass chose to say nothing (a signal the Coach judged unremarkable must not
 * ask again an hour later).
 */
export function markPassRan(
  db: Database,
  now: Date = new Date(),
  what: { evening?: boolean; spoke?: boolean; findingsShown?: readonly string[] } = {}
): void {
  // lastDate only ever advances, never regresses. duePass leaves a stored date
  // "ahead" of today alone so a rolled-back clock cannot re-fire the daily pass;
  // writing today unconditionally here would defeat that — a signal pass that
  // ran after westbound date-line travel would overwrite the future date with an
  // earlier one, and the daily pass would fire a second time once the clock
  // caught back up. `forwardCursor` is that guard, and it is now the app's only
  // copy of it (src/lib/db/date.ts). seenSignals is always the current set: a
  // signal weighed and set aside must not re-trigger regardless of which date
  // wins.
  //
  // The evening pass stamps lastEvening with the same forward-only cursor, and
  // a pass that spoke stamps lastSpoke (the morning check-in reads it).
  const today = todayISODate(now);
  const state = getPassState(db);
  setPassState(db, {
    ...state,
    lastDate: forwardCursor(state.lastDate, today),
    seenSignals: currentSignals(db, now),
    // Only what a pass was actually shown: a finding past the block's cap was
    // never read, so it must stay new for the next one.
    seenFindings: computeFindings(db, now)
      .map((finding) => finding.id)
      .filter((id) => state.seenFindings.includes(id) || (what.findingsShown ?? []).includes(id)),
    lastEvening: what.evening ? forwardCursor(state.lastEvening, today) : state.lastEvening,
    lastSpoke: what.spoke ? forwardCursor(state.lastSpoke, today) : state.lastSpoke,
  });
}

/** The key a check-in is answered under — see {@link PassState.checkins}. */
export function checkinKey(kind: 'morning' | { reminderId: string }, today: string): string {
  return kind === 'morning' ? `morning@${today}` : `reminder:${kind.reminderId}@${today}`;
}

/** Has this check-in already been answered today? */
export function checkinAnswered(db: Database, key: string): boolean {
  return getPassState(db).checkins.includes(key);
}

/** Record a check-in as answered, dropping any key from an earlier day. */
export function recordCheckin(db: Database, key: string, now: Date = new Date()): void {
  const today = todayISODate(now);
  const state = getPassState(db);
  const kept = state.checkins.filter((k) => k.endsWith(`@${today}`) && k !== key);
  setPassState(db, { ...state, checkins: [...kept, key] });
}
