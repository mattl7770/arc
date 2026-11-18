/**
 * Headless test of the rule-based training engine (docs/exercise-subapp.md §4):
 * the PURE modules (e1rm, freshness, progression, recommend) and the DB-backed
 * analytics/compose reads (training-stats, training-recommend). Real SQLite via
 * node:sqlite; op-sqlite never loaded. Mirrors db/nutrition.test.mjs. Run:
 * npm run db:test.
 */
import { DatabaseSync } from 'node:sqlite';

import { migrate } from '../src/lib/db/migrate.ts';
import { MIGRATIONS } from '../src/lib/db/migrations.generated.ts';
import {
  getWorkoutDetail,
  listRecentSessions,
  logWorkout,
  replaceWorkout,
  weekSummary,
} from '../src/lib/db/repositories/exercise.ts';
import { sessionDetail } from '../src/lib/exercise/format.ts';
import { createRoutine } from '../src/lib/db/repositories/routines.ts';
import {
  e1rmSeries,
  exerciseSessionTops,
  exerciseSessionTopsFrom,
  lastSessionSets,
  liveAdvanceLines,
  overloadMarkFrom,
  personalRecords,
  recentMuscleLoads,
  trainedExercises,
  weeklyMuscleSets,
  workingSets,
} from '../src/lib/db/repositories/training-stats.ts';
import {
  archiveExercise,
  createCustomExercise,
  getExercise,
  setExerciseLoadBasis,
} from '../src/lib/db/repositories/exercise-catalog.ts';
import {
  advancedSessionIds,
  advanceParts,
  candidateFromTyped,
  defaultTrendMetric,
  defaultTrendRange,
  directionOf,
  e1rmRecordOf,
  inTrendRange,
  liveAdvanceOf,
  overloadLineParts,
  overloadMarkOf,
  phraseText,
  primaryTrendMetric,
  rangeTrendOf,
  rangeTrendPhrase,
  rangeTrendPhraseParts,
  recordCellsFor,
  recordKindsFor,
  recordsBeaten,
  repMaxEmptyNote,
  repMaxesFrom,
  sessionSeriesFrom,
  TREND_RANGES,
  TREND_SESSION_LIMIT,
  trendEmptyNote,
  trendExtent,
  trendHeadline,
  trendMetricsFor,
  trendOf,
  trendPhrase,
  trendPhraseParts,
  trendRangeEmptyNote,
  trendRangeStart,
  trendToken,
  trendView,
} from '../src/lib/exercise/records.ts';
import { measuredSetLine } from '../src/lib/exercise/format.ts';
import { setTargetOf, targetFigure } from '../src/lib/exercise/set-hints.ts';
import { DEFAULT_UNIT_PREFERENCES } from '../src/lib/user/types.ts';
import {
  buildRecommendation,
  progressionFor,
} from '../src/lib/db/repositories/training-recommend.ts';
import { upsertWearableRows } from '../src/lib/db/repositories/wearables.ts';
import {
  ingestedMuscleLoads,
  linkIngestedWorkout,
  muscleLoadsForFreshness,
  pairIngestedWorkouts,
  pendingIngestedStrength,
} from '../src/lib/db/repositories/workout-ingest.ts';
import { shiftISODate, todayISODate } from '../src/lib/db/date.ts';
import { activityLoad } from '../src/lib/exercise/activity-load.ts';
import {
  countsForE1rm,
  e1rmForSet,
  effectiveReps,
  weightForReps,
} from '../src/lib/exercise/e1rm.ts';
import {
  freshnessFromFatigue,
  meanFreshness,
  muscleFreshness,
} from '../src/lib/exercise/freshness.ts';
import {
  advanceRule,
  blockStart,
  isStalled,
  sessionAdvanced,
  sinceBestOf,
  suggestProgression,
} from '../src/lib/exercise/progression.ts';
import { recommendToday } from '../src/lib/exercise/recommend.ts';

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
const near = (a, b, eps = 0.5) => typeof a === 'number' && Math.abs(a - b) < eps;

function makeDb(raw) {
  return {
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
}

function freshDb() {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  const db = makeDb(raw);
  migrate(
    {
      exec: (sql) => raw.exec(sql),
      getUserVersion: () => raw.prepare('PRAGMA user_version').get().user_version,
      setUserVersion: (n) => raw.exec(`PRAGMA user_version = ${n}`),
      transaction: db.transaction,
    },
    MIGRATIONS
  );
  return { raw, db };
}

// Fixed "now" so freshness decay + week math are deterministic.
// Sunday 26 July, 11:00 on the LOCAL clock — from local parts, not a UTC
// literal, because the week math is a Monday-start local week: '…T18:00Z' is
// Sunday only west of UTC−6 and Monday morning in Auckland.
const NOW = new Date(2026, 6, 26, 11, 0, 0);
/**
 * Log a session whose created_at we control (freshness keys on created_at).
 * `away` (0055) is additive and defaults to undefined, i.e. home — which is
 * what every existing caller below means and what every workout meant before
 * the column existed.
 */
function logAt(db, raw, whenIso, date, name, kind, sets, away) {
  const id = logWorkout(db, { date, name, kind, ...(away ? { away: true } : {}) }, sets);
  raw.prepare('UPDATE workouts SET created_at = ? WHERE id = ?').run(whenIso, id);
  return id;
}
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

// ---------------------------------------------------------------------------
console.log('1. e1RM: Epley over reps + RIR, with the near-failure filter');
{
  // Epley at 5 reps, no RPE: 100 * (1 + 5/30) = 116.67
  near(e1rmForSet(100, 5, null, 'normal'), 116.67)
    ? ok('e1RM(100kg × 5) = 116.7 (Epley, RIR 0)')
    : bad('epley 5', e1rmForSet(100, 5, null, 'normal'));
  // RPE 8 at 3 reps → n = 3 + 2 = 5 → same as 5 straight reps
  near(e1rmForSet(100, 3, 8, 'normal'), e1rmForSet(100, 5, null, 'normal'))
    ? ok('RPE 8 × 3 reps ≡ 5 reps to failure (reps + RIR collapse)')
    : bad('rpe collapse');
  effectiveReps(3, 8) === 5 ? ok('effectiveReps(3 reps, RPE 8) = 5') : bad('effReps');
  // filters
  !countsForE1rm(100, 15, null, 'normal')
    ? ok('a 15-rep set is filtered (> rep cap)')
    : bad('rep cap');
  !countsForE1rm(100, 5, null, 'warmup') ? ok('a warmup set is filtered') : bad('warmup filter');
  !countsForE1rm(100, 5, 5, 'normal')
    ? ok('RPE 5 (RIR 5) set is filtered (too submaximal)')
    : bad('rir filter');
  e1rmForSet(null, 5, null, 'normal') === null
    ? ok('a bodyweight (null load) set → null e1RM')
    : bad('null load');
  // inverse
  near(weightForReps(120, 5, 2), 120 / (1 + 7 / 30))
    ? ok('weightForReps inverts Epley (target reps at target RIR)')
    : bad('inverse');
}

// ---------------------------------------------------------------------------
console.log('2. freshness: fresh when rested, depleted right after, decays back');
{
  const loads = [
    // 5 hard primary chest sets, just now
    ...Array.from({ length: 5 }, () => ({
      muscle: 'chest',
      roleWeight: 1,
      reps: 8,
      rpe: 8,
      weightKg: 80,
      setType: 'normal',
      whenIso: hoursAgo(0.1),
    })),
  ];
  const ledger = muscleFreshness(loads, NOW);
  const chest = ledger.find((m) => m.muscle === 'chest');
  // 5 fractional sets → 100·e^(−5/8) = 54. Under the retired linear ramp this
  // read 38/"fatigued"; the exponential says a five-set chest session is an
  // ordinary session, not a wipeout, and reserves the bottom of the scale for
  // the sessions that earn it (see §5b).
  chest.freshness === 54 && chest.state === 'recovering'
    ? ok('5 hard chest sets just now → chest reads 54 / recovering')
    : bad('chest fresh now', JSON.stringify(chest));
  ledger.find((m) => m.muscle === 'quads').freshness === 100
    ? ok('an untrained muscle reads 100 / fresh')
    : bad('untrained');
  ledger.length === 16
    ? ok('ledger has all 16 muscles in order')
    : bad('ledger size', ledger.length);
  // same load 96h ago → chest recovered (72h muscle, τ=24h → ~2% left)
  const old = loads.map((l) => ({ ...l, whenIso: hoursAgo(96) }));
  const recovered = muscleFreshness(old, NOW).find((m) => m.muscle === 'chest');
  recovered.freshness >= 80 && recovered.state === 'fresh'
    ? ok('same volume 96h ago → chest recovered to fresh (decay)')
    : bad('decay', JSON.stringify(recovered));
  // secondary counts half
  const sec = muscleFreshness(
    [
      {
        muscle: 'triceps',
        roleWeight: 0.5,
        reps: 8,
        rpe: 8,
        weightKg: 40,
        setType: 'normal',
        whenIso: hoursAgo(0.1),
      },
    ],
    NOW
  ).find((m) => m.muscle === 'triceps');
  const prim = muscleFreshness(
    [
      {
        muscle: 'triceps',
        roleWeight: 1,
        reps: 8,
        rpe: 8,
        weightKg: 40,
        setType: 'normal',
        whenIso: hoursAgo(0.1),
      },
    ],
    NOW
  ).find((m) => m.muscle === 'triceps');
  sec.freshness > prim.freshness
    ? ok('a secondary (0.5) fatigues less than a primary (1.0) — fractional counting')
    : bad('fractional', `${sec.freshness} vs ${prim.freshness}`);
  // warmups ignored
  muscleFreshness(
    [
      {
        muscle: 'chest',
        roleWeight: 1,
        reps: 5,
        rpe: null,
        weightKg: 40,
        setType: 'warmup',
        whenIso: hoursAgo(0.1),
      },
    ],
    NOW
  ).find((m) => m.muscle === 'chest').freshness === 100
    ? ok('warmup sets do not deplete freshness')
    : bad('warmup freshness');
  meanFreshness(ledger, ['chest', 'quads']) === Math.round((chest.freshness + 100) / 2)
    ? ok('meanFreshness averages the named muscles')
    : bad('meanFreshness');
}

// ---------------------------------------------------------------------------
console.log('3. progression: double progression, stall → deload, cold start');
{
  const range = { low: 5, high: 8 };
  const inc = 2.5;
  // hit top of range with a rep in reserve → add load, reset reps
  const prog = suggestProgression({
    sessions: [{ date: '2026-07-20', weightKg: 100, reps: 8, rpe: 8 }],
    repRange: range,
    incrementKg: inc,
  });
  prog.kind === 'progress' && near(prog.targetWeightKg, 102.5) && prog.targetReps === 5
    ? ok('top of range at RIR≥1 → progress (+increment, reset to bottom)')
    : bad('progress', JSON.stringify(prog));
  // mid-range → hold, chase a rep
  const hold = suggestProgression({
    sessions: [{ date: '2026-07-20', weightKg: 100, reps: 6, rpe: 9 }],
    repRange: range,
    incrementKg: inc,
  });
  hold.kind === 'hold' && near(hold.targetWeightKg, 100) && hold.targetReps === 7
    ? ok('mid-range → hold the load, add a rep')
    : bad('hold', JSON.stringify(hold));
  // 3 stalled sessions, no strength gain, below top → deload
  const deload = suggestProgression({
    sessions: [
      { date: '2026-07-10', weightKg: 100, reps: 6, rpe: 9 },
      { date: '2026-07-13', weightKg: 100, reps: 6, rpe: 9 },
      { date: '2026-07-16', weightKg: 100, reps: 6, rpe: 9 },
    ],
    repRange: range,
    incrementKg: inc,
  });
  deload.kind === 'deload' && near(deload.targetWeightKg, 90)
    ? ok('3 sessions with no gain, below top → deload ~10%')
    : bad('deload', JSON.stringify(deload));
  // no history → find weight
  const cold = suggestProgression({ sessions: [], repRange: range, incrementKg: inc });
  cold.kind === 'find_weight' && cold.targetWeightKg === null && cold.targetReps === 5
    ? ok('no loaded history → find_weight at the bottom of the range')
    : bad('cold start', JSON.stringify(cold));
}

// ---------------------------------------------------------------------------
console.log('4. training-stats: PRs, e1RM series, session tops, prefill, muscle loads');
{
  const { db, raw } = freshDb();
  // three bench sessions, progressing
  logAt(db, raw, hoursAgo(240), '2026-07-16', 'Upper A', 'strength', [
    { exercise: 'Bench', exerciseId: 'barbell-bench-press', reps: 5, weightKg: 100, rpe: 8 },
  ]);
  logAt(db, raw, hoursAgo(120), '2026-07-21', 'Upper A', 'strength', [
    { exercise: 'Bench', exerciseId: 'barbell-bench-press', reps: 5, weightKg: 102.5, rpe: 8 },
    { exercise: 'Bench', exerciseId: 'barbell-bench-press', reps: 4, weightKg: 102.5, rpe: 9 },
    // a warmup that must NOT count
    {
      exercise: 'Bench',
      exerciseId: 'barbell-bench-press',
      reps: 5,
      weightKg: 60,
      setType: 'warmup',
    },
  ]);
  logAt(db, raw, hoursAgo(10), '2026-07-26', 'Upper A', 'strength', [
    { exercise: 'Bench', exerciseId: 'barbell-bench-press', reps: 6, weightKg: 105, rpe: 8 },
  ]);

  const pr = personalRecords(db, 'barbell-bench-press');
  near(pr.maxWeightKg, 105) && near(pr.bestSetVolumeKg, 630)
    ? ok('PRs: heaviest load 105, best set volume 105×6=630')
    : bad('PR weight/volume', JSON.stringify(pr));
  near(pr.bestE1rmKg, 105 * (1 + 8 / 30))
    ? ok('PR: best e1RM from the 105×6 @RPE8 set')
    : bad('PR e1rm', pr.bestE1rmKg);

  const series = e1rmSeries(db, 'barbell-bench-press');
  series.length === 3 && series[0].date === '2026-07-16' && series[2].date === '2026-07-26'
    ? ok('e1RM series: one point per session date, oldest → newest')
    : bad('series', JSON.stringify(series));
  series[2].e1rm > series[0].e1rm
    ? ok('e1RM trends up across the three sessions')
    : bad('series trend');

  const tops = exerciseSessionTops(db, 'barbell-bench-press');
  tops.length === 3 && tops[0].date === '2026-07-16' && near(tops[2].weightKg, 105)
    ? ok('session tops: best working set per session, oldest → newest')
    : bad('tops', JSON.stringify(tops));

  const prev = lastSessionSets(db, 'barbell-bench-press');
  prev.length === 1 && near(prev[0].weightKg, 105) && prev[0].reps === 6
    ? ok('lastSessionSets returns the most recent session (warmup excluded)')
    : bad('prefill', JSON.stringify(prev));

  const loads = recentMuscleLoads(db, 14, NOW);
  const chestLoads = loads.filter((l) => l.muscle === 'chest');
  chestLoads.length > 0 &&
  chestLoads.every((l) => l.roleWeight === 1) &&
  !loads.some((l) => l.setType === 'warmup')
    ? ok('recentMuscleLoads maps sets→muscles (chest primary 1.0), excludes warmups')
    : bad('muscle loads', chestLoads.length);
  loads.some((l) => l.muscle === 'triceps' && l.roleWeight === 0.5)
    ? ok('bench also loads triceps as a secondary (0.5)')
    : bad('secondary load');
}

// ---------------------------------------------------------------------------
console.log('5. weeklyMuscleSets: fractional weekly volume per muscle');
{
  const { db, raw } = freshDb();
  logAt(db, raw, hoursAgo(10), '2026-07-22', 'Upper', 'strength', [
    { exercise: 'Bench', exerciseId: 'barbell-bench-press', reps: 8, weightKg: 80 },
    { exercise: 'Bench', exerciseId: 'barbell-bench-press', reps: 8, weightKg: 80 },
  ]);
  const vol = weeklyMuscleSets(db, NOW);
  const chest = vol.find((v) => v.muscle === 'chest');
  const tri = vol.find((v) => v.muscle === 'triceps');
  chest.sets === 2 && tri.sets === 1
    ? ok('2 bench sets → chest 2.0 (primary), triceps 1.0 (2 × 0.5 secondary)')
    : bad('weekly volume', JSON.stringify({ chest, tri }));
}

// ---------------------------------------------------------------------------
// The calibration IS the specification. The owner's 2026-08-14 report — "I just
// did a whole back day and it only hit related muscles down to 80%, they should
// have gone to like 20 or 30" — is the reason this block exists: three real
// sessions, logged the way the app logs them, pinned to the bands they should
// read. Retuning FRESH_SCALE or the shape of freshnessFromFatigue moves these
// numbers, and that is the point — you have to come here and say so.
console.log('5b. freshness calibration: a hard back day, an accessory day, one set');
{
  const { db, raw } = freshDb();
  const sets = (exerciseId, name, n) =>
    Array.from({ length: n }, () => ({ exercise: name, exerciseId, reps: 9, weightKg: 60 }));

  // A whole back day: 17 working sets over five movements. Nothing exotic —
  // this is what the seeded catalog's back exercises look like in a real log.
  const backDay = [
    ...sets('lat-pulldown', 'Lat Pulldown', 4),
    ...sets('pull-up', 'Pull-Up', 3),
    ...sets('barbell-row', 'Barbell Row', 4),
    ...sets('seated-cable-row', 'Seated Cable Row', 3),
    ...sets('face-pull', 'Face Pull', 3),
  ];
  logAt(db, raw, hoursAgo(0.5), '2026-07-26', 'Back', 'strength', backDay);
  const back = muscleFreshness(recentMuscleLoads(db, 14, NOW), NOW);
  const f = (m) => back.find((e) => e.muscle === m).freshness;

  f('lats') >= 20 && f('lats') <= 40
    ? ok(`hard back day → lats ${f('lats')} (owner's 20-40 band)`)
    : bad('back day lats', f('lats'));
  f('upper_back') >= 15 && f('upper_back') <= 40
    ? ok(`hard back day → upper back ${f('upper_back')}`)
    : bad('back day upper_back', f('upper_back'));
  // Synergists take real load but must not read as though they were the focus.
  f('biceps') > f('lats') && f('biceps') <= 60 && f('rear_delts') <= 60
    ? ok(`its synergists land mid-scale — biceps ${f('biceps')}, rear delts ${f('rear_delts')}`)
    : bad('synergists', JSON.stringify({ b: f('biceps'), r: f('rear_delts') }));
  // Nothing clips. The retired linear model printed 0 for lats AND upper back
  // AND biceps here, which is three muscles wearing one number.
  new Set([f('lats'), f('upper_back'), f('biceps')]).size === 3
    ? ok('three different volumes read as three different numbers — no clipping at zero')
    : bad('clipped', JSON.stringify([f('lats'), f('upper_back'), f('biceps')]));

  // A light accessory day: three sets of lateral raises and nothing else.
  const { db: db2, raw: raw2 } = freshDb();
  logAt(
    db2,
    raw2,
    hoursAgo(0.5),
    '2026-07-26',
    'Accessories',
    'strength',
    sets('lateral-raise', 'Lateral Raise', 3)
  );
  const acc = muscleFreshness(recentMuscleLoads(db2, 14, NOW), NOW).find(
    (e) => e.muscle === 'side_delts'
  );
  acc.freshness >= 60 && acc.freshness <= 80
    ? ok(`light accessory day (3 sets) → side delts ${acc.freshness}, dented not spent`)
    : bad('accessory day', JSON.stringify(acc));

  // One set. The floor of the model has to stay quiet, or every reading below
  // it is noise: a single set is a dent, and the muscle is still fresh.
  const { db: db3, raw: raw3 } = freshDb();
  logAt(db3, raw3, hoursAgo(0.5), '2026-07-26', 'One', 'strength', sets('barbell-curl', 'Curl', 1));
  const one = muscleFreshness(recentMuscleLoads(db3, 14, NOW), NOW).find(
    (e) => e.muscle === 'biceps'
  );
  one.freshness >= 85 && one.freshness <= 90 && one.state === 'fresh'
    ? ok(`a single hard set → ${one.freshness} / fresh (a dent, not an annihilation)`)
    : bad('single set', JSON.stringify(one));

  // Monotone and unclipped over the whole realistic range — the property the
  // `min(1, F/8)` clamp broke.
  const curve = [1, 2, 4, 8, 12, 16, 24, 32].map((n) => freshnessFromFatigue(n));
  curve.every((v, i) => i === 0 || v < curve[i - 1]) && curve[curve.length - 1] > 0
    ? ok(`freshness is strictly monotone in volume and never reaches 0: ${curve.join(' → ')}`)
    : bad('curve', curve.join(','));
}

// ---------------------------------------------------------------------------
// B1 / 0046. Before this, a run could not record its duration at all; now it
// can, and treating a 45-minute run as ONE set of quads would tell the recovery
// model that almost nothing happened — and offer a leg day the morning after a
// long run. The number below is the calibration, and this section IS the
// specification: retune ENDURANCE_MINUTES_PER_SET and this is what moves.
console.log('5c. freshness calibration: endurance work is dosed by the clock, not by the set');
{
  const run = (durationSec, rpe = null) => [
    { exercise: 'Treadmill Run', exerciseId: 'treadmill-run', durationSec, distanceM: 8000, rpe },
  ];
  const legs = (db, raw, sets) => {
    logAt(db, raw, hoursAgo(0), '2026-07-26', 'Run', 'cardio', sets);
    const ledger = muscleFreshness(recentMuscleLoads(db, 14, NOW), NOW);
    return (m) => ledger.find((e) => e.muscle === m).freshness;
  };

  // THE ANCHOR. 45 minutes, no RPE: 4.5 effort units on the primary (quads),
  // 2.25 on the secondaries at role weight 0.5.
  {
    const { db, raw } = freshDb();
    const f = legs(db, raw, run(45 * 60));
    f('quads') === 57
      ? ok('a 45-minute run reads quads 57 — recovering, about a third of a leg day')
      : bad('45-min run quads', f('quads'));
    f('calves') === 75 && f('hamstrings') === 75 && f('glutes') === 75
      ? ok('…and its secondaries 75 — a real dent, not a session')
      : bad('45-min run secondaries', JSON.stringify([f('calves'), f('hamstrings'), f('glutes')]));
    f('chest') === 100 && f('biceps') === 100
      ? ok('…and nothing it does not work')
      : bad('run leaked to the upper body');
  }

  // The same run logged as one set with NO duration is the pre-0046 reading:
  // one working set. It has to stay that, because a distance-only import still
  // happened and reading it as free would be the worse error.
  {
    const { db, raw } = freshDb();
    const f = legs(db, raw, [
      { exercise: 'Treadmill Run', exerciseId: 'treadmill-run', distanceM: 8000 },
    ]);
    f('quads') === 88
      ? ok('a run with no duration falls back to one working set (quads 88), not to zero')
      : bad('duration-less run', f('quads'));
  }

  // RPE still scales it, through the same knob every other set uses: an easy
  // jog costs half a hard tempo of the same length.
  {
    const { db, raw } = freshDb();
    const easy = legs(db, raw, run(45 * 60, 5))('quads');
    const { db: db2, raw: raw2 } = freshDb();
    const hard = legs(db2, raw2, run(45 * 60, 9))('quads');
    easy > hard && easy === 75 && hard === 57
      ? ok(`an easy 45 min (RPE 5) reads ${easy}, a hard one ${hard}`)
      : bad('rpe scaling', JSON.stringify({ easy, hard }));
  }

  // The cap. A three-hour run hits ENDURANCE_EFFORT_CAP; ten hours (the
  // duration_sec ceiling) may not read 0, which the model promises never to
  // print, and may not out-assert a hand-set "Spent" (~44 units).
  {
    const { db, raw } = freshDb();
    const f = legs(db, raw, run(10 * 3600 - 1));
    f('quads') === 11 && f('quads') > 0
      ? ok('the longest loggable set is capped at 11, above the model’s floor')
      : bad('cap', f('quads'));
  }

  // A PLANK is not endurance work: time without distance is a hold, and a hold
  // is one set of abs however long it lasts. This is the branch that keeps a
  // 60-second plank from reading as a tenth of a set.
  {
    const { db, raw } = freshDb();
    logAt(db, raw, hoursAgo(0), '2026-07-26', 'Core', 'strength', [
      { exercise: 'Plank', exerciseId: 'plank', durationSec: 60 },
    ]);
    const abs = muscleFreshness(recentMuscleLoads(db, 14, NOW), NOW).find(
      (e) => e.muscle === 'abs'
    );
    abs.freshness === 88
      ? ok('a 60-second plank is one set of abs (88), not 0.1 of one')
      : bad('plank effort', JSON.stringify(abs));
  }

  // Weekly VOLUME does not follow: MEV/MAV/MRV are resistance-training
  // landmarks, so scaling a run to 4.5 "sets" would measure it against a scale
  // it was never on. One row, one set.
  {
    const { db, raw } = freshDb();
    logAt(db, raw, hoursAgo(0), '2026-07-26', 'Run', 'cardio', run(45 * 60));
    const quads = weeklyMuscleSets(db, NOW).find((v) => v.muscle === 'quads');
    quads.sets === 1
      ? ok('…while weekly volume counts that same run as ONE set (the deliberate asymmetry)')
      : bad('volume scaled by duration', JSON.stringify(quads));
  }
}

// ---------------------------------------------------------------------------
console.log('6. recommendToday (pure): freshest routine, caution, empty');
{
  const ledger = [
    { muscle: 'chest', freshness: 95, state: 'fresh', hoursSinceLast: 100 },
    { muscle: 'quads', freshness: 30, state: 'fatigued', hoursSinceLast: 5 },
  ];
  const mk = (id, m, fresh) => ({
    routineId: id,
    routineName: id,
    lastStartedAt: null,
    exercises: [
      { exerciseId: 'x', name: 'X', primaryMuscles: [m], freshness: fresh, suggestion: {} },
    ],
  });
  const rec = recommendToday(
    { ledger, routines: [mk('Push', 'chest', 95), mk('Legs', 'quads', 30)], fallbackExercises: [] },
    NOW
  );
  rec.kind === 'routine' && rec.routineName === 'Push' && !rec.caution
    ? ok('picks the freshest routine (Push over Legs)')
    : bad('pick routine', JSON.stringify(rec));
  const rec2 = recommendToday(
    { ledger, routines: [mk('Legs', 'quads', 30)], fallbackExercises: [] },
    NOW
  );
  rec2.kind === 'routine' && rec2.caution
    ? ok('a low-freshness routine is still recommended, flagged caution (never gated)')
    : bad('caution', JSON.stringify(rec2));
  const rec3 = recommendToday({ ledger, routines: [], fallbackExercises: [] }, NOW);
  rec3.kind === 'empty' ? ok('no routines + no fallback → empty guidance') : bad('empty');
  // Slop pass 3 (docs/ai-slop-candidates-2026-09.md §10). The Train hub prints
  // this under "Train today", but it is built HERE, which is why the walk that
  // retired "routine" from every screen missed it. It said "Build a routine…
  // and ARC will start recommending your next workout": the retired noun, and
  // the card narrating its own future. The precondition is the fact.
  rec3.why === 'A recommendation needs a saved workout or a few logged sessions.'
    ? ok('…stating the precondition in the house noun')
    : bad('empty why', rec3.why);
  !/\broutine\b/i.test(rec3.why) && !/will start recommending/.test(rec3.why)
    ? ok('…with no "routine" and no promise about what the card does next')
    : bad('retired wording back', rec3.why);
}

// ---------------------------------------------------------------------------
console.log('7. buildRecommendation end-to-end (DB → engine)');
{
  const { db, raw } = freshDb();
  // Trained legs hard 6h ago; chest untouched. A routine each.
  logAt(db, raw, hoursAgo(6), '2026-07-26', 'Legs', 'strength', [
    { exercise: 'Squat', exerciseId: 'barbell-back-squat', reps: 5, weightKg: 140, rpe: 9 },
    { exercise: 'Squat', exerciseId: 'barbell-back-squat', reps: 5, weightKg: 140, rpe: 9 },
    { exercise: 'Squat', exerciseId: 'barbell-back-squat', reps: 5, weightKg: 140, rpe: 9 },
  ]);
  createRoutine(db, {
    name: 'Push',
    notes: null,
    exercises: [
      { exerciseId: 'barbell-bench-press', targetSets: 4, repLow: 5, repHigh: 8, restSec: 180 },
    ],
  });
  createRoutine(db, {
    name: 'Legs',
    notes: null,
    exercises: [
      { exerciseId: 'barbell-back-squat', targetSets: 5, repLow: 3, repHigh: 5, restSec: 240 },
    ],
  });
  const { ledger, recommendation } = buildRecommendation(db, NOW);
  ledger.find((m) => m.muscle === 'quads').freshness <
  ledger.find((m) => m.muscle === 'chest').freshness
    ? ok('ledger: quads (trained 6h ago) fresher-score below chest (untouched)')
    : bad('ledger order');
  recommendation.kind === 'routine' && recommendation.routineName === 'Push'
    ? ok('recommends Push (fresh chest) over Legs (fatigued quads)')
    : bad('e2e recommend', JSON.stringify(recommendation));
  recommendation.exercises[0].suggestion.kind === 'find_weight'
    ? ok('the bench line carries a progression suggestion (find_weight, no history)')
    : bad('e2e suggestion', JSON.stringify(recommendation.exercises[0].suggestion));
}

// ---------------------------------------------------------------------------
console.log('8. buildRecommendation fallback: no routines → freshest muscles');
{
  const { db } = freshDb();
  const { recommendation } = buildRecommendation(db, NOW);
  recommendation.kind === 'muscles' && recommendation.exercises.length > 0
    ? ok('no routines → freshest-muscle fallback with real movements')
    : bad('fallback', JSON.stringify(recommendation));
  recommendation.exercises.every((e) => e.primaryMuscles.length > 0)
    ? ok('each fallback movement has primary muscles')
    : bad('fallback muscles');
}

// ---------------------------------------------------------------------------
console.log('9. ingested workouts → inferred muscle load (0054, backlog D3)');
{
  /** Write one HealthKit workout row through the real ingest path. */
  const ingest = (db, { uuid, raw, minutes, endsHoursAgo = 0, device = 'garmin', date }) => {
    const end = new Date(NOW.getTime() - endsHoursAgo * 3_600_000);
    const start = new Date(end.getTime() - minutes * 60_000);
    upsertWearableRows(db, [
      {
        date,
        metricType: 'workout',
        value: minutes,
        unit: 'min',
        sourceDevice: device,
        sourceRawId: uuid,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        metadata: { activity: `type ${raw}`, activity_type_raw: raw, kcal: 300, distance_km: 4 },
      },
    ]);
    return { start, end };
  };
  const DAY = '2026-07-26';
  const freshnessOf = (db, muscle) =>
    muscleFreshness(muscleLoadsForFreshness(db, 14, NOW), NOW).find((m) => m.muscle === muscle);

  // --- the owner's own example: a walk minorly affects the legs, nothing else -
  {
    const { db } = freshDb();
    ingest(db, { uuid: 'walk-45', raw: 52, minutes: 45, date: DAY });
    const ledger = muscleFreshness(muscleLoadsForFreshness(db, 14, NOW), NOW);
    const at = (m) => ledger.find((e) => e.muscle === m).freshness;
    // 45 min ÷ 10 min-per-set = 4.5 effort units (0046's endurance rule), times
    // the table's role weights: quads/calves 0.25, glutes 0.2, hamstrings 0.15.
    at('quads') === 87 && at('calves') === 87 && at('glutes') === 89 && at('hamstrings') === 92
      ? ok('a 45-min walk: quads/calves 87, glutes 89, hamstrings 92 — a dent, not a leg day')
      : bad('walk load', JSON.stringify(ledger.filter((e) => e.freshness < 100)));
    ledger.every(
      (e) => e.freshness === 100 || ['quads', 'calves', 'glutes', 'hamstrings'].includes(e.muscle)
    )
      ? ok('…and nothing else moves at all')
      : bad('walk touched a non-leg muscle');
    ledger.find((e) => e.muscle === 'quads').inferredShare === 1
      ? ok('the reading is labelled inferred (inferredShare 1 — nothing was typed)')
      : bad('inferredShare', JSON.stringify(ledger.find((e) => e.muscle === 'quads')));
    ledger.find((e) => e.muscle === 'chest').inferredShare === 0
      ? ok('an untouched muscle reports inferredShare 0, not a division by zero')
      : bad('inferredShare of an untouched muscle');
  }

  // --- an INGESTED 45-min run reads exactly as a LOGGED one ------------------
  {
    const { db } = freshDb();
    ingest(db, { uuid: 'run-45', raw: 37, minutes: 45, date: DAY });
    // The calibration pinned on ENDURANCE_MINUTES_PER_SET: a 45-minute run at
    // role weight 1.0 is 4.5 units → 57. The activity table is on the SAME scale
    // exercise_muscles uses, which is what makes these two numbers equal rather
    // than merely similar.
    freshnessOf(db, 'quads').freshness === 57
      ? ok('an ingested 45-min run puts quads at 57 — the logged run’s own figure')
      : bad('run parity', freshnessOf(db, 'quads').freshness);
  }

  // --- the floor and the cap -------------------------------------------------
  {
    const { db } = freshDb();
    ingest(db, { uuid: 'walk-5', raw: 52, minutes: 5, date: DAY });
    ingestedMuscleLoads(db, 14, NOW).length === 0
      ? ok('a 5-minute walk is under the floor and contributes nothing')
      : bad('floor');
  }
  {
    const { db } = freshDb();
    ingest(db, { uuid: 'walk-6h', raw: 52, minutes: 360, date: DAY });
    // 36 raw units, clamped to ENDURANCE_EFFORT_CAP = 18, × 0.25 = 4.5 → 57.
    freshnessOf(db, 'quads').freshness === 57
      ? ok('a six-hour walk hits 0046’s cap and reads 57 — a long day, not a leg day')
      : bad('cap', freshnessOf(db, 'quads').freshness);
  }

  // --- refused ≠ blank, and neither contributes load -------------------------
  {
    const { db } = freshDb();
    ingest(db, { uuid: 'hiit', raw: 63, minutes: 45, date: DAY });
    ingest(db, { uuid: 'yoga', raw: 57, minutes: 60, date: DAY });
    ingest(db, { uuid: 'unknown', raw: 9999, minutes: 60, date: DAY });
    ingestedMuscleLoads(db, 14, NOW).length === 0
      ? ok('HIIT, yoga and an unmapped type all contribute zero load')
      : bad('refusals loaded something');
    pendingIngestedStrength(db, NOW).length === 0
      ? ok('…and NONE of them enters the blank inbox — refused is not blank')
      : bad('a refused type asked a question');
    activityLoad(63).kind === 'refused' && activityLoad(50).kind === 'blank'
      ? ok('HIIT is refused; Strength training is blank — the two stay distinguishable')
      : bad('outcome kinds');
  }

  // --- the blank: strength-coded asks, and carries the span ------------------
  {
    const { db } = freshDb();
    const span = ingest(db, { uuid: 'lift-47', raw: 50, minutes: 47, date: DAY });
    ingestedMuscleLoads(db, 14, NOW).length === 0
      ? ok('a strength-coded session contributes no inferred load')
      : bad('strength inferred something');
    const blanks = pendingIngestedStrength(db, NOW);
    blanks.length === 1 && blanks[0].durationMin === 47
      ? ok('…it enters the blank inbox instead, at 47 min')
      : bad('blank inbox', JSON.stringify(blanks));
    blanks[0].startTime === span.start.toISOString() &&
    blanks[0].endTime === span.end.toISOString() &&
    blanks[0].date === DAY
      ? ok('the blank carries the SPAN the logger prefills from (start, end, day)')
      : bad('blank span', JSON.stringify(blanks[0]));
    // And filling it in links the two, so the blank stops asking.
    const workoutId = logWorkout(
      db,
      {
        date: blanks[0].date,
        kind: 'strength',
        durationMin: blanks[0].durationMin,
        startedAt: blanks[0].startTime,
      },
      [
        {
          exercise: 'Barbell Bench Press',
          exerciseId: 'barbell-bench-press',
          reps: 8,
          weightKg: 80,
        },
      ]
    );
    linkIngestedWorkout(db, workoutId, blanks[0].id);
    pendingIngestedStrength(db, NOW).length === 0
      ? ok('…and once the sets are logged the blank is answered, not re-asked')
      : bad('blank still asking after a fill');
  }

  // --- a PAIRED session infers nothing: the sets are the truth ---------------
  {
    const { db, raw } = freshDb();
    // The owner logs a 45-minute session; the watch recorded the same hour as a
    // RUN, which on its own would move four leg muscles.
    const startedAt = new Date(NOW.getTime() - 45 * 60_000).toISOString();
    const workoutId = logWorkout(db, { date: DAY, kind: 'cardio', durationMin: 45, startedAt }, [
      {
        exercise: 'Treadmill Run',
        exerciseId: 'treadmill-run',
        durationSec: 2700,
        distanceM: 8000,
      },
    ]);
    raw
      .prepare('UPDATE workouts SET created_at = ? WHERE id = ?')
      .run(NOW.toISOString(), workoutId);
    const before = JSON.stringify(muscleFreshness(muscleLoadsForFreshness(db, 14, NOW), NOW));

    ingest(db, { uuid: 'paired-run', raw: 37, minutes: 45, date: DAY });
    pairIngestedWorkouts(db, NOW) === 1
      ? ok('the watch’s copy of a logged session auto-pairs with it')
      : bad('did not pair');
    ingestedMuscleLoads(db, 14, NOW).length === 0
      ? ok('a paired session contributes ZERO inferred load — the sets are the session')
      : bad('paired session inferred a load');
    JSON.stringify(muscleFreshness(muscleLoadsForFreshness(db, 14, NOW), NOW)) === before
      ? ok('…so the ledger is byte-identical to the manual-only reading')
      : bad('paired ledger drifted');
  }

  // --- a DAY pair de-duplicates exactly like a span pair (2026-09-21) --------
  {
    const { db, raw } = freshDb();
    // The SAME session as the block above, logged the way the owner actually
    // logs most of them: no start time. Until the day rule it never paired, so
    // the watch's copy of the run kept inferring a second helping of leg
    // fatigue on top of the sets he had already typed — the double count the
    // pairing feature exists to remove, surviving in the freshness ledger.
    //
    // The day is read off the clock rather than written literally, because the
    // rule compares LOGICAL days and this file's NOW is a UTC instant.
    const today = todayISODate(NOW);
    const workoutId = logWorkout(db, { date: today, kind: 'cardio', durationMin: 45 }, [
      {
        exercise: 'Treadmill Run',
        exerciseId: 'treadmill-run',
        durationSec: 2700,
        distanceM: 8000,
      },
    ]);
    raw
      .prepare('UPDATE workouts SET created_at = ? WHERE id = ?')
      .run(NOW.toISOString(), workoutId);
    const before = JSON.stringify(muscleFreshness(muscleLoadsForFreshness(db, 14, NOW), NOW));

    ingest(db, { uuid: 'day-run', raw: 37, minutes: 45, date: today });
    pairIngestedWorkouts(db, NOW) === 1
      ? ok('a session logged with no start time pairs by DAY with the watch’s copy')
      : bad('day pair did not happen');
    ingestedMuscleLoads(db, 14, NOW).length === 0
      ? ok('…and infers ZERO, by the same predicate a span pair is removed with')
      : bad('day-paired session inferred a load');
    JSON.stringify(muscleFreshness(muscleLoadsForFreshness(db, 14, NOW), NOW)) === before
      ? ok('…so the figure moves once, for the sets — not twice, for the sets and the watch')
      : bad('day-paired ledger drifted');
  }

  // --- the VOLUME firewall ---------------------------------------------------
  {
    const { db, raw } = freshDb();
    logAt(db, raw, hoursAgo(6), DAY, '', 'strength', [
      { exercise: 'Barbell Back Squat', exerciseId: 'barbell-back-squat', reps: 5, weightKg: 100 },
    ]);
    const before = JSON.stringify(weeklyMuscleSets(db, NOW));
    ingest(db, { uuid: 'vol-walk', raw: 52, minutes: 90, date: DAY });
    ingest(db, { uuid: 'vol-run', raw: 37, minutes: 60, date: DAY });
    // Freshness moved; volume must not. "12 sets of quads" keeps meaning twelve
    // sets the owner performed — the landmarks it is measured against (MEV/MAV/
    // MRV) are derived from resistance sets alone.
    freshnessOf(db, 'quads').freshness < 100
      ? ok('the ingested sessions moved the freshness figure')
      : bad('inference did nothing');
    JSON.stringify(weeklyMuscleSets(db, NOW)) === before
      ? ok('…and weekly VOLUME is byte-identical — inference never counts as a set')
      : bad('volume moved', JSON.stringify(weeklyMuscleSets(db, NOW)));
  }
}

// C13 / migration 0055. The governing sentence is "an away session is real
// training and unreal measurement", and every assertion below is one half of
// it: the measurement half excludes, the training half is untouched.
console.log('9. the away-gym flag: real training, unreal measurement (0055)');
{
  const { db, raw } = freshDb();
  const bench = (reps, weightKg, rpe) => ({
    exercise: 'Bench',
    exerciseId: 'barbell-bench-press',
    reps,
    weightKg,
    rpe,
  });

  // The flag is OFF on a session nobody said anything about — every existing
  // caller (the Coach, the photo import, the manual logger) means "home",
  // because none of them can know otherwise.
  const homeId = logAt(db, raw, hoursAgo(72), '2026-07-23', 'Upper A', 'strength', [
    bench(5, 100, 8),
  ]);
  getWorkoutDetail(db, homeId).away === false
    ? ok('a session logged with no opinion about it is not away — off is the default')
    : bad('default away', JSON.stringify(getWorkoutDetail(db, homeId).away));

  // ...and an away session, whose numbers are the BEST ON RECORD. This is the
  // corner case the owner will hit first: the away gym's machine is easier and
  // he genuinely moves more weight.
  const awayId = logAt(
    db,
    raw,
    hoursAgo(10),
    '2026-07-26',
    'Upper A',
    'strength',
    [bench(5, 140, 8)],
    true
  );
  getWorkoutDetail(db, awayId).away === true
    ? ok('…and one logged away comes back away')
    : bad('away not persisted');

  // --- (a) no record, even at the top of the board --------------------------
  const prs = personalRecords(db, 'barbell-bench-press');
  near(prs.maxWeightKg, 100) && near(prs.bestSetVolumeKg, 500)
    ? ok('the 140 kg away set sets NO record — the 100 kg home set still owns them')
    : bad('away set a PR', JSON.stringify(prs));
  near(prs.bestE1rmKg, 100 * (1 + 7 / 30))
    ? ok('…including the e1RM, the bar every future session has to clear')
    : bad('away e1RM leaked', prs.bestE1rmKg);

  // --- (b) the chart keeps it, marked --------------------------------------
  const series = e1rmSeries(db, 'barbell-bench-press');
  series.length === 2 && series[0].date === '2026-07-23' && series[1].date === '2026-07-26'
    ? ok('the away session is still PLOTTED — hiding it would be a different lie')
    : bad('away point dropped', JSON.stringify(series));
  series[1].away === true && series[0].away === undefined
    ? ok('…and marked, while the home point carries no mark at all')
    : bad('chart mark', JSON.stringify(series));

  // --- (c) the prefill prefers the last HOME session ------------------------
  const prev = lastSessionSets(db, 'barbell-bench-press');
  prev.length === 1 && near(prev[0].weightKg, 100)
    ? ok('the next session is pre-filled from the last HOME session, not the newer away one')
    : bad('prefill took away numbers', JSON.stringify(prev));

  // --- (d) the stall branch cannot be tripped by a trip ---------------------
  // Three weeks away on stiffer machines is exactly the deload branch's input:
  // STALL_SESSIONS sessions with no strength gain and reps below the top of the
  // range. Without the exclusion ARC recommends dropping 10% off a lift that
  // never stalled — the false regression this whole feature exists to prevent.
  const { db: gym, raw: gymRaw } = freshDb();
  const range = { low: 5, high: 8 };
  [
    ['2026-07-01', 100],
    ['2026-07-05', 102.5],
    ['2026-07-09', 105],
  ].forEach(([date, kg], i) => {
    logAt(gym, gymRaw, hoursAgo(600 - i * 50), date, 'Upper A', 'strength', [bench(6, kg, 8)]);
  });
  ['2026-07-14', '2026-07-18', '2026-07-22'].forEach((date, i) => {
    logAt(
      gym,
      gymRaw,
      hoursAgo(300 - i * 50),
      date,
      'Upper A',
      'strength',
      [bench(6, 80, 9)],
      true
    );
  });
  const tops = exerciseSessionTops(gym, 'barbell-bench-press');
  tops.length === 6 && tops.filter((t) => t.away).length === 3
    ? ok('all six sessions reach the history list, three of them marked away')
    : bad('session tops', JSON.stringify(tops.map((t) => [t.date, t.away])));
  const suggestion = suggestProgression({ sessions: tops, repRange: range, incrementKg: 2.5 });
  suggestion.kind !== 'deload' && near(suggestion.targetWeightKg, 105)
    ? ok(`three away sessions do NOT trigger a deload — still ${suggestion.kind} at 105 kg`)
    : bad('false deload', JSON.stringify(suggestion));
  // ...and the branch still fires when the stall is real, so the exclusion has
  // not simply disabled it.
  suggestProgression({
    sessions: tops.map((t) => ({ ...t, away: false })),
    repRange: range,
    incrementKg: 2.5,
  }).kind === 'deload'
    ? ok('…while the very same six sessions, all at home, DO deload — the branch still works')
    : bad('deload branch broken');

  // --- (e) the training half: nothing that counts work changes --------------
  // The no-change test. Freshness multiplies role weight × effort × decay and
  // never reads the weight; volume and the week count sets and minutes. So the
  // SAME sets must produce byte-identical readings with the flag on and off,
  // and this is the assertion that stops a later pass "completing" the feature
  // by adding an away branch to any of them.
  const readWork = () => ({
    freshness: muscleFreshness(recentMuscleLoads(db, 14, NOW), NOW),
    volume: weeklyMuscleSets(db, NOW),
    week: weekSummary(db, NOW),
  });
  const withAway = JSON.stringify(readWork());
  raw.prepare('UPDATE workouts SET away = 0 WHERE id = ?').run(awayId);
  const withoutAway = JSON.stringify(readWork());
  withAway === withoutAway
    ? ok('freshness, weekly volume and the week summary are IDENTICAL with the flag on and off')
    : bad('a work reading moved with the flag');

  // --- (f) nothing to re-derive --------------------------------------------
  // The architectural gift: PRs are awarded live and never stored, and every
  // other affected read is computed from the sets on demand. So flipping the
  // flag on a two-week-old session changes what the next read returns, with no
  // cache to invalidate — asserted rather than assumed.
  near(personalRecords(db, 'barbell-bench-press').maxWeightKg, 140)
    ? ok('clearing the flag hands the 140 kg set its record back on the very next read')
    : bad('flag flip did not re-derive', personalRecords(db, 'barbell-bench-press').maxWeightKg);
  replaceWorkout(db, awayId, { kind: 'strength', away: true }, [bench(5, 140, 8)]);
  near(personalRecords(db, 'barbell-bench-press').maxWeightKg, 100)
    ? ok('…and setting it again through the past-session editor takes it away again')
    : bad('editor flip', personalRecords(db, 'barbell-bench-press').maxWeightKg);
  replaceWorkout(db, awayId, { kind: 'strength' }, [bench(5, 140, 8)]);
  getWorkoutDetail(db, awayId).away === true
    ? ok('an edit that does not mention the flag PRESERVES it — silence is not "home"')
    : bad('omitted away cleared the flag');

  // --- (g) the session list says so ----------------------------------------
  const recent = listRecentSessions(db);
  recent[0].away === true && sessionDetail(recent[0]).endsWith('Away gym')
    ? ok(`the list says where it happened: "${sessionDetail(recent[0])}"`)
    : bad('session list mark', JSON.stringify(recent.map((s) => [s.date, s.away])));

  // --- (h) the fallback: an away session beats no placeholder at all --------
  const { db: hotel, raw: hotelRaw } = freshDb();
  logAt(
    hotel,
    hotelRaw,
    hoursAgo(20),
    '2026-07-25',
    'Upper A',
    'strength',
    [bench(8, 60, 8)],
    true
  );
  const only = lastSessionSets(hotel, 'barbell-bench-press');
  only.length === 1 && near(only[0].weightKg, 60)
    ? ok('with no home session at all, the away one still pre-fills — better than nothing')
    : bad('fallback prefill', JSON.stringify(only));
  personalRecords(hotel, 'barbell-bench-press').maxWeightKg === null
    ? ok('…while still setting no record, because it is still not a measurement')
    : bad('fallback PR leaked');
}

// ---------------------------------------------------------------------------
// 2026-09-23 — owner: "trends, prs, etc for exercises (i.e. fitbod)" and
// "indicate whether weight is per arm, total, etc." Every figure below is
// computed in src/lib/exercise/records.ts; the screens only draw it.
console.log('10. records, best at each rep count, and the PR rule (2026-09-23)');
{
  const { db, raw } = freshDb();
  const set = (exerciseId, reps, weightKg, extra = {}) => ({
    exercise: exerciseId,
    exerciseId,
    reps,
    weightKg,
    ...extra,
  });
  const benchIds = [
    logAt(db, raw, '2026-07-01T17:00:00.000Z', '2026-07-01', 'A', 'strength', [
      set('barbell-bench-press', 5, 100),
      set('barbell-bench-press', 8, 90),
    ]),
    logAt(db, raw, '2026-07-05T17:00:00.000Z', '2026-07-05', 'A', 'strength', [
      set('barbell-bench-press', 5, 102.5),
      set('barbell-bench-press', 3, 105),
    ]),
    // The best numbers on the board, logged AWAY: they must set nothing.
    logAt(
      db,
      raw,
      '2026-07-09T17:00:00.000Z',
      '2026-07-09',
      'A',
      'strength',
      [set('barbell-bench-press', 5, 120)],
      true
    ),
    logAt(db, raw, '2026-07-12T17:00:00.000Z', '2026-07-12', 'A', 'strength', [
      set('barbell-bench-press', 5, 105),
      set('barbell-bench-press', 8, 90),
    ]),
  ];
  const rows = workingSets(db, 'barbell-bench-press');

  // --- the three new records ------------------------------------------------
  const prs = personalRecords(db, 'barbell-bench-press');
  near(prs.maxWeightKg, 105) && near(prs.bestE1rmKg, 122.5)
    ? ok('heaviest 105 and best e1RM 122.5 — the 120 kg away set owns neither')
    : bad('records', JSON.stringify(prs));
  near(prs.bestSessionVolumeKg, 1245, 0.01)
    ? ok('best SESSION volume 1245 (5×105 + 8×90), not the away session and not one set')
    : bad('session volume', prs.bestSessionVolumeKg);
  prs.bestReps === 8 && prs.bestSessionReps === 13
    ? ok('most reps in a set 8, in a session 13')
    : bad('rep records', JSON.stringify([prs.bestReps, prs.bestSessionReps]));

  // --- best at each rep count ----------------------------------------------
  const maxes = repMaxesFrom(rows);
  JSON.stringify(maxes) ===
  JSON.stringify([
    { reps: 3, weightKg: 105, date: '2026-07-05' },
    { reps: 5, weightKg: 105, date: '2026-07-12' },
    { reps: 8, weightKg: 90, date: '2026-07-01' },
  ])
    ? ok('rep maxes: EXACT counts only (3, 5, 8), dated the first day each was reached')
    : bad('rep maxes', JSON.stringify(maxes));
  maxes.every((m) => m.weightKg < 120)
    ? ok('…and the away 5 × 120 is in none of them')
    : bad('away rep max');

  // --- the PR rule, live ----------------------------------------------------
  const ctx = { away: false, measures: 'reps,load', basis: 'total' };
  const cand = (reps, weightKg, extra = {}) => ({
    weightKg,
    reps,
    rpe: null,
    setType: 'normal',
    durationSec: null,
    distanceM: null,
    ...extra,
  });
  const beat = (c, session = [], context = ctx, history = rows) =>
    recordsBeaten(c, history, session, context).join(',');
  beat(cand(5, 110)) === 'e1rm,weight,rep_max'
    ? ok('5 × 110 beats the e1RM, the heaviest and the best at 5 reps')
    : bad('5×110', beat(cand(5, 110)));
  beat(cand(8, 95)) === 'rep_max,set_volume'
    ? ok('8 × 95 is a best-at-8 and the best set volume (760 > 720) — no e1RM, not the heaviest')
    : bad('8×95', beat(cand(8, 95)));
  beat(cand(12, 60)) === 'reps'
    ? ok('a loaded 12 × 60 is the most reps in a set — the grid’s "Most reps" stamps too')
    : bad('12×60', beat(cand(12, 60)));
  beat(cand(2, 110)) === 'weight'
    ? ok('2 × 110 is the heaviest, but a first-ever set of 2 is not a "best at 2"')
    : bad('2×110', beat(cand(2, 110)));
  beat(cand(5, 130), [], { ...ctx, away: true }) === ''
    ? ok('an AWAY session stamps nothing, even 5 × 130 — the rule lives in records.ts now')
    : bad('away stamp', beat(cand(5, 130), [], { ...ctx, away: true }));
  beat(cand(5, 130, { setType: 'warmup' })) === ''
    ? ok('a warmup stamps nothing')
    : bad('warmup stamp');
  beat(cand(5, 200), [], ctx, []) === ''
    ? ok('the FIRST session of a movement stamps nothing: a record needs a previous best')
    : bad('first session stamped');
  beat(cand(2, 110), [cand(2, 112)]) === '' && beat(cand(2, 110), [cand(2, 108)]) === 'weight'
    ? ok('a set is measured against the sets already done in the session as well as the history')
    : bad('session bar', beat(cand(2, 110), [cand(2, 112)]));
  beat(cand(8, 95), [cand(8, 95)]) === 'session_volume'
    ? ok(
        'equal to a set already done is no set record — but the second 8 × 95 carries the session’s volume past its best (1520 > 1245)'
      )
    : bad('session bar (equal)', beat(cand(8, 95), [cand(8, 95)]));
  beat(cand(5, 50), [cand(8, 95), cand(8, 95)]) === ''
    ? ok('…and only the set that carries it over: once the session is past its best, the next set stamps nothing')
    : bad('session volume stamped twice', beat(cand(5, 50), [cand(8, 95), cand(8, 95)]));
  beat(cand(5, 130), [], { ...ctx, basis: 'assisted' }) === ''
    ? ok('an ASSISTED movement stamps no load record — more assistance is an easier set')
    : bad('assisted stamp');
  beat(cand(20, null)) === ''
    ? ok('a loaded lift with the weight left blank scores no "most reps" — that is a typo')
    : bad('blank weight reps', beat(cand(20, null)));

  exerciseSessionTopsFrom(rows).every((t) => typeof t.workoutId === 'string')
    ? ok('every history row carries the workout id its mark is keyed on')
    : bad('workoutId on tops');

  // --- bodyweight, holds and runs --------------------------------------------
  logAt(db, raw, '2026-07-10T17:00:00.000Z', '2026-07-10', 'B', 'strength', [
    set('push-up', 20, null),
    set('push-up', 25, null),
  ]);
  logAt(db, raw, '2026-07-11T17:00:00.000Z', '2026-07-11', 'B', 'strength', [
    set('push-up', 22, null),
    set('push-up', 30, null),
  ]);
  const pushTops = exerciseSessionTops(db, 'push-up');
  pushTops.map((t) => t.reps).join() === '25,30'
    ? ok('a push-up session’s top set is its MOST reps (was: whichever set came first)')
    : bad('push-up tops', JSON.stringify(pushTops));
  const pushPrs = personalRecords(db, 'push-up');
  pushPrs.bestReps === 30 && pushPrs.bestSessionReps === 52
    ? ok('a push-up finally has records: 30 in a set, 52 in a session')
    : bad('push-up records', JSON.stringify(pushPrs));
  const pushCtx = { away: false, measures: 'reps', basis: null };
  const pushRows = workingSets(db, 'push-up');
  beat(cand(31, null), [], pushCtx, pushRows) === 'reps' &&
  beat(cand(30, null), [], pushCtx, pushRows) === ''
    ? ok('31 push-ups stamps "most reps"; 30 ties and does not')
    : bad('push-up PR');
  beat(cand(25, null), [cand(28, null)], pushCtx, pushRows) === 'session_reps'
    ? ok('28 then 25 push-ups (53 > 52) stamps "most reps in a session" on the set that carried it over')
    : bad('session reps', beat(cand(25, null), [cand(28, null)], pushCtx, pushRows));

  // A weighted dip: the loaded set is the session's top, and an unweighted set
  // can still set the rep record — the load is optional on this movement.
  logAt(db, raw, '2026-07-06T17:00:00.000Z', '2026-07-06', 'C', 'strength', [
    set('chest-dip', 8, 10),
    set('chest-dip', 15, null),
  ]);
  const dipTop = exerciseSessionTops(db, 'chest-dip')[0];
  dipTop.weightKg === 10 && dipTop.reps === 8
    ? ok('weighted dip 10 kg × 8 outranks a bodyweight 15: reps and kilograms are not one scale')
    : bad('dip top', JSON.stringify(dipTop));
  beat(
    cand(16, null),
    [],
    { away: false, measures: 'reps,load', basis: 'bodyweight_plus' },
    workingSets(db, 'chest-dip')
  ) === 'reps'
    ? ok('…and 16 bodyweight dips stamps "most reps" (added load is optional here)')
    : bad('dip reps PR');

  logAt(db, raw, '2026-07-07T17:00:00.000Z', '2026-07-07', 'D', 'strength', [
    set('plank', null, null, { durationSec: 60 }),
  ]);
  logAt(db, raw, '2026-07-08T17:00:00.000Z', '2026-07-08', 'D', 'strength', [
    set('plank', null, null, { durationSec: 90 }),
  ]);
  beat(
    cand(null, null, { durationSec: 95 }),
    [],
    { away: false, measures: 'time', basis: null },
    workingSets(db, 'plank')
  ) === 'duration'
    ? ok('a 95 s plank stamps "longest"')
    : bad('plank PR');
  logAt(db, raw, '2026-07-13T07:00:00.000Z', '2026-07-13', 'E', 'cardio', [
    set('treadmill-run', null, null, { durationSec: 1800, distanceM: 5000 }),
  ]);
  const runCtx = { away: false, measures: 'time,distance', basis: null };
  const runRows = workingSets(db, 'treadmill-run');
  beat(cand(null, null, { durationSec: 1700, distanceM: 5000 }), [], runCtx, runRows) === 'pace' &&
  beat(cand(null, null, { durationSec: 2200, distanceM: 6000 }), [], runCtx, runRows) ===
    'duration,distance'
    ? ok('a faster 5 km stamps "fastest pace"; a longer, slower 6 km stamps longest and farthest')
    : bad(
        'run PRs',
        [
          beat(cand(null, null, { durationSec: 1700, distanceM: 5000 }), [], runCtx, runRows),
          beat(cand(null, null, { durationSec: 2200, distanceM: 6000 }), [], runCtx, runRows),
        ].join(' | ')
      );

  // --- every record on the grid is one a set can stamp ----------------------
  const combos = [
    ['reps,load', 'total'],
    ['reps,load', 'per_hand'],
    ['reps,load', 'bodyweight_plus'],
    ['reps', null],
    ['time', null],
    ['time,distance', null],
    ['distance', null],
    ['load,time', 'total'],
    ['load,distance', 'per_hand'],
  ];
  const strays = combos.flatMap(([m, b]) => {
    const kinds = recordKindsFor(m, b);
    const cells = recordCellsFor(m, b);
    const missing = kinds.filter((k) => k !== 'rep_max' && !cells.includes(k));
    const extra = cells.filter((c) => c !== 'sessions' && !kinds.includes(c));
    return missing.length + extra.length > 0 ? [`${m}/${b}: +${extra} -${missing}`] : [];
  });
  strays.length === 0
    ? ok('the Records grid and the stamp read one list: every grid record stamps, every stamp has a cell')
    : bad('grid/kind drift', strays.join(' | '));
  recordCellsFor('time', null).join() === 'duration,sessions' &&
  recordCellsFor('reps,load', 'bodyweight_plus').join() === 'reps,session_reps,sessions,weight,e1rm'
    ? ok('a plank’s grid is Longest · Sessions (no dead Top set), a pull-up’s leads with its reps')
    : bad('cells', recordCellsFor('time', null).join());
  recordKindsFor('reps,load', 'assisted').length === 0 &&
  recordCellsFor('reps,load', 'assisted').join() === 'reps,session_reps,sessions'
    ? ok('an assisted movement stamps nothing, and its grid shows its rep counts as facts')
    : bad('assisted cells');

  // The typed fields become the same numbers Finish would store.
  const lb = { ...DEFAULT_UNIT_PREFERENCES, weight: 'lb', distance: 'km' };
  const typed = candidateFromTyped(
    { weight: '225', reps: '5', rpe: '', time: '1:30', distance: '0.4', setType: 'normal' },
    lb
  );
  near(typed.weightKg, 102.06, 0.01) &&
  typed.reps === 5 &&
  typed.rpe === null &&
  typed.durationSec === 90 &&
  near(typed.distanceM, 400, 0.01)
    ? ok('candidateFromTyped: 225 lb → 102.06 kg, "1:30" → 90 s, 0.4 km → 400 m, blank RPE → null')
    : bad('typed', JSON.stringify(typed));
  candidateFromTyped(
    {
      weight: '176.4',
      reps: '5',
      rpe: '',
      time: '',
      distance: '',
      setType: 'normal',
      storedWeightKg: 80,
      storedWeightText: '176.4',
    },
    lb
  ).weightKg === 80
    ? ok('…and an untouched stored weight keeps its exact kg, as Finish does')
    : bad('stored weight');
}

console.log('11. trends: one value per session, and the direction of travel');
{
  const { db, raw } = freshDb();
  const bench = (reps, weightKg) => ({
    exercise: 'Bench',
    exerciseId: 'barbell-bench-press',
    reps,
    weightKg,
  });
  [
    ['2026-07-01', [bench(5, 100), bench(8, 90)], false],
    ['2026-07-05', [bench(5, 102.5), bench(3, 105)], false],
    ['2026-07-09', [bench(5, 120)], true],
    ['2026-07-12', [bench(5, 105), bench(8, 90)], false],
  ].forEach(([date, sets, away]) =>
    logAt(db, raw, `${date}T17:00:00.000Z`, date, 'A', 'strength', sets, away)
  );
  const rows = workingSets(db, 'barbell-bench-press');
  const e1rm = sessionSeriesFrom(rows, 'e1rm');
  e1rm.length === 4 &&
  e1rm.map((p) => p.date).join() === '2026-07-01,2026-07-05,2026-07-09,2026-07-12' &&
  near(e1rm[0].value, 116.67, 0.01) &&
  near(e1rm[3].value, 122.5, 0.01)
    ? ok('e1RM series: one point per session, oldest → newest')
    : bad('e1rm series', JSON.stringify(e1rm));
  e1rm[2].away === true && e1rm.filter((p) => p.away).length === 1
    ? ok('…the away session plotted and marked, the rest unmarked')
    : bad('series mark');
  const volume = sessionSeriesFrom(rows, 'volume');
  volume.map((p) => Math.round(p.value)).join() === '1220,828,600,1245'
    ? ok('volume series sums each session (1220, 828, 600, 1245)')
    : bad('volume series', JSON.stringify(volume));
  sessionSeriesFrom(rows, 'top_weight', 2)
    .map((p) => p.value)
    .join() === '120,105'
    ? ok('`limit` keeps the most recent sessions')
    : bad('limit');

  const trend = trendOf(e1rm);
  trend &&
  trend.direction === 'up' &&
  trend.compared === 2 &&
  near(trend.baseline, 118.13, 0.01) &&
  trendToken(trend) === '+4%' &&
  trendPhrase(trend) === '+4% on the previous 2 sessions' &&
  trendPhrase(trend, { spoken: true }) === 'up 4 percent on the previous 2 sessions'
    ? ok('direction: latest home session vs the mean of the ones before — "+4% on the previous 2"')
    : bad('trend', JSON.stringify(trend));
  const pt = (value, away) => ({
    workoutId: String(value),
    date: '2026-07-01',
    value,
    ...(away ? { away: true } : {}),
  });
  const level = trendOf([pt(100), pt(101)]);
  const down = trendOf([pt(100), pt(90)]);
  level.direction === 'level' &&
  trendToken(level) === 'level' &&
  trendPhrase(level) === 'level with the previous session' &&
  down.direction === 'down' &&
  trendToken(down) === '−10%'
    ? ok('within ±2% reads level; −10% reads down')
    : bad('level/down', JSON.stringify([level, down]));
  trendOf([pt(100), pt(150, true)]) === null && trendOf([pt(100)]) === null
    ? ok('an away session is never compared, and one home session has no direction')
    : bad('away/one-point trend');
  const window = trendOf([pt(50), pt(100), pt(100), pt(100), pt(100)]);
  window.compared === 3 && window.direction === 'level'
    ? ok('the baseline is the three sessions before the latest, not all history')
    : bad('window', JSON.stringify(window));

  trendMetricsFor('reps,load', 'total').join() === 'e1rm,top_weight,volume,reps' &&
  trendMetricsFor('reps', null).join() === 'reps,session_reps' &&
  trendMetricsFor('time', null).join() === 'duration' &&
  trendMetricsFor('time,distance', null).join() === 'distance,duration' &&
  trendMetricsFor('load,distance', 'per_hand').join() === 'top_weight,distance' &&
  trendMetricsFor('reps,load', 'assisted').join() === 'reps,session_reps'
    ? ok('trend metrics follow what a movement measures, and assisted drops the load ones')
    : bad('metrics');
  primaryTrendMetric('reps,load', 'total') === 'e1rm' &&
  primaryTrendMetric('time,distance', null) === null &&
  primaryTrendMetric('load,distance', 'per_hand') === null
    ? ok('anything covering distance gets no single direction (farther or faster?)')
    : bad('primary metric');
}

console.log('12. the Train hub’s Exercises list, and the per-hand decision (2026-09-23)');
{
  const { db, raw } = freshDb();
  const s = (exerciseId, reps, weightKg, extra = {}) => ({
    exercise: exerciseId,
    exerciseId,
    reps,
    weightKg,
    ...extra,
  });
  trainedExercises(db).length === 0
    ? ok('nothing trained → an empty list, not a crash')
    : bad('empty list');
  [
    ['2026-07-01', [s('barbell-bench-press', 5, 100)]],
    ['2026-07-05', [s('barbell-bench-press', 5, 102.5)]],
    ['2026-07-08', [s('plank', null, null, { durationSec: 60 })]],
    ['2026-07-09', [s('plank', null, null, { durationSec: 90 })]],
    ['2026-07-10', [s('leg-extension', 15, 50)]],
    ['2026-07-11', [s('leg-extension', 15, 55), s('push-up', 25, null)]],
    ['2026-07-12', [s('barbell-bench-press', 5, 105), s('barbell-bench-press', 8, 90)]],
    ['2026-07-13', [s('treadmill-run', null, null, { durationSec: 1800, distanceM: 5000 })]],
    ['2026-07-14', [s('treadmill-run', null, null, { durationSec: 1700, distanceM: 5000 })]],
    ['2026-07-15', [s('dumbbell-bench-press', 8, 30)]],
  ].forEach(([date, sets]) => logAt(db, raw, `${date}T17:00:00.000Z`, date, 'A', 'strength', sets));
  const list = trainedExercises(db);
  list.map((x) => x.exerciseId).join() ===
  'dumbbell-bench-press,treadmill-run,barbell-bench-press,leg-extension,push-up,plank'
    ? ok('every movement trained, most recently trained first')
    : bad('order', list.map((x) => x.exerciseId).join());
  const by = new Map(list.map((x) => [x.exerciseId, x]));
  const bench = by.get('barbell-bench-press');
  bench.sessions === 3 &&
  bench.lastDate === '2026-07-12' &&
  bench.latest.weightKg === 105 &&
  bench.latest.reps === 5 &&
  bench.trendMetric === 'e1rm' &&
  bench.trend.direction === 'up' &&
  bench.loadBasis === 'total'
    ? ok('bench: 3 sessions, latest top set 5 × 105, e1RM heading up, weights total')
    : bad('bench row', JSON.stringify(bench));
  const ext = by.get('leg-extension');
  ext.trendMetric === 'top_weight' && trendToken(ext.trend) === '+10%'
    ? ok('sets of 15 carry no e1RM, so the direction falls back to the top weight (+10%)')
    : bad('high-rep fallback', JSON.stringify(ext));
  by.get('treadmill-run').trend === null && by.get('treadmill-run').trendMetric === null
    ? ok('a run gets no arrow — farther or faster is the run’s purpose, not ARC’s call')
    : bad('run trend');
  by.get('plank').trendMetric === 'duration' && by.get('plank').trend.direction === 'up'
    ? ok('a plank’s direction is its longest hold')
    : bad('plank trend');
  by.get('push-up').trend === null && by.get('push-up').latest.reps === 25
    ? ok('one push-up session: a latest top set, no direction yet')
    : bad('push-up row', JSON.stringify(by.get('push-up')));

  // Archived movements keep their row — history outlives the catalog.
  archiveExercise(db, 'plank');
  trainedExercises(db).some((x) => x.exerciseId === 'plank')
    ? ok('an archived movement stays on the list; its history still opens')
    : bad('archived dropped');

  // An AWAY latest session is shown, marked — and never compared.
  logAt(
    db,
    raw,
    '2026-07-16T17:00:00.000Z',
    '2026-07-16',
    'A',
    'strength',
    [s('barbell-bench-press', 5, 130)],
    true
  );
  const awayBench = trainedExercises(db).find((x) => x.exerciseId === 'barbell-bench-press');
  awayBench.latest.away === true &&
  awayBench.latest.weightKg === 130 &&
  near(awayBench.trend.latest, 122.5)
    ? ok('an away latest session is the row’s top set, marked away; the direction still reads home')
    : bad('away latest', JSON.stringify(awayBench));

  // THE PER-HAND DECISION. A dumbbell's figure stays the dumbbell: 30 is 30,
  // never 60, in every record, trend and payload — and says so in its line.
  const db30 = by.get('dumbbell-bench-press');
  const dbPrs = personalRecords(db, 'dumbbell-bench-press');
  db30.loadBasis === 'per_hand' && dbPrs.maxWeightKg === 30 && dbPrs.bestSetVolumeKg === 240
    ? ok('per hand: the records are the dumbbell’s own 30 kg and 240 kg — nothing is doubled')
    : bad('per-hand records', JSON.stringify(dbPrs));
  const kg = { ...DEFAULT_UNIT_PREFERENCES, weight: 'kg' };
  measuredSetLine(
    { reps: 8, weightKg: 30, durationSec: null, distanceM: null },
    kg,
    db30.loadBasis
  ) === '8 × 30 kg per hand'
    ? ok('…and the line says what the number is: "8 × 30 kg per hand"')
    : bad(
        'line',
        measuredSetLine(
          { reps: 8, weightKg: 30, durationSec: null, distanceM: null },
          kg,
          'per_hand'
        )
      );
  // A correction relabels; nothing that counts WORK moves, because nothing
  // that counts work ever reads a weight, let alone its basis.
  const readWork = () =>
    JSON.stringify({
      freshness: muscleFreshness(recentMuscleLoads(db, 14, NOW), NOW),
      volume: weeklyMuscleSets(db, NOW),
    });
  const before = readWork();
  setExerciseLoadBasis(db, 'dumbbell-bench-press', 'total');
  before === readWork() && personalRecords(db, 'dumbbell-bench-press').maxWeightKg === 30
    ? ok('correcting the basis moves no freshness, no weekly volume and no record')
    : bad('basis moved a work reading');
}

console.log('13. review fixes: one direction, assisted ranking, the live stamp as a function');
{
  const { db, raw } = freshDb();
  const s = (exerciseId, reps, weightKg, extra = {}) => ({
    exercise: exerciseId,
    exerciseId,
    reps,
    weightKg,
    ...extra,
  });
  const log = (date, sets, away) =>
    logAt(db, raw, `${date}T17:00:00.000Z`, date, 'A', 'strength', sets, away);
  const kg = { ...DEFAULT_UNIT_PREFERENCES, weight: 'kg' };

  // --- the hub's arrow and the screen it opens are the same series ----------
  log('2026-07-10', [s('leg-extension', 15, 50)]);
  log('2026-07-11', [s('leg-extension', 15, 55)]);
  const extRows = workingSets(db, 'leg-extension');
  const extRow = trainedExercises(db).find((x) => x.exerciseId === 'leg-extension');
  extRow.trendMetric === 'top_weight' &&
  defaultTrendMetric(extRows, 'reps,load', 'stack') === 'top_weight' &&
  sessionSeriesFrom(extRows, 'top_weight').length === 2
    ? ok('sets of 15: the hub reads "+10%" from the top weight, and detail OPENS on that chart')
    : bad('hub/detail metric', defaultTrendMetric(extRows, 'reps,load', 'stack'));
  trendEmptyNote('e1rm', extRows) ===
  'An estimated 1RM needs a set of 12 reps or fewer that is not logged below RPE 6. Fewer than two sessions have one.'
    ? ok('…and the e1RM chip, picked by hand, says why it is empty — not "needs two weighted sessions"')
    : bad('e1rm empty note', trendEmptyNote('e1rm', extRows));

  // A pull-up at bodyweight — the commonest way to do one — has a direction.
  log('2026-07-01', [s('pull-up', 8, null), s('pull-up', 7, null)]);
  log('2026-07-03', [s('pull-up', 9, null), s('pull-up', 8, null)]);
  log('2026-07-05', [s('pull-up', 11, null), s('pull-up', 9, null)]);
  const pullRows = workingSets(db, 'pull-up');
  const pullBasis = getExercise(db, 'pull-up').loadBasis;
  const pullRow = trainedExercises(db).find((x) => x.exerciseId === 'pull-up');
  pullBasis === 'bodyweight_plus' &&
  pullRow.trendMetric === 'reps' &&
  trendToken(pullRow.trend) === '+29%' &&
  directionOf(pullRows, 'reps,load', pullBasis).metric === 'reps' &&
  defaultTrendMetric(pullRows, 'reps,load', pullBasis) === 'reps'
    ? ok('bodyweight pull-ups 8 → 9 → 11: the arrow reads most reps (+29%), and detail opens on it')
    : bad('pull-up direction', JSON.stringify(pullRow));
  repMaxesFrom(pullRows, pullBasis).length === 0 &&
  repMaxEmptyNote(pullRows, pullBasis) === 'No sets with added weight yet.' &&
  repMaxEmptyNote([], pullBasis) === 'Nothing logged yet.' &&
  repMaxEmptyNote(extRows.map((r) => ({ ...r, weight_kg: null })), 'stack') ===
    'No loaded set of 20 reps or fewer yet.'
    ? ok('the rep-max table says what is missing: no added weight yet, not "nothing logged"')
    : bad('rep-max note', repMaxEmptyNote(pullRows, pullBasis));
  const benchNoRows = defaultTrendMetric([], 'reps,load', 'total');
  benchNoRows === 'e1rm' && trendEmptyNote('e1rm', []) === 'An estimated-1RM trend needs two weighted sessions.'
    ? ok('with nothing to draw, a lift still opens on e1RM and states what it needs')
    : bad('empty default', benchNoRows);

  // --- an ASSISTED movement: less help is the harder set ---------------------
  const assisted = createCustomExercise(db, {
    name: 'Assisted Pull-Up',
    equipment: 'machine',
    loggingType: 'assisted_bodyweight',
    primaryMuscles: ['lats'],
  });
  log('2026-07-02', [s(assisted, 8, 35), s(assisted, 8, 15)]);
  log('2026-07-06', [s(assisted, 10, 30), s(assisted, 8, 10)]);
  const aRows = workingSets(db, assisted);
  const aTops = exerciseSessionTopsFrom(aRows, 12, 'assisted');
  aTops.map((t) => `${t.reps}x${t.weightKg}`).join() === '8x15,10x30'
    ? ok('assisted top sets: most reps, then LESS help — 8 × 15 over 8 × 35 (was the easiest set)')
    : bad('assisted tops', JSON.stringify(aTops));
  exerciseSessionTops(db, assisted)[0].weightKg === 15
    ? ok('…and the DB form reads the basis itself, so no caller can forget it')
    : bad('assisted DB tops');
  const aPrs = personalRecords(db, assisted);
  aPrs.maxWeightKg === null &&
  aPrs.bestE1rmKg === null &&
  aPrs.bestSetVolumeKg === null &&
  aPrs.bestSessionVolumeKg === null &&
  aPrs.bestReps === 10 &&
  repMaxesFrom(aRows, 'assisted').length === 0
    ? ok('assisted records: no heaviest, no e1RM, no volume, no rep maxes — only the rep counts')
    : bad('assisted records', JSON.stringify(aPrs));
  const aRow = trainedExercises(db).find((x) => x.exerciseId === assisted);
  aRow.loadBasis === 'assisted' &&
  aRow.latest.reps === 10 &&
  aRow.latest.weightKg === 30 &&
  aRow.trendMetric === 'reps'
    ? ok('the hub row reads the assisted session’s most reps, and its arrow reads reps too')
    : bad('assisted hub row', JSON.stringify(aRow));
  e1rmRecordOf(aRows, { measures: 'reps,load', basis: 'assisted' }) === null
    ? ok('…and no e1RM "record" for the report either')
    : bad('assisted report record');

  // --- two bench sessions, for the report's record --------------------------
  log('2026-07-01', [s('barbell-bench-press', 5, 100)]);
  log('2026-07-05', [s('barbell-bench-press', 5, 105)]);
  const history = workingSets(db, 'barbell-bench-press');
  // --- the report asks the same rule ----------------------------------------
  const benchRecord = e1rmRecordOf(history, { measures: 'reps,load', basis: 'total' });
  benchRecord && benchRecord.date === '2026-07-05' && near(benchRecord.e1rmKg, 122.5, 0.01)
    ? ok('e1rmRecordOf: the all-time best, dated the session that beat the old one')
    : bad('report record', JSON.stringify(benchRecord));
  e1rmRecordOf(history.filter((r) => r.date === '2026-07-01'), {
    measures: 'reps,load',
    basis: 'total',
  }) === null
    ? ok('…and a movement’s first-ever session is no record: nothing was beaten')
    : bad('first session reported');

  // --- the Trend's headline is the session its direction line describes ----
  const pt = (value, away) => ({ workoutId: String(value), date: '2026-07-01', value, ...(away ? { away: true } : {}) });
  const withAway = [pt(100), pt(105), pt(130, true)];
  const h1 = trendHeadline(withAway, trendOf(withAway));
  const h2 = trendHeadline([pt(100), pt(130, true)], trendOf([pt(100), pt(130, true)]));
  const h3 = trendHeadline([pt(100), pt(110)], trendOf([pt(100), pt(110)]));
  h1.value === 105 &&
  h1.label === 'Latest at home' &&
  h2.value === 130 &&
  h2.label === 'Latest · away gym' &&
  h3.value === 110 &&
  h3.label === 'Latest'
    ? ok('an away last point: the figure is the home session the "+5%" is about, and says so')
    : bad('headline', JSON.stringify([h1, h2, h3]));

  // --- the direction phrase marks only its figures -------------------------
  const four = trendOf([pt(100), pt(100), pt(100), pt(110)]);
  const phrase = trendPhraseParts(four);
  JSON.stringify(phrase.filter((p) => p.measured).map((p) => p.text)) === '["+10%","3 sessions"]' &&
  phraseText(phrase) === '+10% on the previous 3 sessions' &&
  trendPhraseParts(trendOf([pt(100), pt(101)])).every((p) => !p.measured)
    ? ok('"+10% on the previous 3 sessions": the figures are mono, the words are prose')
    : bad('phrase parts', JSON.stringify(phrase));
}

console.log('14. range chips on the Trend: 1M · 3M · 1Y · All (owner, 2026-09-25)');
{
  const TODAY = '2026-09-25';

  // --- where each range starts ------------------------------------------------
  trendRangeStart('1m', TODAY) === '2026-08-25' &&
  trendRangeStart('3m', TODAY) === '2026-06-25' &&
  trendRangeStart('1y', TODAY) === '2025-09-25' &&
  trendRangeStart('all', TODAY) === null
    ? ok('1M / 3M / 1Y start on the same date one, three and twelve months back; All has no start')
    : bad('range starts');
  trendRangeStart('1m', '2026-03-31') === '2026-02-28' &&
  trendRangeStart('1m', '2024-03-31') === '2024-02-29' &&
  trendRangeStart('3m', '2026-05-31') === '2026-02-28' &&
  trendRangeStart('3m', '2026-01-15') === '2025-10-15' &&
  trendRangeStart('1y', '2024-02-29') === '2023-02-28'
    ? ok('…clamped to the month (31 Mar → 28 Feb, 29 Feb in a leap year) and across a new year')
    : bad('range start clamp');

  const pts = (offsets) =>
    offsets
      .map((o) => shiftISODate(TODAY, -o))
      .sort()
      .map((date, i) => ({ workoutId: `${date}-${i}`, date, value: 100 + i }));
  const edge = pts([31, 30, 29]); // 2026-08-25 is 31 days back
  inTrendRange(edge, '1m', TODAY).map((p) => p.date).join() === '2026-08-25,2026-08-26,2026-08-27' &&
  inTrendRange(pts([32]), '1m', TODAY).length === 0
    ? ok('a range includes its first day and nothing before it')
    : bad('range edge', JSON.stringify(inTrendRange(edge, '1m', TODAY)));

  // --- the default: the shortest range that still shows the old 24 ------------
  const twiceWeekly = pts(Array.from({ length: 60 }, (_, k) => Math.floor(k / 2) * 7 + (k % 2) * 3));
  const weekly = pts(Array.from({ length: 104 }, (_, k) => k * 7));
  const daily = pts(Array.from({ length: 200 }, (_, k) => k));
  const newThisMonth = pts([0, 4, 9, 18]);
  const spread = pts([500, 300, 200, 80, 60, 20, 5]);
  const cases = [
    ['twice a week for 30 weeks', twiceWeekly, '3m'],
    ['weekly for two years', weekly, '1y'],
    ['daily for 200 days', daily, '1m'],
    ['started this month', newThisMonth, '1m'],
    ['seven sessions over 500 days', spread, 'all'],
  ];
  const wrongDefault = cases.filter(([, p, want]) => defaultTrendRange(p, TODAY) !== want);
  wrongDefault.length === 0
    ? ok('default range: twice weekly → 3M, weekly → 1Y, daily → 1M, new → 1M, sparse → All')
    : bad(
        'default range',
        wrongDefault.map(([n, p]) => `${n}: ${defaultTrendRange(p, TODAY)}`).join('; ')
      );
  const hides = cases.filter(([, p]) => {
    const range = defaultTrendRange(p, TODAY);
    const shown = inTrendRange(p, range, TODAY);
    const oldView = p.slice(-TREND_SESSION_LIMIT);
    const shorter = TREND_RANGES[TREND_RANGES.indexOf(range) - 1];
    return (
      !oldView.every((q) => shown.includes(q)) ||
      (shorter != null && inTrendRange(p, shorter, TODAY).length >= oldView.length)
    );
  });
  hides.length === 0
    ? ok('…and in every case it shows every session the old 24-session view showed, and a shorter chip would not')
    : bad('default hides a session', hides.map(([n]) => n).join(', '));

  // --- the direction across a range --------------------------------------------
  const p = (value, away) => ({
    workoutId: String(value),
    date: '2026-09-01',
    value,
    ...(away ? { away: true } : {}),
  });
  const seven = [100, 105, 110, 115, 118, 120, 125].map((v) => p(v));
  const across = rangeTrendOf(seven);
  across &&
  across.compared === 3 &&
  near(across.baseline, 105, 0.001) &&
  across.latest === 125 &&
  trendToken(across) === '+19%'
    ? ok('across a range: the latest home session against the first three in it (125 on 105, +19%)')
    : bad('range trend', JSON.stringify(across));
  const four = seven.slice(-4);
  JSON.stringify(rangeTrendOf(four)) === JSON.stringify(trendOf(four)) &&
  JSON.stringify(rangeTrendOf(seven.slice(-2))) === JSON.stringify(trendOf(seven.slice(-2)))
    ? ok('…over the same four home sessions or fewer the two rules are one figure — when detail leaves its second line out')
    : bad('range/hub agreement');
  const withAway = [p(90, true), p(100), p(104), p(140, true)];
  const awayTrend = rangeTrendOf(withAway);
  awayTrend && awayTrend.baseline === 100 && awayTrend.latest === 104 && awayTrend.compared === 1
    ? ok('…away sessions are neither the baseline nor the latest')
    : bad('range trend away', JSON.stringify(awayTrend));
  rangeTrendOf([p(100), p(130, true)]) === null && rangeTrendOf([]) === null
    ? ok('…and fewer than two home sessions in the range has no direction')
    : bad('range trend null');

  // --- the direction line names the range it measured --------------------------
  const three = rangeTrendOf([115, 118, 120, 125].map((v) => p(v)));
  const one = rangeTrendOf([120, 125].map((v) => p(v)));
  const lvl = rangeTrendOf([100, 101].map((v) => p(v)));
  rangeTrendPhrase(three, '3m') === '+6% on the first 3 sessions of the last 3 months' &&
  rangeTrendPhrase(one, '1m') === '+4% on the first session of the last month' &&
  rangeTrendPhrase(across, 'all') === '+19% on the first 3 sessions on record' &&
  rangeTrendPhrase(lvl, '1y') === 'level with the first session of the last year'
    ? ok('"+6% on the first 3 sessions of the last 3 months" — each line says which range it read')
    : bad(
        'range phrases',
        [
          rangeTrendPhrase(three, '3m'),
          rangeTrendPhrase(one, '1m'),
          rangeTrendPhrase(across, 'all'),
          rangeTrendPhrase(lvl, '1y'),
        ].join(' | ')
      );
  rangeTrendPhrase(three, '3m', { spoken: true }) ===
    'up 6 percent on the first 3 sessions of the last 3 months' &&
  JSON.stringify(
    rangeTrendPhraseParts(three, '3m')
      .filter((x) => x.measured)
      .map((x) => x.text)
  ) === '["+6%","3 sessions"]'
    ? ok('…spoken in words for VoiceOver, and only its figures are mono')
    : bad('range phrase spoken/parts');

  // --- from logged sets: the view each chip draws --------------------------------
  const { db } = freshDb();
  const hip = (weightKg) => ({ exercise: 'Hip Thrust', exerciseId: 'hip-thrust', reps: 5, weightKg });
  [
    [500, 100],
    [300, 105],
    [200, 110],
    [80, 115],
    [60, 118],
    [20, 120],
    [5, 125],
  ].forEach(([back, kg]) =>
    logWorkout(db, { date: shiftISODate(TODAY, -back), kind: 'strength' }, [hip(kg)])
  );
  const rows = workingSets(db, 'hip-thrust');
  const view = (range, metric = null) =>
    trendView(rows, 'reps,load', 'total', { metric, range }, TODAY);
  const opened = view(null);
  opened.metric === 'e1rm' &&
  opened.range === 'all' &&
  opened.ranges.join() === '1m,3m,1y,all' &&
  opened.series.length === 7 &&
  phraseText(opened.phrase) === '+6% on the previous 3 sessions' &&
  phraseText(opened.rangePhrase) === '+19% on the first 3 sessions on record' &&
  opened.extent === `May 13 2025 – Sun · 7 sessions`
    ? ok('opened: e1RM, All (seven sessions over 500 days), the hub’s +6% then +19% on record, the year on a date from last year')
    : bad('opened view', JSON.stringify({ ...opened, series: opened.series.length }));
  // The second line per chip. 3M holds exactly the latest home session and the
  // three before it — its baseline IS the first line's — so it has none.
  const perRange = {
    '1m': ['+4% on the first session of the last month', 2],
    '3m': [null, 4],
    '1y': ['+14% on the first 3 sessions of the last year', 6],
    all: ['+19% on the first 3 sessions on record', 7],
  };
  const wrongRange = TREND_RANGES.filter((r) => {
    const v = view(r);
    const [second, n] = perRange[r];
    return (
      v.range !== r ||
      phraseText(v.phrase) !== '+6% on the previous 3 sessions' ||
      (second == null ? v.rangePhrase !== null : phraseText(v.rangePhrase ?? []) !== second) ||
      v.series.length !== n ||
      !v.extent?.endsWith(`· ${n} sessions`) ||
      v.headline?.value !== v.series[v.series.length - 1].value
    );
  });
  wrongRange.length === 0
    ? ok('each chip: its sessions, its extent, the hub’s +6% first, and a second line naming the range (+4% · none · +14% · +19%)')
    : bad(
        'per-range views',
        wrongRange
          .map((r) => `${r}: ${phraseText(view(r).phrase ?? [])} / ${phraseText(view(r).rangePhrase ?? [])}`)
          .join('; ')
      );
  const hub = directionOf(rows, 'reps,load', 'total');
  const disagree = TREND_RANGES.filter(
    (r) => JSON.stringify(view(r).trend) !== JSON.stringify(hub.trend)
  );
  hub.metric === opened.metric && trendToken(hub.trend) === '+6%' && disagree.length === 0
    ? ok('the first line IS the hub row’s figure (directionOf), on every chip, and detail opens on its metric')
    : bad('hub vs detail', `${JSON.stringify(hub)} disagrees on ${disagree.join()}`);

  // The review's case: down on the last three, up on the month. The row reads
  // −8%; the screen it opens must say −8% first, then +20% across the month —
  // never "+20%" alone under a row that said "−8%".
  const squat = (weightKg) => ({ exercise: 'Front Squat', exerciseId: 'front-squat', reps: 5, weightKg });
  [
    [27, 100],
    [23, 100],
    [19, 100],
    [15, 130],
    [11, 130],
    [7, 130],
    [3, 120],
  ].forEach(([back, kg]) =>
    logWorkout(db, { date: shiftISODate(TODAY, -back), kind: 'strength' }, [squat(kg)])
  );
  const squatRows = workingSets(db, 'front-squat');
  const squatHub = directionOf(squatRows, 'reps,load', 'total');
  const squatView = trendView(squatRows, 'reps,load', 'total', { metric: null, range: null }, TODAY);
  squatView.range === '1m' &&
  trendPhrase(squatHub.trend) === '−8% on the previous 3 sessions' &&
  JSON.stringify(squatView.trend) === JSON.stringify(squatHub.trend) &&
  phraseText(squatView.phrase) === '−8% on the previous 3 sessions' &&
  phraseText(squatView.rangePhrase) === '+20% on the first 3 sessions of the last month' &&
  squatView.rangeSpoken === 'up 20 percent on the first 3 sessions of the last month'
    ? ok('down on the last three, up on the month: −8% first (the row’s own), then +20% naming the month')
    : bad(
        'opposite directions',
        `${phraseText(squatView.phrase ?? [])} / ${phraseText(squatView.rangePhrase ?? [])}`
      );

  // A range holding only away sessions: the hub's figure is read from a home
  // session that is not on the chart, so neither line is drawn and the large
  // figure is the away one, marked. One home session in range brings the first
  // line back, its headline the home value.
  const row = (weightKg) => ({ exercise: 'Barbell Row', exerciseId: 'barbell-row', reps: 8, weightKg });
  logWorkout(db, { date: shiftISODate(TODAY, -100), kind: 'strength' }, [row(60)]);
  logWorkout(db, { date: shiftISODate(TODAY, -90), kind: 'strength' }, [row(62)]);
  logWorkout(db, { date: shiftISODate(TODAY, -20), kind: 'strength', away: true }, [row(70)]);
  logWorkout(db, { date: shiftISODate(TODAY, -6), kind: 'strength', away: true }, [row(72)]);
  const rowRows = workingSets(db, 'barbell-row');
  const awayMonth = trendView(rowRows, 'reps,load', 'total', { metric: null, range: '1m' }, TODAY);
  const awayQuarter = trendView(rowRows, 'reps,load', 'total', { metric: null, range: '3m' }, TODAY);
  awayMonth.series.length === 2 &&
  awayMonth.trend === null &&
  awayMonth.phrase === null &&
  awayMonth.rangePhrase === null &&
  awayMonth.headline?.label === 'Latest · away gym' &&
  awayQuarter.series.length === 3 &&
  phraseText(awayQuarter.phrase) === '+3% on the previous session' &&
  awayQuarter.rangePhrase === null &&
  awayQuarter.headline?.label === 'Latest at home'
    ? ok('only away sessions in range: no direction line, the away figure marked; one home session brings the row’s figure back')
    : bad(
        'away-only range',
        JSON.stringify([awayMonth.phrase, awayMonth.headline, awayQuarter.phrase, awayQuarter.headline])
      );
  const picked = view('1y', 'top_weight');
  picked.range === '1y' && picked.metric === 'top_weight' && picked.series.length === 6
    ? ok('a picked range holds across a change of metric')
    : bad('picked range', JSON.stringify({ range: picked.range, metric: picked.metric }));

  // --- when a range holds fewer than two --------------------------------------
  const curl = (weightKg) => ({ exercise: 'Barbell Curl', exerciseId: 'barbell-curl', reps: 8, weightKg });
  logWorkout(db, { date: shiftISODate(TODAY, -70), kind: 'strength' }, [curl(30)]);
  logWorkout(db, { date: shiftISODate(TODAY, -40), kind: 'strength' }, [curl(32)]);
  const curlRows = workingSets(db, 'barbell-curl');
  const noneThisMonth = trendView(curlRows, 'reps,load', 'total', { metric: null, range: '1m' }, TODAY);
  noneThisMonth.headline === null &&
  noneThisMonth.phrase === null &&
  noneThisMonth.rangePhrase === null &&
  noneThisMonth.ranges.length === 4 &&
  noneThisMonth.emptyNote === 'Nothing to plot in the last month. Choose a longer range.'
    ? ok('1M with no session in it: no chart, the chips stay, and the note names the range and the way out')
    : bad('empty 1m', JSON.stringify(noneThisMonth));
  logWorkout(db, { date: shiftISODate(TODAY, -3), kind: 'strength' }, [curl(33)]);
  trendRangeEmptyNote('e1rm', workingSets(db, 'barbell-curl'), '1m', TODAY) ===
  'One session to plot in the last month; a trend needs two. Choose a longer range.'
    ? ok('…with one session in it, it says one, and that a trend needs two')
    : bad('one in 1m', trendRangeEmptyNote('e1rm', workingSets(db, 'barbell-curl'), '1m', TODAY));
  const lone = trendView(
    workingSets(db, 'dumbbell-curl'),
    'reps,load',
    'per_hand',
    { metric: null, range: null },
    TODAY
  );
  logWorkout(db, { date: shiftISODate(TODAY, -2), kind: 'strength' }, [
    { exercise: 'Dumbbell Curl', exerciseId: 'dumbbell-curl', reps: 10, weightKg: 12 },
  ]);
  const single = trendView(
    workingSets(db, 'dumbbell-curl'),
    'reps,load',
    'per_hand',
    { metric: null, range: '1m' },
    TODAY
  );
  lone.ranges.length === 0 &&
  lone.emptyNote === trendEmptyNote(lone.metric, []) &&
  single.ranges.length === 0 &&
  single.emptyNote === 'An estimated-1RM trend needs two weighted sessions.'
    ? ok('fewer than two sessions in all: no range chips, and the note is about the metric, not the range')
    : bad('no ranges', JSON.stringify([lone.ranges, lone.emptyNote, single.emptyNote]));
  trendExtent([], TODAY) === null &&
  trendExtent(pts([3, 1]), TODAY) === 'Tue – Yesterday · 2 sessions' &&
  trendExtent(pts([40, 0]), TODAY) === 'Aug 16 – Today · 2 sessions'
    ? ok('the extent line: none under two points; the hub’s day words, no year inside this one')
    : bad('extent', `${trendExtent(pts([3, 1]), TODAY)} | ${trendExtent(pts([40, 0]), TODAY)}`);
}

console.log('15. item 87 — the overload mark, and one stall rule for the mark and the deload');
{
  // docs/spikes/pr-vs-overload.md, "Three worked examples". Epley on reps +
  // RIR, the engine's own strength. Every lift here is a compound: 6–10.
  const TODAY = '2026-10-21';
  const R = { low: 6, high: 10 };
  const kg = { ...DEFAULT_UNIT_PREFERENCES, weight: 'kg' };
  const lift = { measures: 'reps,load', basis: 'total', repRange: R };
  const top = (i, weightKg, reps, rpe, extra = {}) => ({
    workoutId: `w${i}`,
    date: shiftISODate(TODAY, -3 * (10 - i)),
    weightKg,
    reps,
    rpe,
    ...extra,
  });
  const mark = (sessions, movement = lift, today = TODAY) =>
    overloadMarkOf(sessions, movement, today);
  const engine = (sessions) =>
    suggestProgression({ sessions, repRange: R, incrementKg: 2.5 / 2.2046226218 });

  // --- 1. Bench press: the load jump ------------------------------------------
  const bench = [
    top(1, 80, 8, 8),
    top(2, 80, 9, 8),
    top(3, 80, 10, 8.5),
    top(4, 82.5, 6, 8),
    top(5, 82.5, 7, 8),
  ];
  mark(bench.slice(0, 2)) === null
    ? ok('bench: two sessions are too few for a mark')
    : bad('two sessions', JSON.stringify(mark(bench.slice(0, 2))));
  mark(bench.slice(0, 3))?.mark === 'progressing' &&
  mark(bench.slice(0, 4))?.mark === 'progressing' &&
  mark(bench)?.mark === 'progressing'
    ? ok('bench: S3, S4 and S5 all read Progressing')
    : bad('bench marks', JSON.stringify([3, 4, 5].map((n) => mark(bench.slice(0, n))?.mark)));
  const s4 = bench[3];
  advanceRule(s4, bench[2], R) === 1 &&
  advanceRule(s4, bench[1], R) === 1 &&
  advanceRule(s4, bench[0], R) === 1 &&
  sessionAdvanced(s4, bench.slice(0, 3), R)
    ? ok('bench S4 (82.5 × 6) advances by rule 1 on each of the three before it')
    : bad('rule 1');
  // The arrow the mark replaces: S4's e1RM is down on the mean of the three before it.
  const e = (t) => t.weightKg * (1 + (t.reps + 10 - t.rpe) / 30);
  const arrow = trendOf(
    bench.slice(0, 4).map((t) => ({ workoutId: t.workoutId, date: t.date, value: e(t) }))
  );
  arrow?.direction === 'down' && Math.round(arrow.changePct) === -4
    ? ok('…on the very session the old hub token read −4%')
    : bad('arrow', JSON.stringify(arrow));
  advanceRule(bench[4], bench[3], R) === 2 &&
  phraseText(advanceParts(bench[4], bench[3], R, kg)) === '+1 rep at 82.5 kg' &&
  phraseText(advanceParts(s4, bench[2], R, kg)) === '+2.5 kg for 6 reps'
    ? ok('bench: S5 is "+1 rep at 82.5 kg" (rule 2), S4 "+2.5 kg for 6 reps" (rule 1)')
    : bad('advance words', phraseText(advanceParts(bench[4], bench[3], R, kg) ?? []));
  const benchNext = engine(bench);
  benchNext.kind === 'hold' &&
  near(benchNext.targetWeightKg, 82.5, 0.01) &&
  benchNext.targetReps === 8
    ? ok('…and the engine agrees throughout: at S5 its target is 82.5 × 8')
    : bad('bench engine', JSON.stringify(benchNext));
  phraseText(overloadLineParts(mark(bench), R, { weightKg: 82.5, reps: 8 }, kg)) ===
  'last session +1 rep at 82.5 kg · next: 82.5 kg × 8'
    ? ok('detail’s line: "Progressing · last session +1 rep at 82.5 kg · next: 82.5 kg × 8"')
    : bad('progressing line', phraseText(overloadLineParts(mark(bench), R, null, kg)));
  const benchAdvanced = advancedSessionIds(bench, lift);
  [...benchAdvanced].sort().join() === 'w2,w3,w4,w5'
    ? ok('History marks S2–S5 ADVANCED, never the first session')
    : bad('advanced ids', [...benchAdvanced].join());

  // --- 2. Overhead press: the zig-zag stall -----------------------------------
  const ohp = [top(1, 50, 7, 9), top(2, 50, 7, 9.5), top(3, 50, 6, 9), top(4, 50, 7, 9.5)];
  const at3 = mark(ohp.slice(0, 3));
  const at4 = mark(ohp);
  at3?.mark === 'stalled' && at3.sinceBest === 2 && at4?.mark === 'stalled' && at4.sinceBest === 3
    ? ok('ohp: Stalled at S3 (2 since the best) and at S4 (3 since)')
    : bad('ohp marks', JSON.stringify([at3, at4]));
  advanceRule(ohp[3], ohp[2], R) === 2 && advanceRule(ohp[3], ohp[1], R) === null
    ? ok('…S4’s rebound beats S3 and not S2: a rebound is not a new best')
    : bad('rebound');
  // The old rule: "any of the last three beat the one before it" — 62.5 > 61.7.
  const strengths = ohp.slice(-3).map(e);
  const oldImproved = strengths.some((v, i) => i > 0 && v > strengths[i - 1] + 1e-6);
  const ohpNext = engine(ohp);
  oldImproved &&
  ohpNext.kind === 'deload' &&
  near(ohpNext.targetWeightKg, 45, 0.01) &&
  ohpNext.targetReps === 6
    ? ok('THE CHANGE: the zig-zag now deloads to 45 × 6, where the old rule held 50 × 8')
    : bad('zig-zag deload', JSON.stringify(ohpNext));
  const ohpTarget = setTargetOf(ohpNext, R.high);
  phraseText(overloadLineParts(at4, R, targetFigure(ohpTarget, kg, 'total'), kg)) ===
  'no new best in 3 sessions · next: 45 kg × 6'
    ? ok('detail’s line: "Stalled · no new best in 3 sessions · next: 45 kg × 6"')
    : bad('stalled line', phraseText(overloadLineParts(at4, R, null, kg)));
  advancedSessionIds(ohp, lift).size === 0
    ? ok('History marks none of the four ADVANCED')
    : bad('ohp advanced');

  // --- 3. Romanian deadlift: a PR while stalled -------------------------------
  const rdl = [top(1, 100, 8, 8), top(2, 100, 8, 8.5), top(3, 100, 7, 8), top(4, 100, 8, 8)];
  const rdlMark = mark(rdl);
  rdlMark?.mark === 'stalled' && rdlMark.sinceBest === 3
    ? ok('rdl: S4 is Stalled, 3 sessions since the best')
    : bad('rdl mark', JSON.stringify(rdlMark));
  advanceRule(rdl[3], rdl[1], R) === 3 &&
  advanceRule(rdl[3], rdl[2], R) === 2 &&
  advanceRule(rdl[3], rdl[0], R) === null
    ? ok('…S4 beats S2 by rule 3 (+1.3%) and S3 by rule 2, but only equals S1: no advance')
    : bad('rdl rules');
  // The PR rule this replaced stamps S4 for its volume. (The spike's table also
  // lists session reps, a record ARC keeps only for a movement with no load.)
  const rdlRows = [
    [3, [7, 7, 7]],
    [2, [8, 7, 7]],
    [1, [8, 8, 7]],
  ].flatMap(([i, reps]) =>
    reps.map((r) => ({
      workout_id: `w${i}`,
      date: rdl[i - 1].date,
      reps: r,
      weight_kg: 100,
      rpe: null,
      set_type: 'normal',
      duration_sec: null,
      distance_m: null,
      away: 0,
    }))
  );
  const rdlSet = (reps) => ({
    weightKg: 100,
    reps,
    rpe: null,
    setType: 'normal',
    durationSec: null,
    distanceM: null,
  });
  recordsBeaten(rdlSet(8), rdlRows, [rdlSet(8), rdlSet(8)], {
    away: false,
    measures: 'reps,load',
    basis: 'total',
  }).join() === 'session_volume'
    ? ok(
        '…while the PR rule would have stamped a session-volume PR on the same lift: two verdicts, retired'
      )
    : bad(
        'rdl PR',
        recordsBeaten(rdlSet(8), rdlRows, [rdlSet(8), rdlSet(8)], {
          away: false,
          measures: 'reps,load',
          basis: 'total',
        }).join()
      );

  // --- the shared predicate: Stalled is exactly the engine's deload ---------
  const disagree = [];
  for (const [name, series] of [
    ['bench', bench],
    ['ohp', ohp],
    ['rdl', rdl],
  ]) {
    for (let n = 1; n <= series.length; n++) {
      const prefix = series.slice(0, n);
      const stalled = mark(prefix)?.mark === 'stalled';
      if (stalled !== (engine(prefix).kind === 'deload') || stalled !== isStalled(prefix, R)) {
        disagree.push(`${name}@${n}`);
      }
    }
  }
  disagree.length === 0
    ? ok('on every prefix of all three examples, Stalled ⇔ the engine deloads ⇔ isStalled')
    : bad('mark and engine disagree', disagree.join());
  // The second change rule 1 makes: the old rule deloaded on the session of a
  // load jump (no e1RM gain across 80 × 9, 80 × 9, 82.5 × 6). It is an advance.
  const jump = [top(1, 80, 9, null), top(2, 80, 9, null), top(3, 82.5, 6, null)];
  engine(jump).kind === 'hold' && mark(jump)?.mark === 'progressing'
    ? ok('a load jump held in range is Progressing, and the engine holds rather than deloading it')
    : bad('jump', JSON.stringify([engine(jump), mark(jump)]));

  // --- holding --------------------------------------------------------------
  const flat = [top(1, 80, 8, null), top(2, 80, 9, null), top(3, 80, 9, null)];
  const h1 = mark(flat);
  h1?.mark === 'holding' &&
  h1.sinceBest === 1 &&
  phraseText(overloadLineParts(h1, R, null, kg)) === 'no new best last session'
    ? ok('Holding: one session since the best — "no new best last session"')
    : bad('holding 1', JSON.stringify(h1));
  const topped = [
    top(1, 80, 8, null),
    top(2, 80, 10, 10),
    top(3, 80, 9, null),
    top(4, 80, 9, null),
  ];
  const h2 = mark(topped);
  h2?.mark === 'holding' && h2.sinceBest === 2 && engine(topped).kind === 'hold'
    ? ok('Holding, not Stalled, two since the best when one of the last three reached the top')
    : bad('holding at top', JSON.stringify([h2, engine(topped)]));

  // --- the three rules' edges -----------------------------------------------
  advanceRule(top(2, 80, 9, 10), top(1, 80, 8, 7), R) === null
    ? ok('rule 2 refuses a grinder: 80 × 9 @ 10 does not out-rank 80 × 8 @ 7')
    : bad('grinder');
  advanceRule(top(2, 82.5, 5, 8), top(1, 80, 10, 9), R) === null
    ? ok('rule 1 needs the reps in range: 82.5 × 5 after 80 × 10 is no advance')
    : bad('rule 1 below range');
  const lighter = advanceRule(top(2, 70, 14, 8), top(1, 80, 6, 8), R);
  lighter === 3 &&
  phraseText(advanceParts(top(2, 70, 14, 8), top(1, 80, 6, 8), R, kg)) === 'e1RM +6%'
    ? ok('rule 3: a lighter load for many more reps is "e1RM +6%"')
    : bad('rule 3', String(lighter));
  advanceRule(top(2, 100, 8, 8), top(1, 100, 8, 8), R) === null
    ? ok('the same set again is not an advance')
    : bad('equal set');

  // --- when there is no mark ------------------------------------------------
  mark(ohp, lift, shiftISODate(ohp[3].date, 42))?.mark === 'stalled' &&
  mark(ohp, lift, shiftISODate(ohp[3].date, 43)) === null
    ? ok('a mark 42 days after the last session; none at 43')
    : bad('stale window');
  mark(ohp, { ...lift, basis: 'assisted' }) === null &&
  mark(ohp, { ...lift, measures: 'reps,load,distance' }) === null &&
  mark(ohp, { ...lift, measures: 'time' }) === null
    ? ok('no mark for an assisted movement, anything covering distance, or a hold with no reps')
    : bad('excluded movements');
  const withAway = [...ohp, top(5, 60, 10, 7, { away: true })];
  const awayMark = mark(withAway);
  awayMark?.mark === 'stalled' && awayMark.sinceBest === 3 && engine(withAway).kind === 'deload'
    ? ok('an away session after the stall changes nothing: still Stalled, still a deload')
    : bad('away', JSON.stringify(awayMark));

  // --- reps alone: rule 2 with the load at zero ------------------------------
  const body = { measures: 'reps,load', basis: 'bodyweight_plus', repRange: R };
  const pull = (i, reps) => top(i, null, reps, null);
  mark([pull(1, 6), pull(2, 7), pull(3, 8)], body)?.mark === 'progressing' &&
  mark([pull(1, 8), pull(2, 9), pull(3, 8), pull(4, 8)], body)?.mark === 'stalled'
    ? ok(
        'a pull-up never logged with added weight is read on reps: 6 · 7 · 8 Progressing, 8 · 9 · 8 · 8 Stalled'
      )
    : bad('reps-only');
  phraseText(advanceParts(pull(2, 9), pull(1, 7), R, kg)) === '+2 reps'
    ? ok('…and its advance reads "+2 reps"')
    : bad('reps-only words');

  // --- the live logger's line -----------------------------------------------
  const history = bench.slice(0, 4);
  const live = (w, r, rpe) => ({ date: TODAY, weightKg: w, reps: r, rpe });
  phraseText(liveAdvanceOf(live(82.5, 7, 8), history, lift, kg) ?? []) === '+1 rep at 82.5 kg' &&
  liveAdvanceOf(live(82.5, 6, 8), history, lift, kg) === null &&
  liveAdvanceOf(live(82.5, 7, 8), [], lift, kg) === null &&
  liveAdvanceOf(live(null, 7, 8), history, lift, kg) === null &&
  liveAdvanceOf(live(82.5, 7, 8), history, { ...lift, basis: 'assisted' }, kg) === null
    ? ok(
        'live: 82.5 × 7 is "+1 rep at 82.5 kg"; the same 82.5 × 6, no history, a blank load, assisted: nothing'
      )
    : bad('live advance', phraseText(liveAdvanceOf(live(82.5, 7, 8), history, lift, kg) ?? []));
  const typed = (key, weight, reps, rpe, extra = {}) => ({
    key,
    weight: String(weight),
    reps: String(reps),
    rpe: String(rpe),
    time: '',
    distance: '',
    setType: 'normal',
    done: true,
    ...extra,
  });
  const blocks = [
    {
      key: 1,
      exerciseId: 'bench',
      measures: 'reps,load',
      mechanic: 'compound',
      sets: [typed(11, 82.5, 6, 8), typed(12, 100, 10, 5, { setType: 'warmup' })],
    },
    {
      key: 2,
      exerciseId: 'row',
      measures: 'reps,load',
      mechanic: 'compound',
      sets: [typed(21, 70, 8, 8)],
    },
    {
      key: 3,
      exerciseId: 'bench',
      measures: 'reps,load',
      mechanic: 'compound',
      sets: [typed(31, 82.5, 7, 8), typed(32, 90, 8, 8, { done: false })],
    },
  ];
  const lines = (over = {}) =>
    liveAdvanceLines({
      blocks,
      history: new Map([['bench', history]]),
      bases: new Map([['bench', 'total']]),
      away: false,
      editing: false,
      units: kg,
      today: TODAY,
      ...over,
    });
  const drawn = lines();
  [...drawn.keys()].join() === '3' && phraseText(drawn.get(3)) === '+1 rep at 82.5 kg'
    ? ok(
        'bench → row → bench: one line, on the block holding the best set; a warm-up and an open set are not it; the row has no history'
      )
    : bad('live lines', JSON.stringify([...drawn.entries()]));
  lines({ away: true }).size === 0 && lines({ editing: true }).size === 0
    ? ok('…and no line away, or while editing a stored session')
    : bad('live lines refused');

  // --- through the database: the hub row, the shared assembly ---------------
  const { db, raw } = freshDb();
  const press = (reps, rpe) => ({
    exercise: 'Overhead Press',
    exerciseId: 'overhead-press',
    reps,
    weightKg: 50,
    rpe,
  });
  for (const t of ohp) {
    logAt(db, raw, `${t.date}T17:00:00.000Z`, t.date, 'A', 'strength', [
      press(t.reps, t.rpe),
      press(t.reps - 1, t.rpe),
    ]);
  }
  const row = trainedExercises(db, TODAY).find((x) => x.exerciseId === 'overhead-press');
  const ex = getExercise(db, 'overhead-press');
  const fromRows = overloadMarkFrom(workingSets(db, 'overhead-press'), ex, TODAY);
  row?.overload?.mark === 'stalled' &&
  row.overload.sinceBest === 3 &&
  fromRows?.mark === 'stalled' &&
  suggestProgression({
    sessions: exerciseSessionTops(db, 'overhead-press'),
    repRange: R,
    incrementKg: 1,
  }).kind === 'deload'
    ? ok('logged: the hub row, the shared assembly and the engine all read the zig-zag as a stall')
    : bad('db stall', JSON.stringify([row?.overload, fromRows]));
  sinceBestOf([], R) === 0 ? ok('sinceBestOf of nothing is 0') : bad('empty sinceBest');
}

console.log('16. after a deload the rebuild is compared with itself (2026-10-21 review)');
{
  // The review's repro: three flat 100 × 6 sessions deload to 90, and he then
  // adds a rep a session at 90. Compared with the heavier 100s, every rebuild
  // session read as no new best: the engine answered "deload 81 × 6" three
  // times and the mark read Stalled while he was progressing.
  const TODAY = '2026-10-21';
  const R = { low: 6, high: 10 };
  const lift = { measures: 'reps,load', basis: 'total', repRange: R };
  const top = (i, weightKg, reps, rpe) => ({
    workoutId: `d${i}`,
    date: shiftISODate(TODAY, -2 * (10 - i)),
    weightKg,
    reps,
    rpe,
  });
  const engine = (sessions) => suggestProgression({ sessions, repRange: R, incrementKg: 2.5 });
  const series = [
    top(1, 100, 6, 9),
    top(2, 100, 6, 9),
    top(3, 100, 6, 9),
    top(4, 90, 6, 8),
    top(5, 90, 7, 8),
    top(6, 90, 8, 8),
  ];
  const at = (n) => engine(series.slice(0, n));
  const markAt = (n) => overloadMarkOf(series.slice(0, n), lift, TODAY);
  at(3).kind === 'deload' && near(at(3).targetWeightKg, 90, 0.01)
    ? ok('the flat stall still deloads to 90 × 6')
    : bad('stall', JSON.stringify(at(3)));
  const holds = [4, 5, 6].map((n) => [at(n).kind, at(n).targetWeightKg, at(n).targetReps]);
  JSON.stringify(holds) === JSON.stringify([
    ['hold', 90, 7],
    ['hold', 90, 8],
    ['hold', 90, 9],
  ])
    ? ok('90 × 6, 90 × 7, 90 × 8 each hold the load and chase a rep, not "deload 81 × 6"')
    : bad('rebuild engine', JSON.stringify(holds));
  markAt(4)?.mark === 'holding' &&
  markAt(5)?.mark === 'progressing' &&
  markAt(5)?.sinceBest === 0 &&
  markAt(6)?.mark === 'progressing' &&
  markAt(6)?.sinceBest === 0
    ? ok('the mark: Holding on the deload session, then Progressing at 90 × 7 and 90 × 8')
    : bad('rebuild mark', JSON.stringify([4, 5, 6].map((n) => markAt(n))));
  blockStart(series) === 3 && blockStart(series.slice(0, 3)) === 0
    ? ok('blockStart is the deload session (a ≥5% drop), 0 with none')
    : bad('blockStart', blockStart(series));
  !sessionAdvanced(series[3], series.slice(0, 3), R) &&
  sessionAdvanced(series[4], series.slice(0, 4), R) &&
  sessionAdvanced(top(4, 90, 12, 8), series.slice(0, 3), R)
    ? ok('the deload itself is no advance; 90 × 7 beats it; a lighter load for clearly more (90 × 12) still is')
    : bad('drop judged');
  const ids = advancedSessionIds(series, lift);
  ids.has('d5') && ids.has('d6') && !ids.has('d4')
    ? ok('History marks 90 × 7 and 90 × 8 ADVANCED, and not the deload')
    : bad('history', JSON.stringify([...ids]));
  const disagree = [];
  for (let n = 1; n <= series.length; n++) {
    const prefix = series.slice(0, n);
    const stalled = overloadMarkOf(prefix, lift, TODAY)?.mark === 'stalled';
    if (stalled !== (engine(prefix).kind === 'deload') || stalled !== isStalled(prefix, R)) {
      disagree.push(n);
    }
  }
  disagree.length === 0
    ? ok('on every prefix, Stalled ⇔ the engine deloads ⇔ isStalled')
    : bad('rebuild disagreement', disagree.join());
  // The rebuild still stalls on its own: three flat sessions at 90 deload again.
  const flatRebuild = [...series.slice(0, 4), top(5, 90, 6, 8), top(6, 90, 6, 8)];
  engine(flatRebuild).kind === 'deload' &&
  near(engine(flatRebuild).targetWeightKg, 81, 0.01) &&
  overloadMarkOf(flatRebuild, lift, TODAY)?.mark === 'stalled'
    ? ok('a rebuild that stalls for three sessions of its own deloads again, to 81 × 6')
    : bad('rebuild stall', JSON.stringify(engine(flatRebuild)));
  // A small drop (plate rounding, a kg/lb round trip) is not a new block.
  blockStart([top(1, 100, 6, 9), top(2, 97.5, 6, 9), top(3, 97.5, 6, 9)]) === 0
    ? ok('a 2.5% drop does not start a block')
    : bad('small drop');
}

console.log('17. the engine and the mark read the same home series (2026-10-21 review)');
{
  // The engine used to take the last 12 sessions and then drop the away ones,
  // while the mark reads every home session. Ten away sessions after a real
  // stall left the engine two home sessions (no stall: hold) while the mark
  // read three (Stalled).
  const { db, raw } = freshDb();
  const TODAY = todayISODate();
  const press = (reps, weightKg) => ({
    exercise: 'Overhead Press',
    exerciseId: 'overhead-press',
    reps,
    weightKg,
    rpe: 9,
  });
  for (const d of [-40, -38, -36]) {
    const date = shiftISODate(TODAY, d);
    logAt(db, raw, `${date}T17:00:00.000Z`, date, 'Home', 'strength', [press(6, 50)]);
  }
  for (let k = 0; k < 10; k++) {
    const date = shiftISODate(TODAY, -34 + 2 * k);
    logAt(db, raw, `${date}T17:00:00.000Z`, date, 'Away', 'strength', [press(6, 40)], true);
  }
  const ex = getExercise(db, 'overhead-press');
  const mark = overloadMarkFrom(workingSets(db, 'overhead-press'), ex, TODAY);
  const next = progressionFor(db, ex);
  mark?.mark === 'stalled' && next.kind === 'deload' && near(next.targetWeightKg, 45, 0.01)
    ? ok('ten away sessions after a stall: the mark reads Stalled and the engine deloads 50 → 45')
    : bad('engine window', JSON.stringify([mark?.mark, next]));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
