/**
 * Headless test of automatic timezone handling (backlog **D4**) — the pure
 * classifier (src/lib/timezone/classify.ts), the observer and the day predicate
 * (src/lib/db/repositories/day-meta.ts, migration 0053), and the four consumers
 * that have to agree about a day that was not 24 hours long. Real SQLite via
 * node:sqlite; op-sqlite is never loaded. Run: npm run db:test.
 *
 * §1  the sign — stored offsets are the NEGATION of getTimezoneOffset()
 * §2  the copy — UTC±h labels and the day's length, both hand-rolled (no Intl)
 * §3  classification — eastbound, westbound, the seam that crosses the boundary,
 *     and every way DST must NOT be read as travel
 * §4  the observer — first sample, idempotence, one row per real change, and
 *     ZERO rows for either DST direction
 * §5  the predicate — true for the marked day and for no other
 * §6  the day is EXCUSED, and no mode was set to do it
 * §7  baselines exclude the marked day; the day's own reading still renders
 * §8  the nutrition verdict goes quiet
 * §9  Home's line appears on that day and on no other
 * §10 the Coach's state block carries the fact, and what it costs
 * §11 the B3 interplay — the boundary moves the marked day, and the write
 *     cursor still never rewinds
 * §12 the 0053 schema itself
 *
 * **§1, §4 and §11 pin the timezone.** The classification RULES are all pure
 * over injected offsets and would pass in any zone — that is the whole shape of
 * classify.ts, and the reason `src/lib/db/date.ts` refuses SQLite's `'localtime'`
 * is the same one. But the observer reads the device's real offset, so the only
 * way to exercise the path the app actually runs is to pin a zone that has DST.
 * TZ is set to America/Los_Angeles before any Date is constructed, and §1
 * REFUSES to run rather than pass vacuously if the runtime ignored it — a DST
 * test that silently skipped would be worse than no DST test.
 *
 * The trick that makes §4 deterministic without a fake clock: the observer's
 * "to" offset is always the host's, so a simulated journey is expressed by
 * choosing the CURSOR it starts from. UTC−12 → LA winter is eastbound, UTC+1 →
 * LA winter is westbound, and LA summer → LA winter is the autumn DST change.
 */
process.env.TZ = 'America/Los_Angeles';

import { readFileSync } from 'node:fs';

import { DatabaseSync } from 'node:sqlite';

import { computeInsights } from '../src/lib/ai/insights.ts';
import { currentSignals, duePass, markPassRan } from '../src/lib/ai/pass-schedule.ts';
import { buildTurnContext } from '../src/lib/ai/turn-context.ts';
import {
  forwardCursor,
  logicalDate,
  logicalDateAtOffset,
  setDayStartsAt,
  shiftISODate,
} from '../src/lib/db/date.ts';
import {
  FIRST_SYNC_DAYS,
  rebucketWindowDays,
  sampleQuerySpan,
  SYNC_WINDOW_DAYS,
  syncDayWindows,
} from '../src/lib/health/sync.ts';
import {
  localDayOf,
  quantityDailyRows,
  SAMPLE_METRICS,
  sleepDailyRows,
  SLEEP_VALUE,
} from '../src/lib/health/mapping.ts';
import { migrate } from '../src/lib/db/migrate.ts';
import { MIGRATIONS } from '../src/lib/db/migrations.generated.ts';
import {
  allTrips,
  awayDaysIn,
  currentTrip,
  isTimezoneChangedDay,
  observeTimezone,
  recentTimezoneChange,
  timezoneChangedDaysIn,
  timezoneHomeLine,
  offsetHistory,
  timezoneNotesIn,
  tripsIn,
  isPacingWithheldDay,
  arrivedAtHome,
} from '../src/lib/db/repositories/day-meta.ts';
import { getActiveMode } from '../src/lib/db/repositories/day-modes.ts';
import { startStatus } from '../src/lib/db/repositories/statuses.ts';

/**
 * Declare a bounded Traveling window — what closes an open trip.
 *
 * A `traveling` STATUS as of 0061, where this used to be a Travel mode. Both
 * still close a trip (`allTrips` reads the two), because a mode row on the
 * device describes a journey the owner actually took and a trip read a month
 * later has to close the way it closed at the time — but only the status is
 * writable now.
 */
const declareTraveling = (db, { startDate, endDate }) =>
  startStatus(db, { label: 'traveling', startDate, endDate, source: 'user' });
import {
  getOrCreateDailyLog,
  insertMissionItem,
  missionBySource,
  missionDailySeries,
  missionOwed,
} from '../src/lib/db/repositories/mission.ts';
import { logMeal, setNutritionTargets } from '../src/lib/db/repositories/nutrition.ts';
import { createReminder, listActiveReminders } from '../src/lib/db/repositories/reminders.ts';
import {
  getTimezoneCursor,
  getTimezoneHomes,
  setTimezoneCursor,
  setTimezoneHomes,
} from '../src/lib/db/repositories/user.ts';
import {
  arrivesAtHome,
  homeForZone,
  matchZones,
  normalizeHomes,
} from '../src/lib/timezone/homes.ts';
import { isActionableShift, NOTED_ONLY_SHIFT_MIN } from '../src/lib/timezone/classify.ts';
import { upsertWearableRows } from '../src/lib/db/repositories/wearables.ts';
import { syncReminderNotifications } from '../src/lib/notifications/reminders.ts';
import { baselineExclusionsIn, hasExclusionSource } from '../src/lib/home/baseline-exclusions.ts';
import {
  baselineDaysRemaining,
  deriveReadiness,
  nutritionVerdict,
} from '../src/lib/home/readiness.ts';
import {
  classifyOffsetChange,
  dayLengthHours,
  formatDayLength,
  formatOffsetChange,
  formatUtcOffset,
  offsetEastMinutes,
  zoneProbe,
} from '../src/lib/timezone/classify.ts';
import { awayDayNumber, deriveTrips, TRIP_SETTLE_DAYS, tripOn } from '../src/lib/timezone/trips.ts';
import { onForeground } from '../src/lib/timezone/foreground.ts';
import { offsetAt } from '../src/lib/timezone/offset-history.ts';
import {
  applyNudgeReply,
  getNudge,
  saveNudgeSettings,
  upcomingNudges,
} from '../src/lib/db/repositories/coach-nudges.ts';
import { parseNudgeReply } from '../src/lib/notifications/nudge-plan.ts';

let pass = 0;
let fail = 0;
const ok = (n) => {
  pass++;
  console.log(`  ok   ${n}`);
};
const bad = (n, e) => {
  fail++;
  console.log(`  FAIL ${n}${e ? ' — ' + e : ''}`);
};
const eq = (name, actual, expected) =>
  actual === expected
    ? ok(name)
    : bad(name, `got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);

function makeDb(raw) {
  const database = {
    run: (sql, params = []) => {
      raw.prepare(sql).run(...params);
    },
    all: (sql, params = []) => raw.prepare(sql).all(...params),
    get: (sql, params = []) => raw.prepare(sql).get(...params),
    transaction: (fn) => {
      raw.exec('BEGIN');
      try {
        fn();
        raw.exec('COMMIT');
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
  };
  const executor = {
    exec: (sql) => raw.exec(sql),
    getUserVersion: () => raw.prepare('PRAGMA user_version').get().user_version,
    setUserVersion: (n) => raw.exec(`PRAGMA user_version = ${n}`),
    transaction: database.transaction,
  };
  return { database, executor, raw };
}

function freshDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const { database, executor } = makeDb(raw);
  migrate(executor, MIGRATIONS);
  return { db: database, raw };
}

/** Offsets in minutes EAST of UTC, named the way a human says the zone. */
const UTC_MINUS_12 = -720;
const UTC_MINUS_8 = -480; // Los Angeles, standard
const UTC_MINUS_7 = -420; // Los Angeles, daylight
const UTC_PLUS_1 = 60; // London, daylight
const SYDNEY_JAN = 660; // +11, and it is the DST one — the hemisphere is reversed
const SYDNEY_JUL = 600; // +10, standard

/** A LA-winter instant (host offset −480) and a LA-summer one (−420). */
const WINTER_NOON = new Date(2026, 0, 15, 12, 0, 0);
const SUMMER_NOON = new Date(2026, 6, 15, 12, 0, 0);
/** The probe as the classifier's callers pass it: the DEVICE's own pair. */
const LA_PROBE = { januaryOffsetMin: UTC_MINUS_8, julyOffsetMin: UTC_MINUS_7 };

// ---------------------------------------------------------------------------
console.log('1. the sign — what is stored is the NEGATION of getTimezoneOffset()');
{
  // The zone pin, proved before anything leans on it. A runtime that ignored TZ
  // would make every DST assertion below pass for the wrong reason.
  const probe = zoneProbe(2026);
  if (probe.januaryOffsetMin !== UTC_MINUS_8 || probe.julyOffsetMin !== UTC_MINUS_7) {
    bad(
      'TZ=America/Los_Angeles was not honoured — refusing to run the DST assertions vacuously',
      JSON.stringify(probe)
    );
    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(1);
  }
  ok('TZ is pinned to America/Los_Angeles, so the probe is a real zone pair');

  // THE TRAP, asserted from both ends. getTimezoneOffset() counts minutes WEST,
  // so UTC−8 is +480 there and −480 here. Same species as the SpO2 percent
  // round-trip in db/health-mapping.test.mjs: one line so nobody "tidies up" the
  // sign later and silently inverts every stored row.
  eq('LA winter reads +480 west …', WINTER_NOON.getTimezoneOffset(), 480);
  eq('… and is stored as −480 east', offsetEastMinutes(WINTER_NOON), UTC_MINUS_8);
  eq('LA summer reads +420 west …', SUMMER_NOON.getTimezoneOffset(), 420);
  eq('… and is stored as −420 east', offsetEastMinutes(SUMMER_NOON), UTC_MINUS_7);
  // …and as a property, which holds in whatever zone a future machine runs in.
  [WINTER_NOON, SUMMER_NOON, new Date(2026, 3, 1, 9, 30)].every(
    (d) => offsetEastMinutes(d) === -d.getTimezoneOffset()
  )
    ? ok('the negation is exact for every instant, not only the two named ones')
    : bad('negation property');
}

// ---------------------------------------------------------------------------
console.log('\n2. the copy — UTC labels and day length, hand-rolled (Hermes has no Intl)');
{
  eq('UTC−8', formatUtcOffset(UTC_MINUS_8), 'UTC−8');
  eq('UTC+1', formatUtcOffset(UTC_PLUS_1), 'UTC+1');
  eq('UTC itself has no sign', formatUtcOffset(0), 'UTC');
  eq('a half-hour zone keeps its minutes', formatUtcOffset(330), 'UTC+5:30');
  eq('… in both directions', formatUtcOffset(-210), 'UTC−3:30');
  // The minus is the typographic U+2212 the app's other signed numbers use
  // (readiness.ts fmtDelta), never an ASCII hyphen.
  formatUtcOffset(UTC_MINUS_8).includes('−')
    ? ok('the minus is U+2212, matching every other signed number in the app')
    : bad('ASCII hyphen in a UTC label');
  eq(
    'the change reads as one phrase',
    formatOffsetChange(UTC_MINUS_8, UTC_PLUS_1),
    'UTC−8 → UTC+1'
  );

  // EAST shortens the day, WEST lengthens it — and the offsets are east-positive,
  // so the sign in the formula is the one that looks wrong at a glance.
  eq('LA → London (9h east) is a 15-hour day', dayLengthHours(UTC_MINUS_8, UTC_PLUS_1), 15);
  eq('the return leg is a 33-hour day', dayLengthHours(UTC_PLUS_1, UTC_MINUS_8), 33);
  eq('London → New York is a 29-hour day', dayLengthHours(UTC_PLUS_1, -240), 29);
  eq('LA → Chicago is a 22-hour day', dayLengthHours(UTC_MINUS_7, -300), 22);
  eq('whole hours print as whole hours', formatDayLength(15), '15 hours');
  eq('a half-hour zone does not print 28.499999', formatDayLength(28.5), '28.5 hours');
}

// ---------------------------------------------------------------------------
console.log('\n3. classification — travel vs DST, and which days a change marks');
{
  // 1. EASTBOUND, MID-DAY. 14:00 in LA is 23:00 in London: same date either way,
  //    so exactly ONE day is marked — and it is the 15-hour one.
  const midday = classifyOffsetChange({
    fromOffsetMin: UTC_MINUS_8,
    toOffsetMin: UTC_PLUS_1,
    at: new Date(Date.UTC(2026, 8, 3, 22, 0)), // 14:00 LA / 23:00 London
    januaryOffsetMin: 0, // the device is in London now
    julyOffsetMin: UTC_PLUS_1,
  });
  eq('eastbound mid-day is travel', midday.kind, 'travel');
  eq('… and marks exactly one day', midday.markedDays.length, 1);
  eq('… the day it happened on', midday.markedDays[0], '2026-09-03');
  eq('… which was 15 hours long', dayLengthHours(UTC_MINUS_8, UTC_PLUS_1), 15);

  // 2. EASTBOUND ACROSS THE BOUNDARY. 23:00 in LA is already 08:00 the NEXT day
  //    in London: the tail of the old day never happened. BOTH are marked.
  const eastSeam = classifyOffsetChange({
    fromOffsetMin: UTC_MINUS_8,
    toOffsetMin: UTC_PLUS_1,
    at: new Date(Date.UTC(2026, 8, 4, 7, 0)), // 23:00 Sep 3 LA / 08:00 Sep 4 London
    januaryOffsetMin: 0,
    julyOffsetMin: UTC_PLUS_1,
  });
  eq('an eastbound seam marks two days', eastSeam.markedDays.length, 2);
  eq('… the day it left', eastSeam.fromLocalDate, '2026-09-03');
  eq('… and the day it arrived in', eastSeam.toLocalDate, '2026-09-04');
  shiftISODate(eastSeam.fromLocalDate, 1) === eastSeam.toLocalDate
    ? ok('… which is the next calendar day, so the old day ended early')
    : bad('eastbound seam adjacency');

  // 3. WESTBOUND ACROSS THE BOUNDARY — the clock steps BACK into yesterday, and
  //    the date is lived twice. This is the case the annotation exists for: the
  //    second pass through a date would otherwise read as data corruption.
  const westSeam = classifyOffsetChange({
    fromOffsetMin: UTC_PLUS_1,
    toOffsetMin: UTC_MINUS_8,
    at: new Date(Date.UTC(2026, 8, 4, 2, 0)), // 03:00 Sep 4 London / 18:00 Sep 3 LA
    ...LA_PROBE,
  });
  eq('a westbound seam marks two days', westSeam.markedDays.length, 2);
  eq('… the day it left', westSeam.fromLocalDate, '2026-09-04');
  eq('… and the EARLIER day it arrived in', westSeam.toLocalDate, '2026-09-03');
  // …and the monotonic clamp still holds over it: reading a past day is free,
  // but the implicit WRITE target only ever advances (date.ts forwardCursor).
  eq(
    'the write cursor does not rewind into the day already finished',
    forwardCursor(westSeam.fromLocalDate, westSeam.toLocalDate),
    '2026-09-04'
  );

  // 4. DST, BOTH DIRECTIONS. Spring forward and its autumn mirror: both offsets
  //    are members of the device's own {January, July} pair, so neither is
  //    travel and neither marks a day.
  const spring = classifyOffsetChange({
    fromOffsetMin: UTC_MINUS_8,
    toOffsetMin: UTC_MINUS_7,
    at: new Date(Date.UTC(2026, 2, 8, 10, 0)),
    ...LA_PROBE,
  });
  eq('spring forward is DST, not travel', spring.kind, 'dst');
  eq('… and marks nothing', spring.markedDays.length, 0);
  const autumn = classifyOffsetChange({
    fromOffsetMin: UTC_MINUS_7,
    toOffsetMin: UTC_MINUS_8,
    at: new Date(Date.UTC(2026, 10, 1, 9, 0)),
    ...LA_PROBE,
  });
  eq('fall back is DST too — direction never matters', autumn.kind, 'dst');
  eq('… and marks nothing either', autumn.markedDays.length, 0);

  // 5. SOUTHERN HEMISPHERE. January is the DST one in Sydney, so a rule that
  //    assumed "January is standard" would call this travel.
  const sydney = classifyOffsetChange({
    fromOffsetMin: SYDNEY_JAN,
    toOffsetMin: SYDNEY_JUL,
    at: new Date(Date.UTC(2026, 3, 4, 16, 0)),
    januaryOffsetMin: SYDNEY_JAN,
    julyOffsetMin: SYDNEY_JUL,
  });
  eq('Sydney’s own shift is DST — the pair is unordered', sydney.kind, 'dst');

  // 6. A ONE-HOUR HOP INTO A ZONE WITH NO DST. The pair degenerates to a single
  //    value, so ANY change is travel. This is the case the naïve "±60 minutes
  //    means DST" rule gets wrong, which is why that rule is not what is built.
  const hop = classifyOffsetChange({
    fromOffsetMin: 480, // Singapore, UTC+8, no DST
    toOffsetMin: 540, // Tokyo, UTC+9, no DST
    at: new Date(Date.UTC(2026, 8, 3, 6, 0)),
    januaryOffsetMin: 540,
    julyOffsetMin: 540,
  });
  eq('a one-hour hop between no-DST zones is travel', hop.kind, 'travel');
  eq('… and marks its day', hop.markedDays.length, 1);

  // 7. The near-miss that is deliberately allowed to be wrong, asserted so the
  //    limit is a known one: a flight between two zones that happen to be
  //    exactly the device's own standard/DST pair reads as DST.
  const unlucky = classifyOffsetChange({
    fromOffsetMin: UTC_MINUS_8,
    toOffsetMin: UTC_MINUS_7,
    at: new Date(Date.UTC(2026, 8, 3, 20, 0)),
    ...LA_PROBE,
  });
  eq('LA → Denver reads as DST — the documented, harmless near-miss', unlucky.kind, 'dst');
}

// ---------------------------------------------------------------------------
console.log('\n4. the observer — one row per real change, and none for DST');
{
  const rows = (db) => db.all('SELECT * FROM timezone_changes ORDER BY changed_at, rowid');

  // FIRST OBSERVATION. The cursor lands, and no row: a change needs a before.
  {
    const { db } = freshDb();
    eq('a fresh install has no cursor', getTimezoneCursor(db), null);
    eq('the first observation reports no change', observeTimezone(db, WINTER_NOON), null);
    eq('… but it does record what it saw', getTimezoneCursor(db), UTC_MINUS_8);
    eq('… and writes no row', rows(db).length, 0);

    // IDEMPOTENCE. The same offset observed again is a no-op, which matters:
    // this runs on every single foreground.
    eq('the second observation is a no-op', observeTimezone(db, WINTER_NOON), null);
    eq('… still no rows', rows(db).length, 0);
  }

  // EASTBOUND. Cursor at UTC−12, device now in LA winter: +4h east, and −720 is
  // not in the device's {−480, −420} pair, so it is travel.
  {
    const { db } = freshDb();
    setTimezoneCursor(db, UTC_MINUS_12);
    const row = observeTimezone(db, WINTER_NOON);
    row !== null ? ok('an eastbound day writes a row') : bad('no eastbound row');
    eq('… exactly one', rows(db).length, 1);
    eq('… from the old offset', row.from_offset_min, UTC_MINUS_12);
    eq('… to the new one', row.to_offset_min, UTC_MINUS_8);
    eq('… on the day it happened', row.from_local_date, '2026-01-15');
    eq('… and the cursor has moved', getTimezoneCursor(db), UTC_MINUS_8);
    eq('… the day was 20 hours long', dayLengthHours(row.from_offset_min, row.to_offset_min), 20);
    // The instant is stored as a real ISO-8601 UTC timestamp, not a local one.
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.changed_at)
      ? ok('… and changed_at is an ISO-8601 UTC instant')
      : bad('changed_at shape', row.changed_at);
    // Observing again from the new cursor changes nothing.
    eq('a second foreground the same day adds nothing', observeTimezone(db, WINTER_NOON), null);
    eq('… still one row', rows(db).length, 1);
  }

  // WESTBOUND. Cursor at UTC+1, device now in LA winter: −9h west.
  {
    const { db } = freshDb();
    setTimezoneCursor(db, UTC_PLUS_1);
    const row = observeTimezone(db, WINTER_NOON);
    row !== null ? ok('a westbound day writes a row') : bad('no westbound row');
    eq('… exactly one', rows(db).length, 1);
    eq(
      '… and the day was 33 hours long',
      dayLengthHours(row.from_offset_min, row.to_offset_min),
      33
    );
  }

  // DST, BOTH DIRECTIONS, THROUGH THE REAL OBSERVER. This is the assertion the
  // whole January/July probe exists for: a DST Sunday must not excuse a day's
  // mission items, and must not drop itself out of the HRV baseline.
  {
    const { db } = freshDb();
    setTimezoneCursor(db, UTC_MINUS_7); // last seen in summer
    eq('fall back writes no row', observeTimezone(db, WINTER_NOON), null);
    eq('… none at all', rows(db).length, 0);
    // The cursor MUST still move, or the same change is re-classified on every
    // foreground for the rest of the season.
    eq('… but the cursor tracks it', getTimezoneCursor(db), UTC_MINUS_8);

    eq('spring forward writes no row either', observeTimezone(db, SUMMER_NOON), null);
    eq('… still none', rows(db).length, 0);
    eq('… and the cursor tracked that too', getTimezoneCursor(db), UTC_MINUS_7);
  }
}

// ---------------------------------------------------------------------------
console.log('\n5. the predicate — true for the marked day, and for no other');
{
  const { db } = freshDb();
  setTimezoneCursor(db, UTC_PLUS_1);
  const row = observeTimezone(db, WINTER_NOON);
  const DAY = row.from_local_date; // 2026-01-15

  eq('the marked day', isTimezoneChangedDay(db, DAY), true);
  eq('the day before is untouched', isTimezoneChangedDay(db, shiftISODate(DAY, -1)), false);
  eq('the day after is untouched', isTimezoneChangedDay(db, shiftISODate(DAY, 1)), false);

  const window = timezoneChangedDaysIn(db, shiftISODate(DAY, -7), shiftISODate(DAY, 7));
  eq('the window form finds exactly one day', window.size, 1);
  eq('… the same one', [...window][0], DAY);
  eq('an empty window is empty', timezoneChangedDaysIn(db, '2025-01-01', '2025-01-31').size, 0);
  eq(
    'an inverted window is empty, not an error',
    timezoneChangedDaysIn(db, DAY, '2020-01-01').size,
    0
  );
  // A change on the far side of a window edge marks only the day inside it.
  eq(
    'a change just outside the window does not leak in',
    timezoneChangedDaysIn(db, shiftISODate(DAY, 1), shiftISODate(DAY, 7)).size,
    0
  );

  const notes = timezoneNotesIn(db, shiftISODate(DAY, -7), shiftISODate(DAY, 7));
  eq('the record states the change', notes.get(DAY), 'Timezone changed (UTC+1 → UTC−8)');
  eq('… and says nothing on any other day', notes.size, 1);
}

// ---------------------------------------------------------------------------
console.log('\n6. the day is EXCUSED — and no mode was set to do it');
{
  const { db } = freshDb();
  // Two days, identical plans, both SETTLED. One of them had a zone change.
  const TODAY = '2026-01-20';
  const TRAVEL_DAY = '2026-01-15';
  const PLAIN_DAY = '2026-01-16';
  for (const date of [TRAVEL_DAY, PLAIN_DAY]) {
    const log = getOrCreateDailyLog(db, date);
    for (const [title, status] of [
      ['Creatine', 'completed'],
      ['Zone 2', 'skipped'],
      ['Magnesium', 'pending'],
    ]) {
      insertMissionItem(db, log.id, 'habit', { id: '', title, status, category: 'Routine' });
    }
  }
  setTimezoneCursor(db, UTC_PLUS_1);
  observeTimezone(db, WINTER_NOON); // marks TRAVEL_DAY

  const series = missionDailySeries(db, 14, TODAY);
  const travel = series.find((p) => p.date === TRAVEL_DAY);
  const plain = series.find((p) => p.date === PLAIN_DAY);

  // THE OWNER'S CALL, mechanically: the skips are forgiven and the MODE IS NOT
  // TOUCHED. ARC cannot tell a flight from a Settings change, and Travel mode
  // would reshape the plan and the Coach's tone — which is the user's decision.
  eq('the timezone day excuses the skip AND the untouched item', travel.excused, 2);
  eq('… so nothing on it is counted as a miss', travel.skipped, 0);
  eq('… the plan itself is untouched — only the denominator moved', travel.planned, 3);
  eq('… leaving one item owed', missionOwed(travel), 1);
  eq('NO mode was set', getActiveMode(db, TRAVEL_DAY), 'normal');
  eq('… and the day still reports itself as Normal', travel.mode, 'normal');

  // The control, one day later, with everything else identical.
  eq('the ordinary day forgives nothing', plain.excused, 0);
  eq('… and its skip is still a miss', plain.skipped, 1);
  eq('… with all three owed', missionOwed(plain), 3);

  // And the same rule reaches "Where it's failing", which is the half of
  // mission-history that names something to go and change.
  const record = missionBySource(db, TRAVEL_DAY, PLAIN_DAY).find((s) => s.name === 'Routine');
  eq('by-source excuses the same two rows', record.excused, 2);
  eq('… and counts the other day’s skip as a skip', record.skipped, 1);
  record.planned - record.completed - record.skipped - record.excused - record.partial === 1
    ? ok('… and the ledger still reconciles (one untouched row left on the plain day)')
    : bad('ledger identity', JSON.stringify(record));

  // A STATUS that ALSO excuses must not double-count: the status is what the
  // user declared, the zone change is what ARC saw, and the shared definition
  // is a SET of days rather than a sum of reasons.
  startStatus(db, { label: 'sick', startDate: TRAVEL_DAY, endDate: TRAVEL_DAY, source: 'user' });
  const both = missionDailySeries(db, 14, TODAY).find((p) => p.date === TRAVEL_DAY);
  eq('a status on the same day excuses the same two items, not four', both.excused, 2);
  eq('… and the day still reports NO mode', both.mode, 'normal');
}

// ---------------------------------------------------------------------------
console.log('\n7. baselines EXCLUDE the marked day — and do not delete it');
{
  const TODAY = '2026-01-20';
  const MARKED = '2026-01-15';
  // Thirty days of a flat 50 ms HRV ending yesterday, with ONE day spiked to
  // 200 — the kind of perturbation a travel day's activity actually produces.
  const plant = (db) => {
    const rows = [];
    for (let i = 1; i <= 30; i++) {
      const date = shiftISODate(TODAY, -i);
      rows.push({
        date,
        metricType: 'hrv',
        value: date === MARKED ? 200 : 50,
        unit: 'ms',
        sourceDevice: 'apple_watch',
        sourceRawId: `hk:hrv:${date}`,
        startTime: null,
        endTime: null,
        metadata: {},
      });
    }
    rows.push({
      date: TODAY,
      metricType: 'hrv',
      value: 50,
      unit: 'ms',
      sourceDevice: 'apple_watch',
      sourceRawId: `hk:hrv:${TODAY}`,
      startTime: null,
      endTime: null,
      metadata: {},
    });
    upsertWearableRows(db, rows);
  };

  // Without the mark, the spike drags the baseline up and today reads BELOW it.
  const { db: unmarked } = freshDb();
  plant(unmarked);
  const before = deriveReadiness(unmarked, TODAY, { now: new Date(2026, 0, 20, 9, 0) });
  const hrvBefore = before.metrics.find((m) => m.id === 'hrv');
  hrvBefore.detail.includes('below')
    ? ok('with the odd day in the baseline, a normal HRV reads as below baseline')
    : bad('unmarked baseline', hrvBefore.detail);

  // With it, the baseline is the other 29 days' mean — exactly 50 — so today is
  // AT baseline, and the verdict stops being a fact about a flight.
  const { db: marked } = freshDb();
  plant(marked);
  setTimezoneCursor(marked, UTC_PLUS_1);
  observeTimezone(marked, WINTER_NOON); // marks 2026-01-15
  eq('the day is marked', isTimezoneChangedDay(marked, MARKED), true);
  const after = deriveReadiness(marked, TODAY, { now: new Date(2026, 0, 20, 9, 0) });
  const hrvAfter = after.metrics.find((m) => m.id === 'hrv');
  eq('the excluded baseline is the other 29 days exactly', hrvAfter.detail, 'at baseline');

  // EXCLUDED, NOT DELETED. The day's own reading still renders, and every
  // fixed-length trend window still yields its full count.
  const strip = deriveReadiness(marked, MARKED, { now: new Date(2026, 0, 15, 9, 0) });
  eq(
    'the marked day still shows its own reading',
    strip.metrics.find((m) => m.id === 'hrv').value,
    '200 ms'
  );
}

// ---------------------------------------------------------------------------
console.log('\n8. the nutrition verdict goes QUIET on a marked day');
{
  // First as a pure value, through C7's inputs object (landed the same day):
  // a closed day (`expected >= 1`) while maintaining, where a 1.4× day is poor
  // in every direction's band.
  const totals = { kcal: 3220, protein_g: 180, mealCount: 4 };
  const targets = { kcal: 2300, protein_g: 180 };
  const closed = { totals, targets, direction: 'maintain', expected: 1, clock: '21:00' };
  const graded = nutritionVerdict({ ...closed, timezoneChanged: false });
  eq('a 1.4× day normally grades poor', graded.level, 'poor');
  const quiet = nutritionVerdict({ ...closed, timezoneChanged: true });
  eq('… but not on a day that was not 24 hours long', quiet.level, 'unknown');
  quiet.note.includes('timezone changed today — not graded')
    ? ok('… and it says why, without inventing a scaled target')
    : bad('quiet note', quiet.note);
  quiet.note.includes('3,220 / 2,300 kcal')
    ? ok('… while still showing the numbers it declined to judge')
    : bad('progress note dropped', quiet.note);
  // The default is false, so every existing caller is byte-for-byte unchanged.
  eq('the flag defaults to off', nutritionVerdict(closed).level, 'poor');

  // Then end to end, through deriveReadiness, which is what Home renders.
  const { db } = freshDb();
  const DAY = '2026-01-15';
  setNutritionTargets(db, { effective_date: '2026-01-01', kcal: 2300, protein_g: 180 });
  logMeal(db, { date: DAY, time: '20:00', name: 'Dinner', kcal: 3220, protein_g: 180 });
  const before = deriveReadiness(db, DAY, { now: new Date(2026, 0, 15, 21, 0) });
  eq(
    'Home grades it before the change is known',
    before.pillars.find((p) => p.label === 'Nutrition').level,
    'poor'
  );

  setTimezoneCursor(db, UTC_PLUS_1);
  observeTimezone(db, WINTER_NOON);
  const after = deriveReadiness(db, DAY, { now: new Date(2026, 0, 15, 21, 0) });
  const pillar = after.pillars.find((p) => p.label === 'Nutrition');
  eq('… and goes quiet once it is', pillar.level, 'unknown');
  pillar.note.includes('not graded')
    ? ok('… with the reason on the pillar itself')
    : bad('pillar note', pillar.note);
}

// ---------------------------------------------------------------------------
console.log('\n9. Home’s line — on that day, and on no other');
{
  const { db } = freshDb();
  setTimezoneCursor(db, UTC_PLUS_1);
  const row = observeTimezone(db, WINTER_NOON);
  const DAY = row.from_local_date;

  eq(
    'the day it happened',
    timezoneHomeLine(db, DAY),
    'Timezone changed (UTC+1 → UTC−8). Today is 33 hours long.'
  );
  eq('the day before: nothing', timezoneHomeLine(db, shiftISODate(DAY, -1)), null);
  eq('the day after: nothing', timezoneHomeLine(db, shiftISODate(DAY, 1)), null);
  eq('a week later: nothing', timezoneHomeLine(db, shiftISODate(DAY, 7)), null);
  eq('a database with no change at all: nothing', timezoneHomeLine(freshDb().db, DAY), null);

  // When the change crossed the day boundary the hours are split between two
  // days and no single number is true of either, so the line stops at the fact.
  const { db: seam } = freshDb();
  seam.run(
    `INSERT INTO timezone_changes
       (id, changed_at, from_offset_min, to_offset_min, from_local_date, to_local_date)
     VALUES ('seam', '2026-09-04T07:00:00.000Z', -480, 60, '2026-09-03', '2026-09-04')`
  );
  eq(
    'a seam day states the fact and claims no length',
    timezoneHomeLine(seam, '2026-09-04'),
    'Timezone changed (UTC−8 → UTC+1).'
  );
  eq(
    '… on both of its days',
    timezoneHomeLine(seam, '2026-09-03'),
    'Timezone changed (UTC−8 → UTC+1).'
  );
}

// ---------------------------------------------------------------------------
console.log('\n10. the Coach’s state block — the fact, its horizon, and its cost');
{
  const { db } = freshDb();
  const NOW = new Date(2026, 0, 15, 9, 0); // LA, the day of the change
  const baseline = buildTurnContext(db, NOW);
  !/Timezone:/.test(baseline)
    ? ok('a database with no change says nothing — most days cost nothing')
    : bad('timezone line present with no change');

  setTimezoneCursor(db, UTC_PLUS_1);
  observeTimezone(db, WINTER_NOON);
  const sameDay = buildTurnContext(db, NOW);
  const line = sameDay.split('\n').find((l) => l.startsWith('Timezone:'));
  line ? ok(`the day of the change: "${line}"`) : bad('no timezone line on the day');
  line.includes('UTC−8') && line.includes('UTC+1')
    ? ok('… it names both offsets, never a zone id (Hermes has no Intl)')
    : bad('offsets missing', line);
  line.includes('9h west')
    ? ok('… and the size and direction of the shift')
    : bad('shift missing', line);
  line.includes('excluded from baselines')
    ? ok('… plus the ONE clause ARC must add, or a flat HRV trend gets explained wrongly')
    : bad('baseline clause missing', line);
  !/melatonin|jet lag protocol|adjust your training/i.test(line)
    ? ok('… and no rule table: the model is handed the fact and decides for itself')
    : bad('the block is prescribing', line);

  // THE COST. The block is the UNCACHED half of every request, so the delta is
  // measured, not assumed. ~2.8 chars/token for dense text is the same rough
  // tokeniser db/coach-eval.test.mjs §6 budgets with.
  const delta = Math.round((sameDay.length - baseline.length) / 2.8);
  delta < 40
    ? ok(`the whole fact costs ~${delta} uncached tokens, on the days it appears`)
    : bad('timezone line over budget', `${delta} tok`);

  // THE HORIZON. Jet lag's practical span is about a day per hour of shift; past
  // that the line is noise on every turn forever, so it stops.
  //
  // The horizon is a claim about the SEAM line, and since 0060 the seam line only
  // has the field once the trip has CLOSED — an open trip prints the away line
  // instead, on every day of it, which §21 is about. So the journey is closed
  // here first: the observed row above left UTC+1 for UTC−8, and this is the leg
  // that comes back. Inserted rather than observed, because the observer's "to"
  // offset is always the host's (see this file's header).
  db.run(
    `INSERT INTO timezone_changes
       (id, changed_at, from_offset_min, to_offset_min, from_local_date, to_local_date,
        zone_jan_offset_min, zone_jul_offset_min)
     VALUES ('tz-return', '2026-01-16T20:00:00.000Z', -480, 60, '2026-01-16', '2026-01-16', 0, 60)`
  );
  const later = buildTurnContext(db, new Date(2026, 0, 18, 9, 0)); // 3 days on
  /Timezone:/.test(later)
    ? ok('three days on it is still there — the body has not finished adjusting')
    : bad('horizon too short');
  !/this day’s readings|this day's readings/.test(later)
    ? ok('… but the baseline clause is gone, because that day is behind us')
    : bad('baseline clause still claimed on a later day');
  !/day \d+ away/.test(later)
    ? ok('… and it is the seam line, not a trip: the trip closed on the return')
    : bad('away line on a closed trip', later);
  const wayLater = buildTurnContext(db, new Date(2026, 0, 25, 9, 0)); // 10 days on
  !/Timezone:/.test(wayLater)
    ? ok('ten days on it is gone — the fact stays in the record, not in the prompt')
    : bad('horizon never closes');
  eq(
    'and the horizon is a query, not a render decision',
    recentTimezoneChange(db, '2026-01-25'),
    null
  );
}

// ---------------------------------------------------------------------------
console.log('\n11. the B3 interplay — the boundary moves with the zone');
{
  // THE RULE, stated in date.ts and pinned here: the rollover is a LOCAL
  // wall-clock time, so on a travel day it happens at the DESTINATION's 04:00.
  // There is no catch-up boundary and no double rollover.
  const B = '04:00';
  // 02:00 in London on Sep 4 is 18:00 on Sep 3 in LA. Under a 04:00 boundary
  // London is still on Sep 3's day, and LA plainly is too — so the pair agrees,
  // and the change marks ONE day rather than inventing a seam.
  const at = new Date(Date.UTC(2026, 8, 4, 1, 0));
  eq(
    'under a 04:00 boundary, 02:00 London is still yesterday',
    logicalDateAtOffset(at, UTC_PLUS_1, B),
    '2026-09-03'
  );
  eq('… and 18:00 LA is the same day', logicalDateAtOffset(at, UTC_MINUS_8, B), '2026-09-03');
  const withBoundary = classifyOffsetChange({
    fromOffsetMin: UTC_PLUS_1,
    toOffsetMin: UTC_MINUS_8,
    at,
    ...LA_PROBE,
    dayStartsAt: B,
  });
  eq('so the boundary collapses the seam to one marked day', withBoundary.markedDays.length, 1);
  // …and at midnight it does not: the same instant under the DEFAULT boundary
  // straddles two dates, which is exactly the difference B3 makes.
  const atMidnight = classifyOffsetChange({
    fromOffsetMin: UTC_PLUS_1,
    toOffsetMin: UTC_MINUS_8,
    at,
    ...LA_PROBE,
    dayStartsAt: '00:00',
  });
  eq('at calendar midnight the same change marks two', atMidnight.markedDays.length, 2);

  // The installed boundary is what the app uses when none is passed, and the
  // observer must route through it rather than re-deriving a day of its own.
  setDayStartsAt(B);
  try {
    const { db } = freshDb();
    setTimezoneCursor(db, UTC_PLUS_1);
    // 02:30 local LA — BEFORE the 04:00 boundary, so the day is the 14th.
    const row = observeTimezone(db, new Date(2026, 0, 15, 2, 30));
    eq('the observer files the change under the LOGICAL day', row.to_local_date, '2026-01-14');
    eq(
      '… which is what the predicate then answers about',
      isTimezoneChangedDay(db, '2026-01-14'),
      true
    );
    // The point, stated as the difference the boundary MADE: a calendar-midnight
    // reading of the same instant would have filed it under the 15th and left
    // the 14th unmarked. A second, boundary-blind "local day" inside the
    // observer is exactly how this ships broken, so it is asserted rather than
    // trusted (the source scan in db/day-boundary.test.mjs §5 is the other half).
    eq(
      'a calendar-midnight reading would have filed it a day later',
      logicalDateAtOffset(new Date(2026, 0, 15, 2, 30), UTC_MINUS_8, '00:00'),
      '2026-01-15'
    );
    // The app's one todayISODate and the offset-explicit form agree at the
    // CURRENT offset — which is what makes the observer's two dates comparable
    // to every other day in the database.
    const now = new Date(2026, 0, 15, 2, 30);
    eq(
      'logicalDateAtOffset at the current offset IS logicalDate',
      logicalDateAtOffset(now, offsetEastMinutes(now), B),
      logicalDate(now, B)
    );
  } finally {
    setDayStartsAt('00:00');
  }
}

// ---------------------------------------------------------------------------
console.log('\n12. the 0053 schema itself');
{
  const { db } = freshDb();
  const insert = (values) =>
    db.run(
      `INSERT INTO timezone_changes
         (id, changed_at, from_offset_min, to_offset_min, from_local_date, to_local_date)
       VALUES (${values})`
    );
  const rejects = (name, values) => {
    try {
      insert(values);
      bad(name, 'the row was accepted');
    } catch {
      ok(name);
    }
  };

  rejects(
    'a NULL id is rejected (PRIMARY KEY NOT NULL — SQLite would allow it otherwise)',
    `NULL, '2026-01-15T20:00:00.000Z', -480, 60, '2026-01-15', '2026-01-15'`
  );
  rejects(
    'a change that changed nothing is rejected',
    `'a', '2026-01-15T20:00:00.000Z', 60, 60, '2026-01-15', '2026-01-15'`
  );
  rejects(
    'an impossible offset is rejected (±840 is the real range)',
    `'b', '2026-01-15T20:00:00.000Z', -480, 900, '2026-01-15', '2026-01-15'`
  );
  rejects(
    'a malformed date is rejected by the GLOB',
    `'c', '2026-01-15T20:00:00.000Z', -480, 60, '2026-1-15', '2026-01-15'`
  );

  insert(`'d', '2026-01-15T20:00:00.000Z', -480, 60, '2026-01-15', '2026-01-15'`);
  const row = db.get(`SELECT * FROM timezone_changes WHERE id = 'd'`);
  row.created_at && row.updated_at ? ok('both timestamps default') : bad('timestamps');
  db.run(`UPDATE timezone_changes SET to_offset_min = 120 WHERE id = 'd'`);
  const touched = db.get(`SELECT * FROM timezone_changes WHERE id = 'd'`);
  touched.updated_at >= row.updated_at
    ? ok('the AFTER UPDATE trigger restamps updated_at')
    : bad('trigger', `${row.updated_at} → ${touched.updated_at}`);
  // The two indexes the OR-shaped query needs — SQLite uses neither unless both
  // exist, and this is the query every record row and every Coach turn runs.
  const indexes = db
    .all(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'timezone_changes'`)
    .map((r) => r.name);
  indexes.includes('timezone_changes_from_date_idx') &&
  indexes.includes('timezone_changes_to_date_idx')
    ? ok('both day indexes exist, so the OR can use one')
    : bad('indexes', JSON.stringify(indexes));
}

// ===========================================================================
// THE SECOND PASS (0060) — §13 on.
//
// D4 annotated the SEAM. These sections are about the RUN OF DAYS BETWEEN two
// seams: the derived trip, the away days it puts in the baselines' excluded
// set, the reason the copy gives for a paused baseline, the Coach's away line,
// and the migration that makes the close rule read-time independent.
//
// Everything here is seeded by INSERTING rows rather than by observing, for the
// reason this file's header gives: the observer's "to" offset is always the
// host's, and a nine-day journey needs both ends. `seedSeam` is the only way a
// row is made below, so the derivation is exercised over exactly the columns a
// device would carry.
// ===========================================================================

/** Minutes east, by the city the plan keeps naming. */
const LONDON_WINTER = 0;
const LONDON_SUMMER = 60;
const PARIS_SUMMER = 120;
// New York, not Chicago (round 4 T3): Chicago is two hours from Los Angeles,
// and a shift under three hours no longer opens a trip at all.
const NEW_YORK_WINTER = -300;
const NEW_YORK_SUMMER = -240;
const PHOENIX = -420; // …all year. Arizona does not observe DST, and that matters below.

/** The probe pairs those zones would have returned at the arrival instant. */
const PAIR_LONDON = [LONDON_WINTER, LONDON_SUMMER];
const PAIR_PARIS = [LONDON_SUMMER, PARIS_SUMMER];
const PAIR_LA = [UTC_MINUS_8, UTC_MINUS_7];
const PAIR_NEW_YORK = [NEW_YORK_WINTER, NEW_YORK_SUMMER];
const PAIR_PHOENIX = [PHOENIX, PHOENIX]; // jan === jul: no DST, so equality is the whole test.

let seamSeq = 0;
/**
 * Insert one observed change exactly as `observeTimezone` would have written it.
 *
 * `pair` omitted means a 0053 row — one written before migration 0060, which
 * can never answer the seasonal question and must therefore close on exact
 * equality alone.
 */
function seedSeam(db, { day, from, to, fromDay, toDay, pair, id }) {
  const rowId = id ?? `tz-${++seamSeq}`;
  db.run(
    `INSERT INTO timezone_changes
       (id, changed_at, from_offset_min, to_offset_min, from_local_date, to_local_date,
        zone_jan_offset_min, zone_jul_offset_min)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      rowId,
      `${day}T20:00:00.000Z`,
      from,
      to,
      fromDay ?? day,
      toDay ?? day,
      pair ? pair[0] : null,
      pair ? pair[1] : null,
    ]
  );
  return rowId;
}

// ---------------------------------------------------------------------------
console.log('\n13. trips — the run of days between two seams, and how it closes');
{
  // (a) OUT AND BACK. The plan's opening example: out on the 12th, back on the
  // 21st, and the eight days in between are what D4 could not see.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-09-21', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
    const trips = allTrips(db, '2026-09-30');
    eq('out and back is ONE trip', trips.length, 1);
    eq('… closed by the return row', trips[0].closedBy, 'return');
    eq('… which left on the 12th', trips[0].startedOn, '2026-09-12');
    eq('… and stopped being a trip on the 21st', trips[0].closedOn, '2026-09-21');
    eq('… so its away days are the eight days between the seams', trips[0].awayDays.length, 8);
    eq('… beginning the morning after the flight', trips[0].awayDays[0], '2026-09-13');
    eq('… and ending the day before the return', trips[0].awayDays[7], '2026-09-20');
    eq('the seam days are NOT away days — they are the bounds', tripOn(trips, '2026-09-12'), null);
    eq('… at either end', tripOn(trips, '2026-09-21'), null);
    eq('and the home offset is the one it left from', trips[0].homeOffsetMin, UTC_MINUS_8);
  }

  // (b) OUT, LEG, BACK. A connecting hop does not end the trip and does not
  // restart the "how long have I been away" count.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-09-15', from: LONDON_SUMMER, to: PARIS_SUMMER, pair: PAIR_PARIS });
    seedSeam(db, { day: '2026-09-21', from: PARIS_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
    const trips = allTrips(db, '2026-09-30');
    eq('a leg keeps it one trip', trips.length, 1);
    eq('… still eight away days', trips[0].awayDays.length, 8);
    eq('… the settle clock moved to the leg', trips[0].latestSeamOn, '2026-09-15');
    eq(
      '… but the day count still runs from the departure',
      awayDayNumber(trips[0], '2026-09-16'),
      4
    );
    eq('… and the body is under the leg’s offset', trips[0].offsetMin, PARIS_SUMMER);
  }

  // (c) THE STORED PAIR. LA in winter → London → LA in SUMMER. The return
  // arrives on −420 and the trip left −480, so exact equality says "not home"
  // and the trip would hang open for another three weeks. The arrival zone's own
  // pair is what says otherwise, and it is on the row.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-03-01', from: UTC_MINUS_8, to: LONDON_WINTER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-03-20', from: LONDON_WINTER, to: UTC_MINUS_7, pair: PAIR_LA });
    const trips = allTrips(db, '2026-04-10');
    eq('a trip that left in PST and returned in PDT has come home', trips[0].closedBy, 'return');
    eq('… on the return row’s own day', trips[0].closedOn, '2026-03-20');

    // …and the same journey with a 0053 row does NOT close there. A NULL pair
    // means "this row cannot answer that question", and the fallback is the
    // behaviour 0053 already had.
    const { db: old } = freshDb();
    seedSeam(old, { day: '2026-03-01', from: UTC_MINUS_8, to: LONDON_WINTER, pair: PAIR_LONDON });
    seedSeam(old, { day: '2026-03-20', from: LONDON_WINTER, to: UTC_MINUS_7 });
    // Read from far enough out to see the stillness close land: the return row
    // became a LEG, so the settle clock runs from the 20th and the trip is still
    // open on 10 April. That lateness IS the cost of a missing pair.
    eq(
      'a NULL pair leaves the trip open on the day the pair would have closed it',
      allTrips(old, '2026-04-10')[0].closedOn,
      null
    );
    const oldTrips = allTrips(old, '2026-04-15');
    eq('a NULL pair closes on equality only', oldTrips[0].closedBy, 'settled');
    eq('… three weeks after the last seam, not on the return', oldTrips[0].closedOn, '2026-04-11');
  }

  // (d) LA → NEW YORK STAYS OPEN, AND THE ANSWER DOES NOT MOVE WITH THE READER.
  // New York's pair is {−300, −240} and home is −480, so neither test matches.
  // The point of the case is the SECOND assertion: the same rows through the
  // pure derivation, with no database, no clock and no zone, give the same trip.
  {
    const { db } = freshDb();
    const rowId = seedSeam(db, {
      day: '2026-09-12',
      from: UTC_MINUS_8,
      to: NEW_YORK_WINTER,
      pair: PAIR_NEW_YORK,
    });
    const trips = allTrips(db, '2026-09-20');
    eq('a domestic hop with no way home in its pair stays open', trips[0].closedOn, null);
    eq('… and every day since is an away day', trips[0].awayDays.length, 8);

    const pure = deriveTrips({
      rows: [
        {
          id: rowId,
          from_offset_min: UTC_MINUS_8,
          to_offset_min: NEW_YORK_WINTER,
          from_local_date: '2026-09-12',
          to_local_date: '2026-09-12',
          zone_jan_offset_min: NEW_YORK_WINTER,
          zone_jul_offset_min: NEW_YORK_SUMMER,
        },
      ],
      travelWindows: [],
      today: '2026-09-20',
    });
    eq('the derivation reads no probe, so the answer is the same anywhere', pure[0].closedOn, null);
    eq('… down to the away-day count', pure[0].awayDays.length, 8);
  }

  // (e) MARCH ACROSS DST, THEN JUNE. Two trips, and the June one is measured
  // against the offset the March one came home to.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-03-05', from: UTC_MINUS_8, to: LONDON_WINTER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-03-20', from: LONDON_WINTER, to: UTC_MINUS_7, pair: PAIR_LA });
    seedSeam(db, { day: '2026-06-10', from: UTC_MINUS_7, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-06-20', from: LONDON_SUMMER, to: UTC_MINUS_7, pair: PAIR_LA });
    const trips = allTrips(db, '2026-07-01');
    eq('March and June are two trips, not one that never ended', trips.length, 2);
    eq('… both closed on their return', trips[1].closedBy, 'return');
    eq(
      '… and June is measured from PDT, the offset March came home to',
      trips[1].homeOffsetMin,
      UTC_MINUS_7
    );
  }

  // (f) A FIRST-EVER ROW THAT IS INBOUND. `observeTimezone` writes the cursor and
  // no row on its first observation, so a build first launched abroad — or a
  // database restored abroad — makes its first row a RETURN leg. Without the
  // settle rule that opens a trip whose home is London and never closes.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-09-01', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
    const trips = allTrips(db, '2026-10-01');
    eq(
      'an inbound first row opens a trip against the wrong home',
      trips[0].homeOffsetMin,
      LONDON_SUMMER
    );
    eq('… and three weeks of stillness is what closes it', trips[0].closedBy, 'settled');
    eq('… on day 22', trips[0].closedOn, '2026-09-23');
    eq('… having called 21 days away', trips[0].awayDays.length, TRIP_SETTLE_DAYS);
    eq('day 22 is home again', tripOn(trips, '2026-09-23'), null);

    // …and the NEXT trip opens against the offset the settle left ARC sitting in.
    seedSeam(db, { day: '2026-10-10', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    const healed = allTrips(db, '2026-10-15');
    eq('the next trip opens against the re-seated home', healed[1].homeOffsetMin, UTC_MINUS_8);
  }

  // (g) A RELOCATION, THEN A LATER TRIP. Same self-heal, the other way round:
  // the move opens a trip that settles, and the trip taken from the new city is
  // measured against the new city.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-01-05', from: UTC_MINUS_8, to: LONDON_WINTER, pair: PAIR_LONDON });
    // New York rather than Paris since round 4 (T3): London → Paris is one hour
    // and no longer opens a trip.
    seedSeam(db, {
      day: '2026-06-01',
      from: LONDON_SUMMER,
      to: NEW_YORK_SUMMER,
      pair: PAIR_NEW_YORK,
    });
    seedSeam(db, {
      day: '2026-06-05',
      from: NEW_YORK_SUMMER,
      to: LONDON_SUMMER,
      pair: PAIR_LONDON,
    });
    const trips = allTrips(db, '2026-06-30');
    eq('the move settles rather than swallowing every later trip', trips[0].closedBy, 'settled');
    eq('the trip from the new city is its own', trips.length, 2);
    eq('… measured against the new home', trips[1].homeOffsetMin, LONDON_SUMMER);
    eq('… and closed by its return', trips[1].closedBy, 'return');
  }

  // (h) THE DECLARATION. A Traveling window you set closes an open trip the day
  // after it ends — the immediate correction for both cases above.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    declareTraveling(db, { startDate: '2026-09-12', endDate: '2026-09-20' });
    const trips = allTrips(db, '2026-09-30');
    eq('“I am back” closes the trip', trips[0].closedBy, 'declaration');
    eq('… the day after the window ends', trips[0].closedOn, '2026-09-21');
    eq(
      '… so the window’s own last day is still an away day',
      trips[0].awayDays.at(-1),
      '2026-09-20'
    );

    // FROZEN HISTORY CLOSES A TRIP TOO. Modes were retired in 0061 and nothing
    // writes one any more, but a `day_modes` travel window already on the device
    // describes a journey the owner actually took — and a trip read a month
    // later has to close the way it closed at the time. Reading only the status
    // half here would silently re-open every journey he declared before the
    // retirement.
    const { db: legacy } = freshDb();
    seedSeam(legacy, {
      day: '2026-09-12',
      from: UTC_MINUS_8,
      to: LONDON_SUMMER,
      pair: PAIR_LONDON,
    });
    legacy.run(
      "INSERT INTO day_modes (id, mode, start_date, end_date) VALUES ('dm-old', 'travel', ?, ?)",
      ['2026-09-12', '2026-09-20']
    );
    eq(
      'a frozen Travel mode still closes its trip',
      allTrips(legacy, '2026-09-30')[0].closedBy,
      'declaration'
    );
  }

  // (i) WHERE THEY DISAGREE, THE EARLIER CLOSE WINS. A return row is a fact; a
  // later `until` simply ran over.
  {
    const { db: early } = freshDb();
    seedSeam(early, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(early, { day: '2026-09-25', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
    declareTraveling(early, { startDate: '2026-09-12', endDate: '2026-09-18' });
    eq('a window that ends first wins', allTrips(early, '2026-09-30')[0].closedBy, 'declaration');

    const { db: late } = freshDb();
    seedSeam(late, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(late, { day: '2026-09-25', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
    declareTraveling(late, { startDate: '2026-09-12', endDate: '2026-09-30' });
    eq('a return row that lands first wins', allTrips(late, '2026-10-05')[0].closedBy, 'return');
  }

  // (j) A WINDOW WITH NO ROW OPENS NOTHING. Los Angeles → Seattle is a real
  // trip and not an "away" one: the body is under the same offset, which is what
  // readiness's exclusion is about. The declaration closes trips; it never opens.
  {
    const { db } = freshDb();
    declareTraveling(db, { startDate: '2026-09-12', endDate: '2026-09-20' });
    eq('a declared trip with no zone change is no trip here', allTrips(db, '2026-09-30').length, 0);
    eq('… and contributes no away days', awayDaysIn(db, '2026-09-01', '2026-09-30').size, 0);
  }

  // (k) A TRIP THAT OPENED BEFORE THE WINDOW IS STILL SEEN. The walk is
  // unbounded for exactly this: a windowed read would report the middle of a
  // journey as home.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-09-21', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
    eq(
      'a two-day window in the middle still finds the trip',
      tripsIn(db, '2026-09-18', '2026-09-19').length,
      1
    );
    const days = awayDaysIn(db, '2026-09-18', '2026-09-19');
    days.size === 2 && days.has('2026-09-18') && days.has('2026-09-19')
      ? ok('… and reports exactly the away days inside it')
      : bad('windowed away days', JSON.stringify([...days]));
  }

  // (l) THE PHOENIX TRAP, RETIRED BY THE THREE-HOUR FLOOR (round 4 T3).
  //
  // Phoenix does not observe DST, so a trip that leaves it has home = −420; Los
  // Angeles in winter is −480 and its pair is {−480, −420}, which CONTAINS that
  // home offset. Tested as a close, the outbound flight would shut the trip it
  // had just opened. Before round 4 the walk survived that by never testing the
  // opening row as its close. Now the one-hour hop opens no trip at all, and no
  // shift of three hours or more can land in a pair that holds its home.
  {
    const { db } = freshDb();
    seedSeam(db, { day: '2026-01-10', from: PHOENIX, to: UTC_MINUS_8, pair: PAIR_LA });
    PAIR_LA.includes(PHOENIX)
      ? ok('the outbound row’s own arrival pair CONTAINS the home offset — the trap is live')
      : bad('the fixture does not reproduce the trap', JSON.stringify(PAIR_LA));
    eq('…and a one-hour hop opens no trip to fall into it', allTrips(db, '2026-01-20').length, 0);
    eq('… so no day after it is away', awayDaysIn(db, '2026-01-01', '2026-01-20').size, 0);
    eq(
      '… and the return hop opens none either',
      (() => {
        seedSeam(db, { day: '2026-01-20', from: UTC_MINUS_8, to: PHOENIX, pair: PAIR_PHOENIX });
        return allTrips(db, '2026-01-25').length;
      })(),
      0
    );
  }

  // (m) A SEAM THAT CROSSED THE DAY BOUNDARY. The trip's bounds are the ARRIVAL
  // day at the start and the DEPARTURE day at the end, so a two-day seam never
  // steals a day from the run or gives one to it.
  {
    const { db } = freshDb();
    seedSeam(db, {
      day: '2026-09-12',
      fromDay: '2026-09-12',
      toDay: '2026-09-13',
      from: UTC_MINUS_8,
      to: LONDON_SUMMER,
      pair: PAIR_LONDON,
    });
    seedSeam(db, {
      day: '2026-09-21',
      fromDay: '2026-09-20',
      toDay: '2026-09-21',
      from: LONDON_SUMMER,
      to: UTC_MINUS_8,
      pair: PAIR_LA,
    });
    const trip = allTrips(db, '2026-09-30')[0];
    eq('the run starts after the arrival day', trip.awayDays[0], '2026-09-14');
    eq('… and ends before the departure day', trip.awayDays.at(-1), '2026-09-19');
    eq('… so both marked days of both seams stay seams', trip.awayDays.length, 6);
  }
}

// ---------------------------------------------------------------------------
console.log('\n14. the baselines exclude away days — one list, two sources');
{
  const TODAY = '2026-09-25';
  // A flat 50 ms at home; 20 ms on the days abroad, which is what a nine-day
  // trip actually does to HRV and exactly the shape that drags a 30-day mean
  // down for a month after the return.
  const AWAY = new Set([
    '2026-09-13',
    '2026-09-14',
    '2026-09-15',
    '2026-09-16',
    '2026-09-17',
    '2026-09-18',
    '2026-09-19',
    '2026-09-20',
  ]);
  const plant = (db, end) => {
    const rows = [];
    for (let i = 0; i <= 40; i++) {
      const date = shiftISODate(end, -i);
      rows.push({
        date,
        metricType: 'hrv',
        value: AWAY.has(date) ? 20 : 50,
        unit: 'ms',
        sourceDevice: 'apple_watch',
        sourceRawId: `hk:hrv:${date}`,
        startTime: null,
        endTime: null,
        metadata: {},
      });
    }
    upsertWearableRows(db, rows);
  };
  const flight = (db) => {
    seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
    seedSeam(db, { day: '2026-09-21', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
  };

  // Without the trip, the eight low days sit unmarked in the window and a normal
  // 50 ms morning reads as ABOVE a baseline they pulled down. That is the silent
  // failure this whole section exists for.
  const { db: unmarked } = freshDb();
  plant(unmarked, TODAY);
  const before = deriveReadiness(unmarked, TODAY, { now: new Date(2026, 8, 25, 9, 0) });
  /above your 30-day baseline/.test(before.readiness.detail)
    ? ok('with the away days counted, a normal morning reads as above baseline')
    : bad('unmarked post-trip baseline', before.readiness.detail);

  const { db } = freshDb();
  plant(db, TODAY);
  flight(db);
  const after = deriveReadiness(db, TODAY, { now: new Date(2026, 8, 25, 9, 0) });
  eq(
    'excluded, the baseline is the home days exactly — and says so',
    after.readiness.detail,
    'HRV 50 ms · at your 30-day baseline (home days)'
  );

  // THE EXCLUDED SET, AND ITS SOURCES. One list; a seam day and an away day are
  // in it for different reasons and the helper can still tell them apart. This
  // is the contract the day-statuses build extends.
  const exclusions = baselineExclusionsIn(db, '2026-08-25', TODAY, TODAY);
  exclusions.days.has('2026-09-12') && exclusions.days.has('2026-09-16')
    ? ok('the seam day and an away day are both in the one excluded list')
    : bad('excluded set', JSON.stringify([...exclusions.days]));
  hasExclusionSource(exclusions, 'timezone-change') && hasExclusionSource(exclusions, 'away')
    ? ok('… and each is still attributable to the source that put it there')
    : bad('sources not nameable', JSON.stringify([...exclusions.bySource.keys()]));
  eq(
    'the seam day is named by the seam source, not the trip',
    exclusions.bySource.get('away').has('2026-09-12'),
    false
  );

  // EXCLUDED, NOT DELETED. An away day still renders its own reading.
  const awayDay = deriveReadiness(db, '2026-09-16', { now: new Date(2026, 8, 16, 9, 0) });
  eq(
    'an away day still shows what the body actually did',
    awayDay.metrics.find((m) => m.id === 'hrv').value,
    '20 ms'
  );

  // POST-RETURN. The morning after landing grades against pre-trip home days,
  // not against the fortnight it just lived through.
  const { db: back } = freshDb();
  plant(back, '2026-09-22');
  flight(back);
  const landed = deriveReadiness(back, '2026-09-22', { now: new Date(2026, 8, 22, 9, 0) });
  eq(
    'the morning after landing grades against pre-trip home days',
    landed.readiness.detail,
    'HRV 50 ms · at your 30-day baseline (home days)'
  );

  // …AND ONLY WHILE AN AWAY DAY IS IN THE WINDOW. Once the trip has aged out of
  // the 30 days, the cohort clause goes: a distinction that made no difference
  // is noise about a distinction.
  const { db: settled } = freshDb();
  plant(settled, '2026-11-01');
  flight(settled);
  const long = deriveReadiness(settled, '2026-11-01', { now: new Date(2026, 10, 1, 9, 0) });
  !/home days/.test(long.readiness.detail)
    ? ok('once the trip is out of the window the cohort clause goes quiet')
    : bad('cohort clause outstayed the trip', long.readiness.detail);

  // THE NAMED EXCEPTION. `setsBaseline` is computed from days that were TRAINED,
  // which is already the right population — a travel week's sessions were real
  // sessions — so it takes no excluded set, and this is a claim about the source
  // rather than about one fixture.
  const source = readFileSync(new URL('../src/lib/home/readiness.ts', import.meta.url), 'utf8');
  const setsBlock = source.slice(
    source.indexOf('const setsBaseline ='),
    source.indexOf('const stepsToday')
  );
  !setsBlock.includes('oddDays')
    ? ok(
        'the sets baseline takes no excluded set — the exception is in the code, not just the docs'
      )
    : bad('setsBaseline started filtering', setsBlock);
}

// ---------------------------------------------------------------------------
console.log('\n15. a paused baseline says why it is paused');
{
  // Four home days of HRV, then a flight. The gate needs five, so the verdict is
  // still `unknown` — and the number it reports will not move for as long as the
  // trip lasts, because the days arriving do not count. A reader watching "1 more
  // day" hold at 1 for a fortnight is owed the reason.
  const plant = (db, dates) =>
    upsertWearableRows(
      db,
      dates.map((date) => ({
        date,
        metricType: 'hrv',
        value: 50,
        unit: 'ms',
        sourceDevice: 'apple_watch',
        sourceRawId: `hk:hrv:${date}`,
        startTime: null,
        endTime: null,
        metadata: {},
      }))
    );
  const HOME = ['2026-09-08', '2026-09-09', '2026-09-10', '2026-09-11'];

  const { db } = freshDb();
  plant(db, [...HOME, '2026-09-13', '2026-09-14', '2026-09-15', '2026-09-16']);
  seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  const away = deriveReadiness(db, '2026-09-16', { now: new Date(2026, 8, 16, 9, 0) });
  const note = away.pillars.find((p) => p.label === 'Recovery').note;
  eq(
    'the wait names the cohort and the reason, not just a number',
    note,
    '1 more home day of HRV or resting heart rate before a baseline — paused while away from UTC−8'
  );
  eq(
    '… and it is still an honest count',
    baselineDaysRemaining(
      [...HOME, '2026-09-13', '2026-09-14', '2026-09-15'].map((date) => ({ date, value: 50 })),
      '2026-09-16',
      baselineExclusionsIn(db, '2026-08-16', '2026-09-16', '2026-09-16').days
    ),
    1
  );

  // DAY 22. The trip settles, the pause is over, and the wait goes back to the
  // plain sentence — ARC has stopped calling this place away.
  const { db: settled } = freshDb();
  plant(settled, [...HOME, '2026-10-04']);
  seedSeam(settled, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  const home = deriveReadiness(settled, '2026-10-04', { now: new Date(2026, 9, 4, 9, 0) });
  const settledNote = home.pillars.find((p) => p.label === 'Recovery').note;
  !/paused/.test(settledNote)
    ? ok('on day 22 the pause clause is gone — ARC calls this place home')
    : bad('still paused past the settle', settledNote);
  eq('and no trip is open to pause it', currentTrip(settled, '2026-10-04'), null);
}

// ---------------------------------------------------------------------------
console.log('\n21. the Coach’s line during a trip — one shape or the other, never both');
{
  const { db } = freshDb();
  seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  const lineOn = (y, m, d) =>
    buildTurnContext(db, new Date(y, m, d, 9, 0))
      .split('\n')
      .find((l) => l.startsWith('Timezone:')) ?? null;

  const seam = lineOn(2026, 8, 12);
  seam && seam.includes('changed today') && !/day \d+ away/.test(seam)
    ? ok(`the seam day prints the seam line: "${seam}"`)
    : bad('seam day', seam);

  const day1 = lineOn(2026, 8, 13);
  eq(
    'the first morning abroad prints the trip',
    day1,
    'Timezone: UTC+1 — day 1 away from UTC−8 (left 2026-09-12, 9h east); readiness baseline is home days only'
  );

  // DAY 4 IS INSIDE THE SHIPPED FIVE-DAY TAIL, and the trip still wins: the away
  // line carries the seam fact itself, so the tail would add nothing.
  const day4 = lineOn(2026, 8, 16);
  day4.includes('day 4 away') && !day4.includes('changed')
    ? ok('inside the five-day tail the trip line wins — never both')
    : bad('precedence inside the tail', day4);

  // THE COST. Uncached, on every away-day turn, so it is measured.
  const bare = buildTurnContext(freshDb().db, new Date(2026, 8, 16, 9, 0));
  const withTrip = buildTurnContext(db, new Date(2026, 8, 16, 9, 0));
  const delta = Math.round((withTrip.length - bare.length) / 2.8);
  delta < 45
    ? ok(`the away line costs ~${delta} uncached tokens, and only while a trip is open`)
    : bad('away line over budget', `${delta} tok`);

  // DAY 22. The trip has settled; nothing is said, because there is nothing
  // standing to say.
  eq('day 22 says nothing at all', lineOn(2026, 9, 4), null);

  // THE RETURN SEAM, AND THE TAIL AFTER IT.
  const { db: home } = freshDb();
  seedSeam(home, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  seedSeam(home, { day: '2026-09-21', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
  const homeLineOn = (y, m, d) =>
    buildTurnContext(home, new Date(y, m, d, 9, 0))
      .split('\n')
      .find((l) => l.startsWith('Timezone:')) ?? null;
  const returned = homeLineOn(2026, 8, 21);
  returned.includes('changed today') && !/day \d+ away/.test(returned)
    ? ok('the return seam prints the seam line, not a trip')
    : bad('return seam', returned);
  const tail = homeLineOn(2026, 8, 24);
  tail.includes('changed 2026-09-21') && !/day \d+ away/.test(tail)
    ? ok('and the five-day tail prints only after the trip has closed')
    : bad('tail after close', tail);
}

// ---------------------------------------------------------------------------
console.log('\n23. the 0060 columns, and what the observer now writes into them');
{
  const { db, raw } = freshDb();
  // THE OBSERVER WRITES THE PROBE. Host TZ is America/Los_Angeles, so the pair
  // the observer has in hand at this instant is LA's own {−480, −420} — the
  // ARRIVAL zone, which is the one whose seasons the close rule asks about.
  setTimezoneCursor(db, UTC_PLUS_1);
  const row = observeTimezone(db, WINTER_NOON);
  eq('the arrival zone’s January offset is kept', row.zone_jan_offset_min, UTC_MINUS_8);
  eq('… and its July one', row.zone_jul_offset_min, UTC_MINUS_7);
  eq('… beside the offsets 0053 already stored', row.to_offset_min, UTC_MINUS_8);

  // A RESTORED CURSOR PRODUCES EXACTLY ONE ROW. The cursor rides inside the
  // ARCB1 snapshot, so a database restored in another zone synthesises one row
  // on the next launch's observation — one, not one per foreground.
  eq(
    'a second observation at the same offset writes nothing',
    observeTimezone(db, WINTER_NOON),
    null
  );
  eq(
    'so the restore is one row, not one per foreground',
    raw.prepare('SELECT count(*) c FROM timezone_changes').get().c,
    1
  );

  // THE CHECKS. Nullable, so a 0053 row stays valid; ±840 is the real range.
  const insert = (id, jan, jul) =>
    raw.exec(
      `INSERT INTO timezone_changes
         (id, changed_at, from_offset_min, to_offset_min, from_local_date, to_local_date,
          zone_jan_offset_min, zone_jul_offset_min)
       VALUES ('${id}', '2026-02-01T20:00:00.000Z', -480, 60, '2026-02-01', '2026-02-01', ${jan}, ${jul})`
    );
  let nullOk = true;
  try {
    insert('pair-null', 'NULL', 'NULL');
  } catch {
    nullOk = false;
  }
  nullOk
    ? ok('a NULL pair is accepted — every 0053 row is still a valid row')
    : bad('NULL pair rejected');
  let refused = false;
  try {
    insert('pair-bad', '0', '841');
  } catch {
    refused = true;
  }
  refused ? ok('±841 is refused, as the two offset columns already are') : bad('841 accepted');
}

// ---------------------------------------------------------------------------
console.log('\n16. the re-anchor fires on the observation, once, and never interleaves');
{
  // `onForeground` is the whole of the wiring, so it is asserted against an
  // injected re-sync rather than against the OS.
  const { db } = freshDb();
  const calls = [];
  const deps = {
    syncReminders: (_db, when) => {
      calls.push(when);
      return Promise.resolve();
    },
  };

  eq(
    'a first observation writes the cursor and re-anchors nothing',
    onForeground(db, WINTER_NOON, deps),
    null
  );
  eq('… because there was no change to react to', calls.length, 0);

  setTimezoneCursor(db, UTC_PLUS_1);
  const row = onForeground(db, WINTER_NOON, deps);
  row !== null ? ok('an observed change returns its row') : bad('no row on a real change');
  eq('… and re-anchors the schedule, once', calls.length, 1);

  onForeground(db, WINTER_NOON, deps);
  eq('an ordinary foreground re-anchors nothing at all', calls.length, 1);

  // A DST change moves the cursor and writes no row (0053), so it must not
  // rebuild the schedule either: the wall clock did not move relative to the
  // zone, and daily reminders float natively.
  const { db: dst } = freshDb();
  const dstCalls = [];
  setTimezoneCursor(dst, UTC_MINUS_7); // LA summer → LA winter is the autumn shift
  onForeground(dst, WINTER_NOON, {
    syncReminders: () => {
      dstCalls.push(1);
      return Promise.resolve();
    },
  });
  eq('a DST shift re-anchors nothing — no row, no rebuild', dstCalls.length, 0);
}

// ---------------------------------------------------------------------------
console.log('\n17. the two seam behaviours, both deliberate and both stated');
{
  // The asymmetries are a consequence of ONE rule — `reminderTrigger` and
  // `protocolRemindersDue` both refuse a moment in the past — so they are
  // exercised over the injected `now`, never by moving the host's zone. That is
  // the same discipline classify.ts is built on, and it is what makes these two
  // assertions mean the same thing on any machine.
  const scheduleOf = async (db, now) => {
    const scheduled = [];
    await syncReminderNotifications(db, now, {
      available: () => true,
      cancelAll: async () => scheduled.splice(0, scheduled.length),
      ensurePermission: async () => true,
      schedule: async (request) => {
        scheduled.push(request);
      },
    });
    return scheduled;
  };
  // Each fixture below is about ONE item, and asserts the whole schedule. The
  // morning check-in is on by default since 2026-09-26 and would ride along,
  // so these databases turn it off: the check-in's own timing is pinned in
  // db/notifications.test.mjs §6b.
  const quietDb = () => {
    const made = freshDb();
    saveNudgeSettings(made.db, { checkinTime: null });
    return made;
  };

  // WESTBOUND. The landing rolled the clock back to 13:00; the 21:00 item is
  // still ahead, and it is genuinely still owed — the day is 32 hours long. The
  // rebuilt schedule carries it ONCE, for 21:00 where the body now is. That it
  // may therefore buzz twice in one calendar day is the cost, and it is the
  // right cost: the item was not done.
  {
    const { db } = quietDb();
    createReminder(db, { title: 'Magnesium', time: '21:00', repeat: 'once', date: '2026-09-12' });
    const scheduled = await scheduleOf(db, new Date(2026, 8, 12, 13, 0));
    eq('westbound: the still-owed item is on the rebuilt schedule', scheduled.length, 1);
    eq('… exactly once', scheduled.filter((s) => s.content.title === 'Magnesium').length, 1);
    const when = scheduled[0].trigger.date;
    when.getHours() === 21 && when.getDate() === 12
      ? ok('… for 21:00 local, where the body is standing')
      : bad('westbound anchor', String(when));
  }

  // EASTBOUND. The landing moved the clock forward past 07:00. The item's new
  // local time has already gone, so it is DROPPED rather than moved — ARC does
  // not decide to nudge for something that may well have been taken on the
  // plane. The item stays on the list; only the buzz goes.
  {
    const { db } = quietDb();
    createReminder(db, { title: 'Magnesium', time: '07:00', repeat: 'once', date: '2026-09-12' });
    const scheduled = await scheduleOf(db, new Date(2026, 8, 12, 9, 0));
    eq('eastbound: a passed item is not buzzed today', scheduled.length, 0);
    eq('… and it is still there to be done', listActiveReminders(db).length, 1);
    eq('… still active, not quietly closed', listActiveReminders(db)[0].status, 'active');
  }

  // THE RACE, which existed before any of this and which the re-anchor would
  // have made deterministic: an eastbound overnight landing is also a day
  // rollover, so the rollover's re-sync and the observer's fire on the same
  // AppState event. This function opens by cancelling the WHOLE OS schedule, so
  // two overlapping passes either double every nudge or drop them.
  {
    const { db } = quietDb();
    createReminder(db, { title: 'Evening', time: '21:00', repeat: 'once', date: '2026-09-12' });
    let live = 0;
    let overlapped = false;
    const schedule = [];
    const deps = {
      available: () => true,
      cancelAll: async () => {
        live += 1;
        if (live > 1) overlapped = true;
        await Promise.resolve();
        schedule.splice(0, schedule.length);
      },
      ensurePermission: async () => {
        await Promise.resolve();
        return true;
      },
      schedule: async (request) => {
        await Promise.resolve();
        schedule.push(request);
      },
    };
    const release = () => {
      live -= 1;
    };
    const now = new Date(2026, 8, 12, 13, 0);
    const a = syncReminderNotifications(db, now, deps).then(release);
    const b = syncReminderNotifications(db, now, deps).then(release);
    const c = syncReminderNotifications(db, now, deps).then(release);
    await Promise.all([a, b, c]);
    !overlapped
      ? ok('three concurrent calls never interleave — one pass, then one tail')
      : bad('passes overlapped');
    eq('and the final schedule matches the database exactly', schedule.length, 1);
    eq('… with the item it should carry', schedule[0].content.title, 'Evening');
  }
}

// ---------------------------------------------------------------------------
console.log('\n22. the landing wakes the Coach once, and the brief never hears about it');
{
  // THE SIGNAL. Read from the ROW, not from the observer's return value — which
  // is what makes app/_layout.tsx's listener order a soft dependency rather than
  // a correctness requirement.
  const { db } = freshDb();
  const NOW = new Date(2026, 8, 12, 13, 0);
  eq('no change, no landing signal', currentSignals(db, NOW).length, 0);

  const id = seedSeam(db, {
    day: '2026-09-12',
    from: UTC_MINUS_8,
    to: LONDON_SUMMER,
    pair: PAIR_LONDON,
  });
  const signals = currentSignals(db, NOW);
  signals.includes(`timezone-changed:${id}`)
    ? ok('a change observed today is a signal, seeded directly with no observer call')
    : bad('no landing signal', JSON.stringify(signals));
  duePass(db, NOW)?.kind === 'daily'
    ? ok('the first pass of the day is still the daily one')
    : bad('daily pass missing');

  // ONCE PER SEAM. Keyed on the ROW id, so a change that crossed the day
  // boundary — two marked days, one row — fires on the first and is silent on
  // the second.
  markPassRan(db, NOW);
  eq('a pass that ran silences it', duePass(db, NOW), null);

  const { db: crossing } = freshDb();
  const crossingId = seedSeam(crossing, {
    day: '2026-09-12',
    fromDay: '2026-09-12',
    toDay: '2026-09-13',
    from: UTC_MINUS_8,
    to: LONDON_SUMMER,
    pair: PAIR_LONDON,
  });
  const day1 = new Date(2026, 8, 12, 13, 0);
  const day2 = new Date(2026, 8, 13, 13, 0);
  currentSignals(crossing, day1).includes(`timezone-changed:${crossingId}`) &&
  currentSignals(crossing, day2).includes(`timezone-changed:${crossingId}`)
    ? ok('both marked days see the SAME id — one row, one signal')
    : bad('boundary-crossing signal');
  markPassRan(crossing, day1);
  duePass(crossing, day2)?.kind === 'daily'
    ? ok('day two is a new day, so the daily pass carries it')
    : bad('day two pass');
  // …and once the day's pass has run, the seam does not buy a second one.
  markPassRan(crossing, day2);
  eq('the second marked day never re-fires the seam', duePass(crossing, day2), null);

  // THE BRIEF IS UNTOUCHED. Nothing entered computeInsights, so Home's brief is
  // byte-identical with the row and without it.
  const { db: brief } = freshDb();
  const withoutRow = JSON.stringify(computeInsights(brief, NOW));
  seedSeam(brief, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  eq(
    'the brief is byte-identical on a seam day',
    JSON.stringify(computeInsights(brief, NOW)),
    withoutRow
  );
}

// ===========================================================================
// THE WEARABLE SEAM (§18–20).
//
// D4's rule is *annotate the day, never re-attribute the rows*, and its own
// docblock names the health sync as the one place ARC broke it: the pass
// re-derived every sample's day under the device's CURRENT zone, so the first
// sync after landing re-dated a fortnight of history and the prune then deleted
// what the re-dating orphaned.
//
// §18 pins the OLD behaviour explicitly, so §19 is a diff against a known
// baseline rather than an assertion floating in space.
// ===========================================================================

/** One HRV sample, as the reader hands it to the mapper. */
const hrvSample = (iso) => ({
  startISO: iso,
  endISO: iso,
  value: 50,
  provenance: { bundleId: 'com.apple.health.ABC', productType: 'Watch6,1', sourceName: 'Watch' },
});
const HRV_SPEC = SAMPLE_METRICS.find((s) => s.metricType === 'hrv');

// ---------------------------------------------------------------------------
console.log('\n18. localDayOf takes an offset — the old behaviour, pinned');
{
  // An evening reading in Los Angeles: 20:00 on 1 September is 03:00 UTC on the
  // 2nd. Read under −480 it is the 1st; read under +60 it is the 2nd. That one
  // sample is the whole defect in miniature, and this is the assertion the first
  // spike left open (its test 10).
  const EVENING_LA = '2026-09-02T03:00:00.000Z';
  eq(
    'under the zone it was lived in, it is the 1st',
    localDayOf(EVENING_LA, UTC_MINUS_8),
    '2026-09-01'
  );
  eq(
    'read from London afterwards, it becomes the 2nd',
    localDayOf(EVENING_LA, LONDON_SUMMER),
    '2026-09-02'
  );
  eq('and with no offset it is the host’s own day', localDayOf(EVENING_LA, null), '2026-09-01');

  // The same statement through the mapper, which is where the bucket key is
  // built: two offsets, two `hk:` ids, one sample.
  const under = (offset) => quantityDailyRows(HRV_SPEC, [hrvSample(EVENING_LA)], () => offset);
  eq(
    'the bucket key moves with the offset',
    under(UTC_MINUS_8)[0].sourceRawId,
    'hk:hrv:2026-09-01'
  );
  eq(
    '… which is exactly how a fortnight of history re-dated itself',
    under(LONDON_SUMMER)[0].sourceRawId,
    'hk:hrv:2026-09-02'
  );

  // THE THREE BRANCHES of the step function, over one journey.
  const rows = [
    {
      changed_at: '2026-09-12T20:00:00.000Z',
      from_offset_min: UTC_MINUS_8,
      to_offset_min: LONDON_SUMMER,
    },
    {
      changed_at: '2026-09-21T18:00:00.000Z',
      from_offset_min: LONDON_SUMMER,
      to_offset_min: UTC_MINUS_8,
    },
  ];
  eq(
    'before the first row: the zone ARC was watching from, NOT the live getters',
    offsetAt(rows, new Date('2026-09-01T12:00:00.000Z')),
    UTC_MINUS_8
  );
  eq(
    'between rows: what the earlier one arrived in',
    offsetAt(rows, new Date('2026-09-15T12:00:00.000Z')),
    LONDON_SUMMER
  );
  eq(
    'after the latest row: null, meaning ask the runtime (it knows about DST)',
    offsetAt(rows, new Date('2026-09-25T12:00:00.000Z')),
    null
  );
  eq('an empty table is null everywhere', offsetAt([], new Date()), null);
  // The first branch is the OUTBOUND LEG, and it is why it is not the live
  // getters: sending pre-departure instants to the runtime would re-bucket every
  // one of them under the destination — the defect, reintroduced for the
  // commonest case.
  eq(
    'the one-row case: samples before it keep the zone they were lived in',
    offsetAt([rows[0]], new Date('2026-09-01T12:00:00.000Z')),
    UTC_MINUS_8
  );
  eq(
    '… and samples after it go to the runtime',
    offsetAt([rows[0]], new Date('2026-09-15T12:00:00.000Z')),
    null
  );
}

// ---------------------------------------------------------------------------
console.log('\n19. a night keeps the wake day it was lived on');
{
  const { db } = freshDb();
  seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  const outboundOnly = offsetHistory(db);
  seedSeam(db, { day: '2026-09-21', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
  const returned = offsetHistory(db);

  // A London night: asleep 23:00 on the 15th local (22:00 UTC), awake 07:00 on
  // the 16th local (06:00 UTC). Under +60 the wake day is the 16th. Read back
  // from Los Angeles — where 06:00 UTC is 23:00 on the 15th — it would move a
  // day EARLIER, which is what used to happen the first sync after coming home.
  const night = [
    {
      startISO: '2026-09-15T22:00:00.000Z',
      endISO: '2026-09-16T06:00:00.000Z',
      value: SLEEP_VALUE.asleepCore,
      provenance: {
        bundleId: 'com.apple.health.ABC',
        productType: 'Watch6,1',
        sourceName: 'Watch',
      },
    },
  ];
  const lived = sleepDailyRows(night, returned).find((r) => r.metricType === 'sleep_duration_min');
  eq('the London night keeps its London wake day', lived.date, '2026-09-16');
  eq('… and its bucket key with it', lived.sourceRawId, 'hk:sleep_duration_min:2026-09-16');
  const reread = sleepDailyRows(night, () => UTC_MINUS_8).find(
    (r) => r.metricType === 'sleep_duration_min'
  );
  eq('re-read in the home zone it would have moved a day earlier', reread.date, '2026-09-15');

  // PRE-SEAM SAMPLES SURVIVE BOTH CASES — the one-row case (only the outbound
  // leg recorded, the user still abroad) and the two-row one.
  const morningLA = '2026-09-10T15:00:00.000Z'; // 08:00 on the 10th in Los Angeles
  eq(
    'with only the outbound row, a pre-departure sample keeps its day',
    quantityDailyRows(HRV_SPEC, [hrvSample(morningLA)], outboundOnly)[0].date,
    '2026-09-10'
  );
  eq(
    '… and still does once the return is recorded',
    quantityDailyRows(HRV_SPEC, [hrvSample(morningLA)], returned)[0].date,
    '2026-09-10'
  );
  eq(
    'an empty table buckets exactly as it always did',
    quantityDailyRows(HRV_SPEC, [hrvSample(morningLA)], offsetHistory(freshDb().db))[0].date,
    localDayOf(morningLA)
  );

  // THE SEAM DAY'S BOUNDS SPAN ITS REAL LENGTH. The outbound is nine hours east,
  // so the 12th is a 15-hour day: it starts under −480 and ends under +60.
  const NOW = new Date('2026-09-22T18:00:00.000Z');
  const windows = syncDayWindows(NOW, 14, returned);
  const seamDay = windows.find((w) => w.date === '2026-09-12');
  eq('the seam day is 15 hours long, start to end', (seamDay.end - seamDay.start) / 3_600_000, 15);
  const abroad = windows.find((w) => w.date === '2026-09-15');
  eq('an ordinary day abroad is 24', (abroad.end - abroad.start) / 3_600_000, 24);
  eq('… and begins at London midnight', abroad.start.toISOString(), '2026-09-14T23:00:00.000Z');
  const home = windows.find((w) => w.date === '2026-09-22');
  eq('a day after the latest row is 24 too', (home.end - home.start) / 3_600_000, 24);

  // THE NOON LEAD-IN IS UNDER THE FIRST DAY'S OWN OFFSET, so a date-line hop
  // cannot shift the cushion out from under the night it exists to cover.
  // The window's first day is the 9th, so the lead-in day is the 8th — a day
  // BEFORE the outbound row, which the step function answers with that row's
  // `from_offset_min`. So the cushion is 12:00 where that day was actually
  // lived, not 12:00 where the phone is standing now.
  const span = sampleQuerySpan(NOW, 14, returned);
  eq(
    'the lead-in is noon of the day before the window',
    span.start.toISOString(),
    '2026-09-08T20:00:00.000Z'
  );
  eq(
    '… taken in the zone that day was lived in',
    localDayOf(span.start.toISOString(), UTC_MINUS_8),
    '2026-09-08'
  );
  eq(
    '… and it really is noon there',
    new Date(span.start.getTime() + UTC_MINUS_8 * 60_000).getUTCHours(),
    12
  );
}

// ---------------------------------------------------------------------------
console.log('\n20. the one-time reach back, and when it is empty');
{
  const NOW = new Date(2026, 8, 22, 12, 0);
  const synced = {
    lastSyncedAt: '2026-09-21T12:00:00.000Z',
    firstSyncedAt: '2026-06-01T12:00:00.000Z',
  };

  // NO ROWS, NO WIDENING. This is what makes shipping the offset-aware bucketing
  // in the same binary as 0053 a no-op on first launch: with an empty table the
  // step function is null everywhere and the pass is identical to the one before
  // it. The risk moment is the first sync after the first observed TRIP.
  const { db: quiet } = freshDb();
  eq(
    'with no rows the window is the ordinary steady-state one',
    rebucketWindowDays(quiet, { ...synced, rebucketedAt: null }, NOW),
    SYNC_WINDOW_DAYS
  );

  // ROWS PRESENT: the window reaches the oldest row's own day and no further.
  const { db } = freshDb();
  seedSeam(db, { day: '2026-09-12', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  seedSeam(db, { day: '2026-09-21', from: LONDON_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
  eq(
    'the reach covers 2026-09-12 … 2026-09-22 inclusive',
    rebucketWindowDays(db, { ...synced, rebucketedAt: null }, NOW),
    SYNC_WINDOW_DAYS // 11 days is shorter than the steady-state window, which wins
  );

  const { db: old } = freshDb();
  seedSeam(old, { day: '2026-07-01', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  eq(
    'an older row widens the window to reach it',
    rebucketWindowDays(old, { ...synced, rebucketedAt: null }, NOW),
    84
  );

  const { db: ancient } = freshDb();
  seedSeam(ancient, { day: '2025-01-01', from: UTC_MINUS_8, to: LONDON_SUMMER, pair: PAIR_LONDON });
  eq(
    'and it is capped at the 90-day backfill, never a year',
    rebucketWindowDays(ancient, { ...synced, rebucketedAt: null }, NOW),
    FIRST_SYNC_DAYS
  );

  // ONCE. A stamped cursor means the reach is spent.
  eq(
    'a stamped cursor never widens again',
    rebucketWindowDays(ancient, { ...synced, rebucketedAt: '2026-09-22T00:00:00.000Z' }, NOW),
    SYNC_WINDOW_DAYS
  );

  // THE PASS OBSERVES BEFORE IT WINDOWS. Asserted as a property of the ordering
  // in the source, not of a subscription: a run that windowed first would send
  // the whole fortnight to the live getters and re-bucket it under the new zone.
  const src = readFileSync(new URL('../src/lib/health/sync.ts', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('export async function syncHealthData'));
  const observedAt = body.indexOf('observeTimezone(db, now)');
  const historyAt = body.indexOf('offsetHistory(db)');
  const windowedAt = body.indexOf('syncDayWindows(now');
  observedAt > 0 && observedAt < historyAt && historyAt < windowedAt
    ? ok('the pass observes, then reads the history, then windows — in that order')
    : bad('ordering', JSON.stringify({ observedAt, historyAt, windowedAt }));
}

// ---------------------------------------------------------------------------
console.log('\n24. the Coach’s nudges ride the same two seam behaviours (0064)');
{
  // A nudge is stored as a logical day plus a wall clock, never as an instant,
  // so the resync after a landing rebuilds its moment where the body now is —
  // exactly as §17 does for a reminder. Exercised over the injected `now`, for
  // the reason §17 gives.
  const scheduleOf = async (db, now) => {
    const scheduled = [];
    await syncReminderNotifications(db, now, {
      available: () => true,
      cancelAll: async () => scheduled.splice(0, scheduled.length),
      ensurePermission: async () => true,
      schedule: async (request) => {
        scheduled.push(request);
      },
    });
    return scheduled.filter((request) => request.content.data?.kind === 'nudge');
  };
  const planAt = (db, text, now) => applyNudgeReply(db, parseNudgeReply(text), now, '00:00');

  // WESTBOUND: the clock rolled back to 13:00, and 21:00 is still ahead. The
  // rebuilt schedule carries it once, for 21:00 local.
  {
    const { db } = freshDb();
    planAt(db, 'NUDGE 2026-09-12 21:00 Lights out soon.', new Date(2026, 8, 12, 9, 0));
    const scheduled = await scheduleOf(db, new Date(2026, 8, 12, 13, 0));
    eq('westbound: the nudge is on the rebuilt schedule once', scheduled.length, 1);
    const when = scheduled[0]?.trigger.date;
    when?.getHours() === 21 && when?.getMinutes() === 0 && when?.getDate() === 12
      ? ok('… re-anchored to 21:00 local, where the body is standing')
      : bad('westbound nudge anchor', String(when));
  }

  // EASTBOUND: the landing moved the clock past 07:00. The nudge's moment has
  // gone, so it is DROPPED rather than moved — ARC never picks a new moment the
  // model did not choose — and the row is left as it was, never cancelled.
  {
    const { db } = freshDb();
    const out = planAt(db, 'NUDGE 2026-09-12 07:00 Walk before work.', new Date(2026, 8, 12, 5, 0));
    const id = out.added[0]?.id;
    const scheduled = await scheduleOf(db, new Date(2026, 8, 12, 9, 0));
    eq('eastbound: a nudge whose moment has passed is not scheduled', scheduled.length, 0);
    eq(
      '… and is not listed as coming',
      upcomingNudges(db, new Date(2026, 8, 12, 9, 0), '00:00').length,
      0
    );
    eq('… and its row is left alone, not cancelled', id && getNudge(db, id)?.status, 'pending');
  }
}

// ===========================================================================
// ROUND 4 — T1 to T4 (2026-12-11). The rows are seeded, so nothing below reads
// the host's zone; the one Intl read (homeForZone) names its zone explicitly.
// ===========================================================================

const NZ_SUMMER = 780; // Pacific/Auckland in January (its DST)
const NZ_WINTER = 720; // …and in July
const PAIR_NZ = [NZ_SUMMER, NZ_WINTER];

// ---------------------------------------------------------------------------
console.log('\n25. T1: Home follows the phone — no forward clamp on the header or the mission');
{
  const ROOT = new URL('..', import.meta.url);
  for (const rel of ['src/hooks/use-logical-today.ts', 'src/hooks/use-today-mission.ts']) {
    const code = readFileSync(new URL(rel, ROOT), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
      .join('\n');
    !code.includes('forwardCursor(')
      ? ok(`${rel} reads todayISODate() as it is, in either direction`)
      : bad(`${rel} still clamps the day forward`);
  }
  // The run-once cursors keep the clamp: they answer "has this run", not "what day is it".
  for (const rel of ['src/lib/ai/pass-schedule.ts', 'src/lib/ai/weekly-review.ts']) {
    readFileSync(new URL(rel, ROOT), 'utf8').includes('forwardCursor(')
      ? ok(`${rel} keeps its forward-only run cursor`)
      : bad(`${rel} lost its run cursor guard`);
  }
}

// ---------------------------------------------------------------------------
console.log('\n26. T2: pacing is withheld on the day the change arrived in, and only there');
{
  const { db } = freshDb();
  // Auckland → Los Angeles over the boundary: the from day (Auckland's 12th) is
  // behind him, the to day (LA's 11th) is the one being lived.
  seedSeam(db, {
    day: '2026-12-11',
    fromDay: '2026-12-12',
    toDay: '2026-12-11',
    from: NZ_SUMMER,
    to: UTC_MINUS_8,
    pair: PAIR_LA,
  });
  eq('the day being lived loses its pace', isPacingWithheldDay(db, '2026-12-11'), true);
  eq('the day that was left keeps it', isPacingWithheldDay(db, '2026-12-12'), false);
  eq('… though both are still marked seam days', isTimezoneChangedDay(db, '2026-12-12'), true);
  eq(
    '… and both are excused and out of the baselines',
    timezoneChangedDaysIn(db, '2026-12-10', '2026-12-13').size,
    2
  );

  // End to end through Home's nutrition pillar. Instants built from local parts.
  setNutritionTargets(db, { effective_date: '2026-12-01', kcal: 2300, protein_g: 180 });
  logMeal(db, { date: '2026-12-12', time: '20:00', name: 'Dinner', kcal: 3220, protein_g: 180 });
  logMeal(db, { date: '2026-12-11', time: '20:00', name: 'Dinner', kcal: 3220, protein_g: 180 });
  const left = deriveReadiness(db, '2026-12-12', { now: new Date(2026, 11, 12, 21, 0) });
  eq(
    'Home grades the day that was left',
    left.pillars.find((p) => p.label === 'Nutrition').level,
    'poor'
  );
  const lived = deriveReadiness(db, '2026-12-11', { now: new Date(2026, 11, 11, 21, 0) });
  eq(
    '… and withholds the grade on the day being lived',
    lived.pillars.find((p) => p.label === 'Nutrition').level,
    'unknown'
  );
}

// ---------------------------------------------------------------------------
console.log('\n27. T3: under three hours of shift is noted only');
{
  eq('the floor is three hours', NOTED_ONLY_SHIFT_MIN, 180);
  eq('two hours is under it', isActionableShift(UTC_MINUS_8, UTC_MINUS_8 + 120), false);
  eq('three hours is on it', isActionableShift(UTC_MINUS_8, UTC_MINUS_8 + 180), true);
  eq('direction does not matter', isActionableShift(UTC_MINUS_8 + 180, UTC_MINUS_8), true);

  const { db } = freshDb();
  // Two hours east of Los Angeles winter.
  const DAY = '2026-03-10';
  seedSeam(db, { day: DAY, from: UTC_MINUS_8, to: -360, pair: [-360, -300] });
  eq('no pacing withheld', isPacingWithheldDay(db, DAY), false);
  eq('not a marked day for the excuses and baselines', isTimezoneChangedDay(db, DAY), false);
  eq('… nothing in the window', timezoneChangedDaysIn(db, '2026-03-01', '2026-03-31').size, 0);
  eq('no trip', allTrips(db, '2026-03-30').length, 0);
  eq('no away days', awayDaysIn(db, '2026-03-01', '2026-03-30').size, 0);
  eq(
    'but the record still says it',
    timezoneNotesIn(db, DAY, DAY).get(DAY),
    'Timezone changed (UTC−8 → UTC−6)'
  );
  eq(
    '… and so does Home, on the day',
    timezoneHomeLine(db, DAY),
    'Timezone changed (UTC−8 → UTC−6). Today is 22 hours long.'
  );
  eq(
    'it does not wake the Coach',
    currentSignals(db, new Date(2026, 2, 10, 13, 0)).filter((id) => id.startsWith('timezone'))
      .length,
    0
  );
  const context = buildTurnContext(db, new Date(2026, 2, 10, 9, 0));
  const line = context.split('\n').find((l) => l.startsWith('Timezone:'));
  line && !line.includes('excluded from baselines')
    ? ok('the Coach is told, without a baseline clause that is no longer true')
    : bad('small-shift Coach line', String(line));

  // Excused rows: a small shift forgives nothing.
  const log = getOrCreateDailyLog(db, DAY);
  insertMissionItem(db, log.id, 'habit', {
    id: '',
    title: 'Zone 2',
    status: 'skipped',
    category: 'Routine',
  });
  const point = missionDailySeries(db, 14, '2026-03-15').find((p) => p.date === DAY);
  eq('its skip is still a skip', point.excused, 0);
}

// ---------------------------------------------------------------------------
console.log('\n28. T4: two homes, and arriving at either is coming home');
{
  // homeForZone asks Intl about a NAMED zone, so it answers the same under any TZ.
  const auckland = homeForZone('Pacific/Auckland', 2026);
  const losAngeles = homeForZone('America/Los_Angeles', 2026);
  auckland && auckland.janOffsetMin === NZ_SUMMER && auckland.julOffsetMin === NZ_WINTER
    ? ok('Pacific/Auckland measures {+780, +720}')
    : bad('Auckland offsets', JSON.stringify(auckland));
  losAngeles && losAngeles.janOffsetMin === UTC_MINUS_8 && losAngeles.julOffsetMin === UTC_MINUS_7
    ? ok('America/Los_Angeles measures {−480, −420}')
    : bad('LA offsets', JSON.stringify(losAngeles));
  eq('an unknown zone measures nothing', homeForZone('Nowhere/Atlantis', 2026), null);
  eq(
    'the picker finds by city, underscore read as a space',
    matchZones(['America/Los_Angeles', 'Europe/London'], 'los ang')[0],
    'America/Los_Angeles'
  );
  eq('an empty search lists nothing', matchZones(['Europe/London'], '').length, 0);

  // Stored as offsets, normalised.
  const { db } = freshDb();
  eq('no homes by default', getTimezoneHomes(db).length, 0);
  setTimezoneHomes(db, [
    auckland,
    losAngeles,
    { zone: 'Europe/London', janOffsetMin: 0, julOffsetMin: 60 },
  ]);
  eq('at most two are kept', getTimezoneHomes(db).length, 2);
  eq('… and survive a read', getTimezoneHomes(db)[1].zone, 'America/Los_Angeles');
  eq('junk reads as none', normalizeHomes([{ zone: 'X', janOffsetMin: 'a' }, null, 5]).length, 0);
  eq('a duplicate zone is dropped', normalizeHomes([auckland, auckland]).length, 1);
  setTimezoneCursor(db, UTC_MINUS_8);
  eq('the cursor and the homes share a section without clobbering', getTimezoneHomes(db).length, 2);

  // The pair match: LA's pair is LA; Phoenix sharing −420 is not.
  eq(
    'a row with LA’s pair arrives at LA',
    arrivesAtHome(
      { to_offset_min: -420, zone_jan_offset_min: -480, zone_jul_offset_min: -420 },
      losAngeles
    ),
    true
  );
  eq(
    'Phoenix in summer is not LA',
    arrivesAtHome(
      { to_offset_min: -420, zone_jan_offset_min: -420, zone_jul_offset_min: -420 },
      losAngeles
    ),
    false
  );
  eq(
    'a 0053 row with no pair matches on its offset',
    arrivesAtHome(
      { to_offset_min: 780, zone_jan_offset_min: null, zone_jul_offset_min: null },
      auckland
    ),
    true
  );

  // Auckland → LA: a seam, then ordinary days. Then LA → Auckland: the same.
  const nzToLa = seedSeam(db, {
    day: '2026-12-01',
    from: NZ_SUMMER,
    to: UTC_MINUS_8,
    pair: PAIR_LA,
  });
  eq('the flight to his other home opens no trip', allTrips(db, '2026-12-20').length, 0);
  eq('… no away days', awayDaysIn(db, '2026-12-01', '2026-12-20').size, 0);
  eq('… but the flight day is still handled', isTimezoneChangedDay(db, '2026-12-01'), true);
  eq('… and its pace withheld', isPacingWithheldDay(db, '2026-12-01'), true);
  eq(
    'the Coach can see it landed home',
    arrivedAtHome(db, db.get('SELECT * FROM timezone_changes WHERE id = ?', [nzToLa])),
    true
  );
  seedSeam(db, { day: '2026-12-21', from: UTC_MINUS_8, to: NZ_SUMMER, pair: PAIR_NZ });
  eq('and the flight back opens none either', allTrips(db, '2027-01-10').length, 0);

  // A trip from one home that comes back to the OTHER is closed by it.
  const { db: trip } = freshDb();
  setTimezoneHomes(trip, [auckland, losAngeles]);
  seedSeam(trip, { day: '2027-02-01', from: NZ_SUMMER, to: 540, pair: [540, 540] }); // Tokyo
  seedSeam(trip, { day: '2027-02-08', from: 540, to: UTC_MINUS_8, pair: PAIR_LA });
  const trips = allTrips(trip, '2027-02-28');
  eq('Auckland → Tokyo is a trip', trips.length, 1);
  eq('… closed by landing in LA, his other home', trips[0].closedBy, 'return');
  eq('… with six away days in Tokyo', trips[0].awayDays.length, 6);

  // Without the homes, the same flight was a three-week trip.
  const { db: before } = freshDb();
  seedSeam(before, { day: '2026-12-01', from: NZ_SUMMER, to: UTC_MINUS_8, pair: PAIR_LA });
  eq('control: with no homes named it is still a trip', allTrips(before, '2026-12-20').length, 1);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
