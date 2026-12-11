/**
 * Headless test of the Log-tab data layer — the command parser, the metric
 * registry conversions + range validation, and the capture repository
 * (logs.ts) — against real SQLite via node:sqlite. Mirrors
 * db/data-layer.test.mjs; op-sqlite is never loaded. Run: npm run db:test.
 *
 * §13 proves screen time is removed (round 4 K2, docs/screen-time.md); it
 * held screen time's own tests, §13–§21, from 2026-09-25.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import { redirectSystemPath } from '../app/+native-intent.ts';

import { localDayUtcRange, shiftISODate, todayISODate } from '../src/lib/db/date.ts';
import { migrate } from '../src/lib/db/migrate.ts';
import { MIGRATIONS } from '../src/lib/db/migrations.generated.ts';
import {
  correctCapture,
  getCapture,
  listEntriesOn,
  listTodayEntries,
  logCapture,
  logMetric,
  logNote,
  recentSummary,
} from '../src/lib/db/repositories/logs.ts';
import { listMission } from '../src/lib/db/repositories/mission.ts';
import { logSymptom } from '../src/lib/db/repositories/symptoms.ts';
import {
  getPreferences,
  setHealthSyncEnabled,
  setUnitPreference,
} from '../src/lib/db/repositories/user.ts';
import {
  editLogCapture,
  logMetricCapture,
  removeLogCapture,
  restoreLogCapture,
} from '../src/lib/health/publish.ts';
import {
  captureDraft,
  captureDraftPatch,
  openCaptureEdit,
  saveCaptureEdit,
} from '../src/lib/log/capture-edit.ts';
import { removeCaptureWithUndo } from '../src/lib/log/capture-undo.ts';
import { closeUndo, currentUndo, runUndo } from '../src/lib/nutrition/undo-store.ts';
import { ensureTodaySeeded } from '../src/lib/db/seed.ts';
import {
  formatCanonical,
  isLoggableCanonical,
  METRICS,
  metricByKey,
} from '../src/lib/log/metrics.ts';
import { isWholeMetricLine, parseCommand } from '../src/lib/log/parse.ts';
import {
  ARC_INTENTS_MODULE,
  QUICK_LOG_EVENT,
  QUICK_LOG_ROUTE,
  createQuickLaunchLedger,
  isFreshRequest,
  isQuickLink,
  requestQuickLaunch,
  routeQuickLaunches,
} from '../src/lib/log/quick-launch.ts';
import { quickLineAction } from '../src/lib/log/quick-line.ts';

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
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-6;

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

const TODAY = todayISODate();
const SEED = [
  {
    id: 'a',
    title: 'AM stack',
    scheduledTime: '07:15',
    category: 'Supplements',
    status: 'pending',
  },
  { id: 'b', title: 'Zone 2', scheduledTime: '17:00', category: 'Training', status: 'pending' },
];

console.log('1. parseCommand: notes vs. structured metrics (single-value)');
{
  const note = parseCommand('felt unusually sharp after morning light');
  note.kind === 'note' && note.text === 'felt unusually sharp after morning light'
    ? ok('free text with no metric → note (verbatim)')
    : bad('note passthrough', JSON.stringify(note));

  const w = parseCommand('weight 178');
  w.kind === 'metric' &&
  w.metric === 'weight' &&
  w.display === 178 &&
  near(w.canonical, 178 / 2.2046226218)
    ? ok('"weight 178" → weight, canonical kg')
    : bad('keyword weight', JSON.stringify(w));

  const wl = parseCommand('178 lb');
  wl.kind === 'metric' && wl.metric === 'weight' && near(wl.canonical, 178 / 2.2046226218)
    ? ok('"178 lb" → weight via unit inference')
    : bad('lb inference', JSON.stringify(wl));

  const wk = parseCommand('82 kg');
  wk.kind === 'metric' && wk.metric === 'weight' && near(wk.canonical, 82)
    ? ok('"82 kg" → weight, kg passed straight to canonical')
    : bad('kg passthrough', JSON.stringify(wk));

  // Unit preference: a BARE number is read in the user's display unit (the keypad
  // does the same), so the two Log-tab write paths never disagree. An explicit
  // unit token always wins over the preference.
  const KG_PREFS = { weight: 'kg', distance: 'km', volume: 'ml', length: 'cm', temperature: 'C' };
  const wkgPref = parseCommand('weight 80', KG_PREFS);
  wkgPref.kind === 'metric' && near(wkgPref.canonical, 80)
    ? ok('"weight 80" under kg preference → 80 kg canonical (not 36.3)')
    : bad('kg-pref bare weight', JSON.stringify(wkgPref));
  const wlbDefault = parseCommand('weight 80');
  wlbDefault.kind === 'metric' && near(wlbDefault.canonical, 80 / 2.2046226218)
    ? ok('"weight 80" with no preference → 80 lb canonical (imperial default unchanged)')
    : bad('default bare weight', JSON.stringify(wlbDefault));
  const wExplicit = parseCommand('180 lb', KG_PREFS);
  wExplicit.kind === 'metric' && near(wExplicit.canonical, 180 / 2.2046226218)
    ? ok('"180 lb" ignores the kg preference — an explicit unit wins')
    : bad('explicit over pref', JSON.stringify(wExplicit));
  const water20 = parseCommand('water 20', KG_PREFS);
  water20.kind === 'metric' && water20.metric === 'water' && near(water20.canonical, 20)
    ? ok('"water 20" under ml preference → 20 ml canonical (not 591 ml as oz)')
    : bad('ml-pref bare water', JSON.stringify(water20));

  const hrv = parseCommand('hrv 48');
  hrv.kind === 'metric' && hrv.metric === 'hrv' && near(hrv.canonical, 48)
    ? ok('"hrv 48" → hrv')
    : bad('hrv', JSON.stringify(hrv));

  const rhr = parseCommand('48 bpm');
  rhr.kind === 'metric' && rhr.metric === 'rhr'
    ? ok('"48 bpm" → resting HR via unit inference')
    : bad('bpm inference', JSON.stringify(rhr));

  const water = parseCommand('16 oz water');
  water.kind === 'metric' && water.metric === 'water' && near(water.canonical, 16 * 29.5735295625)
    ? ok('"16 oz water" → water, canonical ml')
    : bad('water parse', JSON.stringify(water));

  const bodyFat = parseCommand('body fat 15%');
  bodyFat.kind === 'metric' && bodyFat.metric === 'body_fat' && bodyFat.display === 15
    ? ok('"body fat 15%" → body-fat (space keyword variant)')
    : bad('body fat keyword', JSON.stringify(bodyFat));

  const meal = parseCommand('ate eggs + oats 45g protein');
  meal.kind === 'note'
    ? ok('rich food text → note (rich parse defers to the Coach)')
    : bad('meal → note', JSON.stringify(meal));
}

console.log('2. parseCommand: ADJACENCY — the number must be bound to the keyword/unit');
{
  const multi = parseCommand('took 2 pills, weight 181');
  multi.kind === 'metric' && multi.metric === 'weight' && multi.display === 181
    ? ok('"took 2 pills, weight 181" → weight 181 (adjacent), not the leading 2')
    : bad('adjacency weight', JSON.stringify(multi));

  const multi2 = parseCommand('ran 5k then hrv 48');
  multi2.kind === 'metric' && multi2.metric === 'hrv' && multi2.display === 48
    ? ok('"ran 5k then hrv 48" → hrv 48, not the leading 5')
    : bad('adjacency hrv', JSON.stringify(multi2));

  const dose = parseCommand('took 2 capsules dose 500 mg');
  dose.kind === 'metric' && dose.metric === 'dose' && dose.display === 500
    ? ok('"...dose 500 mg" → dose 500 (adjacent), not the leading 2')
    : bad('adjacency dose', JSON.stringify(dose));

  const distantWater = parseCommand('great water views today, walked 5 miles');
  distantWater.kind === 'note'
    ? ok('a note with "water" + a distant number stays a note (not 5 oz)')
    : bad('distant water', JSON.stringify(distantWater));

  const distantResting = parseCommand('resting hr felt low, slept 8 hrs');
  distantResting.kind === 'note'
    ? ok('a note with "resting" + a distant number stays a note (not 8 bpm)')
    : bad('distant resting', JSON.stringify(distantResting));

  const ambiguous = parseCommand('meditate 20 in the morning');
  ambiguous.kind === 'note'
    ? ok('"20 in the morning" stays a note ("in" never implies waist)')
    : bad('ambiguous unit guard', JSON.stringify(ambiguous));

  const negative = parseCommand('weight -5');
  negative.kind === 'note'
    ? ok('"weight -5" → note (a leading minus is not consumed as a value)')
    : bad('negative weight', JSON.stringify(negative));

  // Valid variants that must still parse.
  const glued = parseCommand('180lb');
  glued.kind === 'metric' && glued.metric === 'weight'
    ? ok('"180lb" (unit glued to the number) → weight')
    : bad('glued lb', JSON.stringify(glued));
  for (const kw of ['weigh 178', 'bw 178']) {
    const r = parseCommand(kw);
    r.kind === 'metric' && r.metric === 'weight'
      ? ok(`"${kw}" → weight (keyword synonym)`)
      : bad('weight synonym ' + kw, JSON.stringify(r));
  }
  const waterKw = parseCommand('water 16');
  waterKw.kind === 'metric' && waterKw.metric === 'water'
    ? ok('"water 16" → water (keyword-first, no unit)')
    : bad('water 16', JSON.stringify(waterKw));
  const waistIn = parseCommand('waist 33 in');
  waistIn.kind === 'metric' && waistIn.metric === 'waist' && near(waistIn.canonical, 33 * 2.54)
    ? ok('"waist 33 in" → waist (in → cm)')
    : bad('waist in', JSON.stringify(waistIn));

  // Domain-collision guards: an ambiguous unit alone (no keyword) stays a note,
  // so food logs aren't misread as water/dose/waist.
  for (const [text, why] of [
    ['16 oz steak', 'oz alone does not imply water'],
    ['500 mg magnesium', 'mg alone does not imply a dose'],
    ['10 in', 'in alone does not imply waist'],
  ]) {
    parseCommand(text).kind === 'note'
      ? ok(`"${text}" stays a note (${why})`)
      : bad('collision guard ' + text, JSON.stringify(parseCommand(text)));
  }
}

console.log('3. metric registry: conversions round-trip and validate ranges');
{
  let allOk = true;
  for (const m of METRICS) {
    const display = 42.5;
    const back = m.fromCanonical(m.toCanonical(display));
    if (!near(back, display)) {
      allOk = false;
      bad(`round-trip ${m.key}`, `${display} -> ${back}`);
    }
  }
  if (allOk) ok('display → canonical → display is stable for every metric');

  formatCanonical(metricByKey('weight'), metricByKey('weight').toCanonical(180)) === '180.0 lb'
    ? ok('weight 180 lb survives the kg round-trip at display precision')
    : bad('weight display round-trip');
  formatCanonical(metricByKey('waist'), 84) === '33.1 in'
    ? ok('formatCanonical converts cm → in for display')
    : bad('waist format', formatCanonical(metricByKey('waist'), 84));

  const w = metricByKey('weight');
  const bf = metricByKey('body_fat');
  isLoggableCanonical(w, w.toCanonical(0)) === false ? ok('weight 0 rejected') : bad('weight 0');
  isLoggableCanonical(w, w.toCanonical(180)) === true
    ? ok('weight 180 allowed')
    : bad('weight 180');
  isLoggableCanonical(w, w.toCanonical(3000)) === false
    ? ok('weight 3000 lb (>1000 kg) rejected — would trip the CHECK')
    : bad('weight 3000');
  isLoggableCanonical(bf, 150) === false ? ok('body-fat 150% rejected') : bad('bf 150');
  isLoggableCanonical(bf, 20) === true ? ok('body-fat 20% allowed') : bad('bf 20');
}

console.log(
  '3b. the range guard is load-bearing, and the command path saves an out-of-range value as a note'
);
{
  const { db } = freshDb();
  const w = metricByKey('weight');
  const throws = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  // Prove the guard matters: unguarded, these trip a body_metrics CHECK and throw.
  throws(() => logMetric(db, TODAY, 'weight', w.toCanonical(3000)))
    ? ok('logMetric(weight 3000 lb) throws a CHECK violation without the guard')
    : bad('weight 3000 should throw at the DB');
  throws(() => logMetric(db, TODAY, 'body_fat', 150))
    ? ok('logMetric(body-fat 150) throws a CHECK violation without the guard')
    : bad('body-fat 150 should throw at the DB');

  // The command-field composition: parse → out of range → saved as a note.
  const parsed = parseCommand('bf 150');
  const metric = parsed.kind === 'metric' ? metricByKey(parsed.metric) : undefined;
  if (parsed.kind === 'metric' && metric && !isLoggableCanonical(metric, parsed.canonical)) {
    logNote(db, TODAY, 'bf 150');
    const feed = listTodayEntries(db);
    feed.length === 1 && feed[0].note === true && feed[0].title === 'bf 150'
      ? ok('an out-of-range command ("bf 150") is saved as a note — input preserved, no crash')
      : bad('bf 150 note fallback', JSON.stringify(feed));
  } else {
    bad('bf 150 should parse as an out-of-range metric');
  }
}

console.log('4. logNote: appears in the feed, absent from the mission');
{
  const { db } = freshDb();
  logNote(db, TODAY, 'best focus this week');
  const feed = listTodayEntries(db);
  feed.length === 1 && feed[0].note === true && feed[0].title === 'best focus this week'
    ? ok('note is in the feed, flagged as a note')
    : bad('note in feed', JSON.stringify(feed));
  listMission(db, TODAY).length === 0
    ? ok('note does NOT leak into Home’s mission (adhoc filtered)')
    : bad('note leaked to mission');
}

console.log('5. logMetric weight → body_metrics (canonical kg), feed renders lb');
{
  const { db, raw } = freshDb();
  logMetric(db, TODAY, 'weight', metricByKey('weight').toCanonical(180));
  const row = raw.prepare('SELECT weight_kg, source FROM body_metrics').get();
  row && near(row.weight_kg, 180 / 2.2046226218) && row.source === 'manual'
    ? ok('weight stored as canonical kg in body_metrics')
    : bad('body_metrics write', JSON.stringify(row));
  const feed = listTodayEntries(db);
  feed.length === 1 && feed[0].title === '180.0 lb' && feed[0].category === 'Weight'
    ? ok('feed renders it back as "180.0 lb"')
    : bad('weight feed render', JSON.stringify(feed));
}

console.log('5b. logMetric backdates a body metric onto its day, not today');
{
  const { db, raw } = freshDb();
  const BACKDATE = '2026-07-20';
  logMetric(db, BACKDATE, 'weight', metricByKey('weight').toCanonical(178));
  // measured_at is a UTC instant at local noon of the backdate; its LOCAL day
  // must equal the backdate (the pre-fix bug stamped today, corrupting the series).
  const back = raw.prepare('SELECT measured_at FROM body_metrics').get();
  back && todayISODate(new Date(back.measured_at)) === BACKDATE
    ? ok('a backdated weight stamps measured_at on the backdated local day')
    : bad('backdate measured_at', back && back.measured_at);
  // A same-day log still stamps the real current instant.
  logMetric(db, TODAY, 'weight', metricByKey('weight').toCanonical(179));
  const latest = raw
    .prepare('SELECT measured_at FROM body_metrics ORDER BY measured_at DESC LIMIT 1')
    .get();
  latest && todayISODate(new Date(latest.measured_at)) === TODAY
    ? ok("today's weight still stamps the current day")
    : bad('today measured_at', latest && latest.measured_at);
}

console.log('6. logMetric water → wearable_data (ml), recentSummary sums the day');
{
  const { db, raw } = freshDb();
  const oz = metricByKey('water').toCanonical(16);
  logMetric(db, TODAY, 'water', oz);
  logMetric(db, TODAY, 'water', oz);
  const rows = raw
    .prepare(
      "SELECT metric_type, unit, source_device FROM wearable_data WHERE metric_type='water_ml'"
    )
    .all();
  rows.length === 2 && rows[0].unit === 'ml' && rows[0].source_device === 'manual'
    ? ok('two manual water rows land in wearable_data as water_ml/ml')
    : bad('water rows', JSON.stringify(rows));
  const summary = recentSummary(db, 'water', TODAY);
  summary.includes('32 oz')
    ? ok(`recentSummary sums today's water → "${summary}"`)
    : bad('water summary', summary);
  const feed = listTodayEntries(db);
  feed.length === 2 && feed.every((f) => f.title === '16 oz' && f.category === 'Water')
    ? ok('each water capture shows as "16 oz" in the feed')
    : bad('water feed', JSON.stringify(feed));
}

console.log('7. logMetric dose → log_entries(type=metric), adhoc, off the mission');
{
  const { db, raw } = freshDb();
  logMetric(db, TODAY, 'dose', metricByKey('dose').toCanonical(500));
  const row = raw.prepare("SELECT type, title, value FROM log_entries WHERE type='metric'").get();
  row && row.title === '500 mg' && JSON.parse(row.value).adhoc === true
    ? ok('dose is a type=metric log_entry, marked adhoc')
    : bad('dose write', JSON.stringify(row));
  const feed = listTodayEntries(db);
  feed.length === 1 && feed[0].title === '500 mg' && feed[0].category === 'Dose'
    ? ok('dose renders as "500 mg" · Dose in the feed')
    : bad('dose feed', JSON.stringify(feed));
  listMission(db, TODAY).length === 0 ? ok('dose stays off the mission') : bad('dose leaked');
}

console.log('7b. logCapture (supplement / therapy) persists ad-hoc and labels the feed');
{
  const { db, raw } = freshDb();
  logCapture(db, TODAY, 'supplement', 'Creatine · 5 g', { protocol: true });
  logCapture(db, TODAY, 'therapy', 'Sauna · 20 min · 82°C');
  const rows = raw.prepare('SELECT type, title, value FROM log_entries ORDER BY type').all();
  rows.length === 2 &&
  rows[0].type === 'supplement' &&
  rows[0].title === 'Creatine · 5 g' &&
  JSON.parse(rows[0].value).adhoc === true &&
  JSON.parse(rows[0].value).protocol === true
    ? ok('supplement stored as an ad-hoc log_entry with the protocol flag')
    : bad('capture write', JSON.stringify(rows));
  const feed = listTodayEntries(db);
  const supp = feed.find((f) => f.title === 'Creatine · 5 g');
  const ther = feed.find((f) => f.title === 'Sauna · 20 min · 82°C');
  supp && supp.category === 'Supplements' && ther && ther.category === 'Therapies'
    ? ok('feed labels supplement → Supplements, therapy → Therapies')
    : bad('capture feed categories', JSON.stringify(feed));
  listMission(db, TODAY).length === 0
    ? ok('captures stay off the mission')
    : bad('capture leaked to mission');
}

console.log('8. feed is newest-first, and excludes seeded mission items');
{
  const { db, raw } = freshDb();
  ensureTodaySeeded(db, TODAY, SEED);
  logNote(db, TODAY, 'first');
  logNote(db, TODAY, 'second');
  raw.exec(
    `UPDATE log_entries SET created_at='2000-01-01T01:00:00.000Z' WHERE title='first' AND json_extract(value,'$.adhoc')=1`
  );
  raw.exec(
    `UPDATE log_entries SET created_at='2000-01-01T02:00:00.000Z' WHERE title='second' AND json_extract(value,'$.adhoc')=1`
  );
  const feed = listTodayEntries(db);
  feed.length === 2
    ? ok('feed shows only the 2 real captures, not the 2 seeded mission items')
    : bad('feed excludes seed', JSON.stringify(feed.map((f) => f.title)));
  feed[0].title === 'second' && feed[1].title === 'first'
    ? ok('feed is ordered newest-first')
    : bad('feed order', JSON.stringify(feed.map((f) => f.title)));
  listMission(db, TODAY).length === 2
    ? ok('the seeded mission is intact and unpolluted by captures')
    : bad('mission intact', listMission(db, TODAY).length);
}

console.log('9. a note logged BEFORE Home opens does not suppress the day’s seed');
{
  const { db } = freshDb();
  logNote(db, TODAY, 'early note from the Log tab'); // Log tab opened first
  ensureTodaySeeded(db, TODAY, SEED); // Home mounts afterwards
  listMission(db, TODAY).length === SEED.length
    ? ok('mission still seeds despite a prior ad-hoc note (countMissionEntries guard)')
    : bad('seed suppressed by prior note', listMission(db, TODAY).length);
  listTodayEntries(db).length === 1
    ? ok('and the note still shows in the feed')
    : bad('note lost after seed');
}

console.log('10. listTodayEntries respects the local-day UTC range for body_metrics');
{
  const { db, raw } = freshDb();
  const fixedNow = new Date('2026-07-20T12:00:00.000Z');
  const { startUtc, endUtc } = localDayUtcRange(fixedNow);
  const insideAt = startUtc; // first instant of the local day (inclusive bound)
  const beforeAt = new Date(Date.parse(startUtc) - 1000).toISOString(); // 1s before → excluded
  const ins = raw.prepare(
    `INSERT INTO body_metrics (id, measured_at, weight_kg, source) VALUES (?, ?, ?, 'manual')`
  );
  ins.run('in', insideAt, 80);
  ins.run('before', beforeAt, 81);
  ins.run('next', endUtc, 82); // first instant of the NEXT day (exclusive bound) → excluded
  const feed = listTodayEntries(db, fixedNow);
  feed.length === 1 && feed[0].id === 'in:weight_kg'
    ? ok(
        'only the body metric within [start, end) appears (both the earlier and next-day rows excluded)'
      )
    : bad('body_metrics range', JSON.stringify(feed));
}

console.log('11. one body_metrics row with 3 measurements fans out to 3 feed rows');
{
  const { db, raw } = freshDb();
  raw
    .prepare(
      `INSERT INTO body_metrics (id, measured_at, weight_kg, body_fat_pct, waist_cm, source)
       VALUES ('b', ?, 80, 15, 84, 'manual')`
    )
    .run(new Date().toISOString());
  const feed = listTodayEntries(db);
  const cats = feed.map((f) => f.category).sort();
  feed.length === 3 && JSON.stringify(cats) === JSON.stringify(['Body-fat', 'Waist', 'Weight'])
    ? ok('a multi-column body row emits one feed row per measurement')
    : bad('body fan-out', JSON.stringify(feed));
}

console.log('12. recentSummary is empty-safe');
{
  const { db } = freshDb();
  recentSummary(db, 'weight', TODAY) === 'No readings yet'
    ? ok('weight with no data → "No readings yet"')
    : bad('empty weight summary', recentSummary(db, 'weight', TODAY));
  recentSummary(db, 'hrv', TODAY).startsWith('No readings yet')
    ? ok('hrv with no data notes the Apple Health fallback')
    : bad('empty hrv summary', recentSummary(db, 'hrv', TODAY));
}

const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------------------
// 13. Screen time is removed (round 4 K2, 2026-12-11, docs/screen-time.md).
// §13–§21 tested it from 2026-09-25; what is left to prove is that it is gone
// from every door and that the rows already typed are left alone, unread.
console.log('13. screen time is removed: no grammar, no metric, no link, old rows left alone');
{
  ['screen 3h20', 'st 200', 'screen time 3h 20m', 'st: 3:20', '3h20 screen time'].every(
    (line) => parseCommand(line).kind === 'note'
  )
    ? ok('"screen 3h20", "st 200" and the rest of the old grammar are notes now')
    : bad('screen grammar still parses', parseCommand('st 200').kind);
  metricByKey('screen_time') === undefined
    ? ok('the metric registry has no screen_time (no keypad chip, no Quick add door)')
    : bad('screen_time still registered');
  const url = 'arc://log/screen-time?minutes=200&date=2026-09-24';
  redirectSystemPath({ path: url, initial: true }) === null &&
  redirectSystemPath({ path: '/log/screen-time?minutes=200&date=2026-09-24', initial: false }) === null &&
  redirectSystemPath({ path: '/log', initial: false }) === '/log'
    ? ok('an old Shortcut link is swallowed (nothing written, no not-found screen); other paths pass')
    : bad('native intent', String(redirectSystemPath({ path: url, initial: true })));
  const gone = [
    'src/lib/screen-time/entry.ts',
    'src/lib/screen-time/receipt-store.ts',
    'src/lib/db/repositories/screen-time.ts',
    'app/log/screen-time.tsx',
    'app/settings-screen-time.tsx',
    'src/components/log/screen-time-receipt.tsx',
  ].filter((p) => {
    try {
      readFileSync(new URL(`../${p}`, import.meta.url));
      return true;
    } catch {
      return false;
    }
  });
  gone.length === 0 ? ok('its modules, screens and receipt are deleted') : bad('still present', gone.join(', '));

  // A row typed before the removal stays in wearable_data, out of the feed.
  const { db } = freshDb();
  logNote(db, TODAY, 'still here');
  db.run(
    `INSERT INTO wearable_data (id, date, metric_type, value, unit, source_device, metadata)
     VALUES ('st-old', ?, 'screen_time_min', 200, 'min', 'manual', '{"via":"typed"}')`,
    [TODAY]
  );
  const feed = listEntriesOn(db, TODAY);
  feed.length === 1 && getCapture(db, 'st-old') === undefined &&
  db.get(`SELECT value FROM wearable_data WHERE id = 'st-old'`)?.value === 200
    ? ok('an old screen-time row is kept, and is neither in the feed nor a capture')
    : bad('old row', JSON.stringify(feed));
}

// ---------------------------------------------------------------------------
// 22. A capture removed from the Log tab, and put back exactly (owner,
// 2026-09-25: "Add a delete with an Undo to each capture on the Log tab").
// Every kind the feed lists, through the ONE function the Log tab's × and the
// Coach's `captures` removal both call — `removeLogCapture` — with a recording
// Apple Health seam, so the Health half (a weight's and a glass's tagged
// sample) is proved beside the record half.
console.log('22. every capture removes, and its Undo puts back row and Health sample exactly');
{
  const { db } = freshDb();
  /** A recording Health seam: which tags it was asked to delete, what it saved. */
  const seam = (inHealth = new Set()) => {
    const deleted = [];
    const saved = [];
    return {
      deleted,
      saved,
      deps: {
        isAvailable: () => true,
        save: async (identifier, unit, value, start, _end, metadata) => {
          saved.push({ identifier, unit, value, at: start.toISOString(), metadata });
          return true;
        },
        deleteByTag: async (identifier, id) => {
          deleted.push(`${identifier}:${id}`);
          return inHealth.has(id) ? 1 : 0;
        },
      },
    };
  };
  /** Every column and the rowid of one row, for a byte-for-byte comparison. */
  const whole = (table, id) =>
    JSON.stringify(db.get(`SELECT rowid AS r, * FROM ${table} WHERE id = ?`, [id]) ?? null);
  const feed = () => listEntriesOn(db, TODAY);
  const feedRow = (id) => JSON.stringify(feed().find((e) => e.id === id) ?? null);

  // The record half, one kind at a time: note, supplement (with the "Part of a
  // protocol" flag), a generic metric, HRV typed by hand, a symptom.
  const noteId = logNote(db, TODAY, 'Slept badly, 3am wake');
  const creatineId = logCapture(db, TODAY, 'supplement', 'Creatine · 5 g', { protocol: true });
  logMetric(db, TODAY, 'dose', 5);
  logMetric(db, TODAY, 'hrv', 62);
  const symptomId = logSymptom(db, {
    date: TODAY,
    time: '14:00',
    name: 'Headache',
    severity: 6,
    bodyArea: null,
    notes: null,
  });
  const doseId = feed().find((e) => e.category === 'Dose').id;
  const hrvId = feed().find((e) => e.category === 'HRV').id;
  const TABLE = {
    [noteId]: 'log_entries',
    [creatineId]: 'log_entries',
    [doseId]: 'log_entries',
    [hrvId]: 'wearable_data',
    [symptomId]: 'symptoms',
  };
  setHealthSyncEnabled(db, true);
  const quiet = seam();
  const missionBefore = JSON.stringify(listMission(db, TODAY));
  const exact = Object.entries(TABLE).filter(([id, table]) => {
    const row = whole(table, id);
    const line = feedRow(id);
    const removed = removeLogCapture(db, id, quiet.deps);
    const goneOk = removed !== null && whole(table, id) === 'null' && feedRow(id) === 'null';
    void restoreLogCapture(db, removed, quiet.deps);
    return !(goneOk && whole(table, id) === row && feedRow(id) === line);
  });
  exact.length === 0
    ? ok('a note, a supplement, a dose, HRV and a symptom each go, and come back byte for byte')
    : bad('capture round trip', exact.map(([id]) => id).join(', '));
  quiet.deleted.length === 0
    ? ok('…and none of them touches Apple Health: none of them is ever published')
    : bad('an unpublished kind reached Health', quiet.deleted.join(', '));
  JSON.stringify(listMission(db, TODAY)) === missionBefore
    ? ok('…nor today’s mission: an ad-hoc capture ticks no item, so removing one unticks none')
    : bad('the mission moved');

  // A capture the feed does not list is not found, and nothing is removed.
  removeLogCapture(db, 'no-such-id', quiet.deps) === null &&
  getCapture(db, `${noteId}:weight_kg`) === undefined
    ? ok('an unknown id, or a body column that is not there, removes nothing')
    : bad('unknown capture');

  // WEIGHT: the row, and its sample in Apple Health — by the row's own tag.
  logMetric(db, TODAY, 'weight', 80);
  const weightId = feed().find((e) => e.category === 'Weight').id;
  const bodyId = weightId.split(':')[0];
  const bodyRow = whole('body_metrics', bodyId);
  const published = seam(new Set([bodyId]));
  const removedWeight = removeLogCapture(db, weightId, published.deps);
  const tookOut = await removedWeight.health;
  whole('body_metrics', bodyId) === 'null' &&
  tookOut === 1 &&
  JSON.stringify(published.deleted) ===
    JSON.stringify([`HKQuantityTypeIdentifierBodyMass:${bodyId}`])
    ? ok('a weight goes, and its Apple Health sample goes by its row’s tag')
    : bad('weight removal', JSON.stringify(published.deleted));
  const resent = await restoreLogCapture(db, removedWeight, published.deps);
  const sample = published.saved[0];
  whole('body_metrics', bodyId) === bodyRow &&
  resent === true &&
  published.saved.length === 1 &&
  sample.identifier === 'HKQuantityTypeIdentifierBodyMass' &&
  sample.value === 80 &&
  sample.metadata.ARCPublishedFrom === bodyId
    ? ok('…and its Undo puts the row back and re-sends the same reading under the same tag')
    : bad('weight restore', JSON.stringify(published.saved));

  // A weight that had NOT gone out yet: nothing to send back — the walk will.
  const unpublished = seam();
  const removedAgain = removeLogCapture(db, weightId, unpublished.deps);
  const resentNothing = await restoreLogCapture(db, removedAgain, unpublished.deps);
  resentNothing === false &&
  unpublished.saved.length === 0 &&
  whole('body_metrics', bodyId) === bodyRow
    ? ok('a weight that had not reached Apple Health is put back and sends nothing')
    : bad('unpublished weight', JSON.stringify(unpublished.saved));

  // WATER: the same path water's own Remove takes.
  logMetric(db, TODAY, 'water', 500);
  const waterId = feed().find((e) => e.category === 'Water').id;
  const glass = seam(new Set([waterId]));
  const removedGlass = removeLogCapture(db, waterId, glass.deps);
  await removedGlass.health;
  await restoreLogCapture(db, removedGlass, glass.deps);
  JSON.stringify(glass.deleted) ===
    JSON.stringify([`HKQuantityTypeIdentifierDietaryWater:${waterId}`]) &&
  glass.saved.length === 1 &&
  glass.saved[0].metadata.ARCPublishedFrom === waterId &&
  feedRow(waterId) !== 'null'
    ? ok('a glass goes and comes back the same way — row and sample, by its tag')
    : bad('water round trip', JSON.stringify({ d: glass.deleted, s: glass.saved }));

  // SYNC OFF: ARC touches nothing in Apple Health, in either direction.
  setHealthSyncEnabled(db, false);
  const off = seam(new Set([bodyId]));
  const removedOff = removeLogCapture(db, weightId, off.deps);
  await removedOff.health;
  await restoreLogCapture(db, removedOff, off.deps);
  off.deleted.length === 0 && off.saved.length === 0 && whole('body_metrics', bodyId) === bodyRow
    ? ok('with Apple Health sync off, the record half runs and Health is left alone')
    : bad('sync off', JSON.stringify(off));

  // A body row holding TWO readings loses only the one removed.
  db.run(
    `INSERT INTO body_metrics (id, measured_at, weight_kg, waist_cm, source)
     VALUES ('two-readings', ?, 81, 84, 'manual')`,
    [new Date().toISOString()]
  );
  const waistOnly = removeLogCapture(db, 'two-readings:waist_cm', off.deps);
  const kept = db.get(`SELECT weight_kg, waist_cm FROM body_metrics WHERE id = 'two-readings'`);
  kept.weight_kg === 81 && kept.waist_cm === null
    ? ok('a row with two readings keeps the other one when one is removed')
    : bad('two readings', JSON.stringify(kept));
  void restoreLogCapture(db, waistOnly, off.deps);
  db.get(`SELECT waist_cm FROM body_metrics WHERE id = 'two-readings'`).waist_cm === 84
    ? ok('…and its Undo puts the one reading back')
    : bad('two readings restore');

  // A put-back that cannot be exact refuses, writing nothing.
  const twice = removeLogCapture(db, noteId, off.deps);
  void restoreLogCapture(db, twice, off.deps);
  let refused = false;
  try {
    void restoreLogCapture(db, twice, off.deps);
  } catch {
    refused = true;
  }
  refused && feed().filter((e) => e.id === noteId).length === 1
    ? ok('an Undo that would put a row back twice refuses, and the row is there once')
    : bad('double restore');

  // THE TAP'S OWN PATH: the offer, its words, and Undo through the store.
  setHealthSyncEnabled(db, false);
  removeCaptureWithUndo(db, weightId);
  const offer = currentUndo();
  offer?.scope.on === 'log' &&
  offer.scope.date === TODAY &&
  offer.said === 'Removed weight' &&
  offer.figure === '176.4 lb' &&
  offer.icon === 'scale-outline'
    ? ok('the × offers “Removed weight · 176.4 lb” under today’s Log tab')
    : bad('capture offer', JSON.stringify(offer));
  runUndo() && whole('body_metrics', bodyId) === bodyRow && currentUndo() === null
    ? ok('…and Undo puts it back through restoreLogCapture, and closes the offer')
    : bad('capture undo');
  removeCaptureWithUndo(db, noteId);
  const noteOffer = currentUndo();
  noteOffer?.said === 'Removed the note “Slept badly, 3am wake”' && noteOffer.figure === null
    ? ok('a note’s Undo quotes the note; a capture of words has no mono figure')
    : bad('note offer', JSON.stringify(noteOffer));
  closeUndo();
  feedRow(noteId) === 'null'
    ? ok('closing the offer leaves the removal standing')
    : bad('closed offer restored the note');
}

// ---------------------------------------------------------------------------
// 23. A capture corrected on the Log tab (owner, 2026-09-26: "Yes, an edit on
// the Log tab, and the Coach too."). Every kind the feed lists, through the
// tap's own path — the row opened (`captureDraft`), the draft changed, Save
// (`saveCaptureEdit` → `editLogCapture`, the one function the Coach's
// `captures` edit calls too) — with a recording Apple Health seam, so the
// Health half (a weight's and a glass's tagged sample, replaced) is proved
// beside the record half, and every side effect the delete traced is checked.
console.log('23. every capture corrects through the Log tab’s own path, and its Health copy follows');
{
  const { db } = freshDb();
  /** A recording Health seam: which tags it was asked to delete, what it saved. */
  const seam = (inHealth = new Set()) => {
    const deleted = [];
    const saved = [];
    return {
      deleted,
      saved,
      deps: {
        isAvailable: () => true,
        save: async (identifier, unit, value, start, _end, metadata) => {
          saved.push({ identifier, unit, value, at: start.toISOString(), metadata });
          return true;
        },
        deleteByTag: async (identifier, id) => {
          deleted.push(`${identifier}:${id}`);
          return inHealth.has(id) ? 1 : 0;
        },
      },
    };
  };
  const whole = (table, id) =>
    JSON.stringify(db.get(`SELECT rowid AS r, * FROM ${table} WHERE id = ?`, [id]) ?? null);
  const units = () => getPreferences(db).units;
  const row = (id) => listEntriesOn(db, TODAY, units()).find((e) => e.id === id);
  /** The Save tap: the row opened to what it shows, the draft changed, Save. */
  const tap = (id, change, deps) => {
    const open = openCaptureEdit(db, id);
    const draft = { ...captureDraft(open.capture, open.units), ...change };
    return saveCaptureEdit(db, open, draft, deps);
  };
  setHealthSyncEnabled(db, true);
  const missionBefore = JSON.stringify(listMission(db, TODAY));

  // WORDS — a note and a supplement line. The line is the whole record.
  const noteId = logNote(db, TODAY, 'Slept badly');
  const creatineId = logCapture(db, TODAY, 'supplement', 'Creatine · 5 g', { protocol: true });
  const noteTime = row(noteId).time;
  const quiet = seam();
  const n = tap(noteId, { text: '  Slept badly, 3am wake ' }, quiet.deps);
  const c = tap(creatineId, { text: 'Creatine · 10 g' }, quiet.deps);
  n.saved &&
  c.saved &&
  row(noteId).title === 'Slept badly, 3am wake' &&
  row(noteId).time === noteTime &&
  row(creatineId).title === 'Creatine · 10 g'
    ? ok('a note and a supplement line take new words, trimmed, and keep their time')
    : bad('word edits', JSON.stringify({ n, c, note: row(noteId), line: row(creatineId) }));
  JSON.parse(db.get('SELECT value FROM log_entries WHERE id = ?', [creatineId]).value).protocol ===
  true
    ? ok('…and the supplement keeps its "Part of a protocol" flag: only the line changed')
    : bad('protocol flag lost');

  // NUMBERS that stay in ARC — a dose (a generic metric) and HRV typed by hand.
  logMetric(db, TODAY, 'dose', 5);
  logMetric(db, TODAY, 'hrv', 62);
  const doseId = listEntriesOn(db, TODAY).find((e) => e.category === 'Dose').id;
  const hrvId = listEntriesOn(db, TODAY).find((e) => e.category === 'HRV').id;
  const d = tap(doseId, { value: '10' }, quiet.deps);
  const h = tap(hrvId, { value: '58' }, quiet.deps);
  const doseValue = JSON.parse(db.get('SELECT value FROM log_entries WHERE id = ?', [doseId]).value);
  d.saved &&
  h.saved &&
  row(doseId).title === '10 mg' &&
  doseValue.canonical === 10 &&
  doseValue.metricKey === 'dose' &&
  db.get('SELECT value FROM wearable_data WHERE id = ?', [hrvId]).value === 58
    ? ok('a dose corrects its number and the line drawn from it; HRV its value')
    : bad('number edits', JSON.stringify({ d, h, doseValue }));
  quiet.deleted.length === 0 && quiet.saved.length === 0
    ? ok('…and none of the four touches Apple Health: none of them is ever published')
    : bad('an unpublished kind reached Health', JSON.stringify(quiet));

  // A SYMPTOM — its name and severity, each without the other.
  const symptomId = logSymptom(db, {
    date: TODAY,
    time: '14:00',
    name: 'Headache',
    severity: 6,
    bodyArea: 'forehead',
    notes: null,
  });
  tap(symptomId, { severity: '4' }, quiet.deps);
  const afterSeverity = row(symptomId).title;
  tap(symptomId, { text: 'Tension headache' }, quiet.deps);
  const afterName = row(symptomId).title;
  tap(symptomId, { severity: '' }, quiet.deps);
  const stored = db.get('SELECT name, severity, time, body_area FROM symptoms WHERE id = ?', [
    symptomId,
  ]);
  afterSeverity === 'Headache · 4/10' &&
  afterName === 'Tension headache · 4/10' &&
  row(symptomId).title === 'Tension headache' &&
  stored.severity === null &&
  stored.time === '14:00' &&
  stored.body_area === 'forehead'
    ? ok('a symptom corrects its severity, then its name, then goes unrated — each keeping the rest')
    : bad('symptom edits', JSON.stringify({ afterSeverity, afterName, stored }));
  const eleven = tap(symptomId, { severity: '11' }, quiet.deps);
  !eleven.saved && /1 to 10/.test(eleven.error) && row(symptomId).title === 'Tension headache'
    ? ok('a severity of 11 is refused with the line saying why, and nothing is written')
    : bad('severity 11', JSON.stringify(eleven));

  JSON.stringify(listMission(db, TODAY)) === missionBefore
    ? ok('today’s mission is untouched: an ad-hoc capture ticks no item, so a correction moves none')
    : bad('the mission moved');

  // UNTOUCHED — saving the figure the row prints writes nothing and sends
  // nothing: 176.4 lb converted back is 80.0136 kg, not the 80 kg on record.
  logMetric(db, TODAY, 'weight', 80);
  const weightId = listEntriesOn(db, TODAY).find((e) => e.category === 'Weight').id;
  const bodyId = weightId.split(':')[0];
  const bodyRow = whole('body_metrics', bodyId);
  const untouched = seam(new Set([bodyId]));
  const same = tap(weightId, {}, untouched.deps);
  captureDraft(getCapture(db, weightId, units()), units()).value === '176.4' &&
  same.saved &&
  same.edited === null &&
  whole('body_metrics', bodyId) === bodyRow &&
  untouched.deleted.length === 0
    ? ok('the editor opens to 176.4 lb, and saving it unchanged writes nothing and sends nothing')
    : bad('untouched weight', JSON.stringify({ same, deleted: untouched.deleted }));

  // WEIGHT, already in Apple Health: the record and the sample, by its tag.
  const published = seam(new Set([bodyId]));
  const w = tap(weightId, { value: '174.8' }, published.deps);
  const resent = await w.edited.health;
  const body = db.get('SELECT weight_kg, measured_at, created_at FROM body_metrics WHERE id = ?', [
    bodyId,
  ]);
  const sample = published.saved[0];
  near(body.weight_kg, 174.8 / 2.2046226218) &&
  row(weightId).title === '174.8 lb' &&
  resent === true &&
  JSON.stringify(published.deleted) ===
    JSON.stringify([`HKQuantityTypeIdentifierBodyMass:${bodyId}`]) &&
  published.saved.length === 1 &&
  sample.identifier === 'HKQuantityTypeIdentifierBodyMass' &&
  near(sample.value, body.weight_kg) &&
  sample.at === new Date(body.measured_at).toISOString() &&
  sample.metadata.ARCPublishedFrom === bodyId
    ? ok('a published weight is corrected in the record and replaced in Apple Health: same tag, same instant, new kg')
    : bad('published weight', JSON.stringify({ body, deleted: published.deleted, saved: published.saved }));

  // WEIGHT not in Apple Health yet: the record only — the walk sends the new one.
  const pending = seam();
  const p2 = tap(weightId, { value: '175' }, pending.deps);
  const pendingResent = await p2.edited.health;
  pendingResent === false && pending.saved.length === 0 && row(weightId).title === '175.0 lb'
    ? ok('a weight Apple Health has not been sent yet is corrected in the record and sends nothing')
    : bad('pending weight', JSON.stringify(pending));

  // WATER: the water screen's record half, and its sample replaced.
  logMetric(db, TODAY, 'water', 500);
  const waterId = listEntriesOn(db, TODAY).find((e) => e.category === 'Water').id;
  const glass = seam(new Set([waterId]));
  const g = tap(waterId, { value: '20' }, glass.deps);
  await g.edited.health;
  const ml = db.get('SELECT value, created_at FROM wearable_data WHERE id = ?', [waterId]);
  near(ml.value, 20 * 29.5735295625) &&
  JSON.stringify(glass.deleted) ===
    JSON.stringify([`HKQuantityTypeIdentifierDietaryWater:${waterId}`]) &&
  glass.saved.length === 1 &&
  glass.saved[0].metadata.ARCPublishedFrom === waterId &&
  glass.saved[0].at === new Date(ml.created_at).toISOString()
    ? ok('a glass corrected to 20 oz is replaced in Apple Health at the moment it was drunk')
    : bad('water edit', JSON.stringify({ ml, glass }));

  // SYNC OFF: ARC touches nothing in Apple Health.
  setHealthSyncEnabled(db, false);
  const off = seam(new Set([bodyId, waterId]));
  const o = tap(weightId, { value: '176' }, off.deps);
  await o.edited.health;
  off.deleted.length === 0 && off.saved.length === 0 && row(weightId).title === '176.0 lb'
    ? ok('with Apple Health sync off, the record is corrected and Health is left alone')
    : bad('sync off', JSON.stringify(off));

  // A body row holding TWO readings: only the one corrected moves.
  db.run(
    `INSERT INTO body_metrics (id, measured_at, weight_kg, waist_cm, source)
     VALUES ('two-readings', ?, 81, 84, 'manual')`,
    [new Date().toISOString()]
  );
  tap('two-readings:waist_cm', { value: '32' }, off.deps);
  const two = db.get(`SELECT weight_kg, waist_cm FROM body_metrics WHERE id = 'two-readings'`);
  two.weight_kg === 81 && near(two.waist_cm, 32 * 2.54)
    ? ok('a row with two readings keeps the other one when one is corrected')
    : bad('two readings', JSON.stringify(two));

  // A KG USER edits in kilograms — the unit the row prints.
  setUnitPreference(db, 'weight', 'kg');
  const kgDraft = captureDraft(getCapture(db, weightId, units()), units());
  tap(weightId, { value: '79' }, off.deps);
  kgDraft.value === '79.8' &&
  db.get('SELECT weight_kg FROM body_metrics WHERE id = ?', [bodyId]).weight_kg === 79
    ? ok('a kg user’s editor opens to 79.8 kg, and 79 is stored as exactly 79 kg')
    : bad('kg edit', JSON.stringify(kgDraft));
  setUnitPreference(db, 'weight', 'lb');

  // THE UNIT CHANGED WHILE THE EDITOR WAS OPEN (review, 2026-09-26). The Log
  // tab stays mounted while Settings › Units — or the Coach — switches lb to
  // kg, so Save must read the draft in the unit printed beside it when the
  // row was opened. Read in the unit in force at Save, an untouched "174.2"
  // would be stored as 174.2 kg and sent to Apple Health.
  setHealthSyncEnabled(db, true);
  const moved = seam(new Set([bodyId, waterId]));
  const openLb = openCaptureEdit(db, weightId);
  const lbDraft = captureDraft(openLb.capture, openLb.units);
  const openOz = openCaptureEdit(db, waterId);
  const ozDraft = captureDraft(openOz.capture, openOz.units);
  const bodyBeforeFlip = whole('body_metrics', bodyId);
  const waterBeforeFlip = whole('wearable_data', waterId);
  setUnitPreference(db, 'weight', 'kg');
  setUnitPreference(db, 'volume', 'ml');
  const flippedWeight = saveCaptureEdit(db, openLb, lbDraft, moved.deps);
  const flippedWater = saveCaptureEdit(db, openOz, ozDraft, moved.deps);
  lbDraft.value === '174.2' &&
  ozDraft.value === '20' &&
  flippedWeight.saved &&
  flippedWeight.edited === null &&
  flippedWater.saved &&
  flippedWater.edited === null &&
  whole('body_metrics', bodyId) === bodyBeforeFlip &&
  whole('wearable_data', waterId) === waterBeforeFlip &&
  moved.deleted.length === 0 &&
  moved.saved.length === 0
    ? ok('lb → kg and oz → ml while the editors were open: saving the untouched figures writes and sends nothing')
    : bad(
        'unit flipped under the editor',
        JSON.stringify({ lbDraft, ozDraft, flippedWeight, flippedWater, moved, body: whole('body_metrics', bodyId) })
      );
  const typedLb = saveCaptureEdit(db, openLb, { ...lbDraft, value: '175' }, moved.deps);
  await typedLb.edited?.health;
  const typedKg = db.get('SELECT weight_kg FROM body_metrics WHERE id = ?', [bodyId]).weight_kg;
  typedLb.saved &&
  near(typedKg, 175 / 2.2046226218) &&
  moved.saved.length === 1 &&
  near(moved.saved[0].value, typedKg)
    ? ok('…and 175 typed beside "lb" is stored and sent as 175 lb, though the preference now says kg')
    : bad('typed under a flipped unit', JSON.stringify({ typedLb, typedKg, moved }));
  setUnitPreference(db, 'weight', 'lb');
  setUnitPreference(db, 'volume', 'oz');
  setHealthSyncEnabled(db, false);

  // REFUSED, WRITING NOTHING — at the repository and on the tap.
  const noteBefore = whole('log_entries', noteId);
  let wrongKey = null;
  try {
    editLogCapture(db, noteId, { canonical: 5 }, off.deps);
  } catch (e) {
    wrongKey = e.message;
  }
  let wrongWords = null;
  try {
    correctCapture(db, weightId, { text: 'heavy' });
  } catch (e) {
    wrongWords = e.message;
  }
  /words, not a number/.test(wrongKey ?? '') &&
  /a number, not words/.test(wrongWords ?? '') &&
  whole('log_entries', noteId) === noteBefore
    ? ok('a number sent for a note, or words for a weight, is refused and writes nothing')
    : bad('wrong keys', `${wrongKey} | ${wrongWords}`);
  const blank = tap(noteId, { text: '   ' }, off.deps);
  const huge = tap(weightId, { value: '5000' }, off.deps);
  const junk = tap(weightId, { value: 'heavy' }, off.deps);
  !blank.saved &&
  blank.error === 'Type the words, or remove the entry.' &&
  !huge.saved &&
  huge.error === 'That weight is out of range.' &&
  !junk.saved &&
  junk.error === 'Type a number.' &&
  whole('log_entries', noteId) === noteBefore
    ? ok('empty words, 5000 lb and a word for a number each say why, and nothing is written')
    : bad('tap refusals', JSON.stringify({ blank, huge, junk }));
  const unchangedSymptom = captureDraftPatch(
    getCapture(db, symptomId, units()),
    { text: 'Tension headache ', value: '', severity: '' },
    units()
  );
  unchangedSymptom.patch === null
    ? ok('a draft that says what the row says is no correction at all')
    : bad('no-op draft', JSON.stringify(unchangedSymptom));

  // NOT A CAPTURE: an old screen-time row (round 4 K2 removed screen time).
  db.run(
    `INSERT INTO wearable_data (id, date, metric_type, value, unit, source_device)
     VALUES ('st-old', ?, 'screen_time_min', 200, 'min', 'manual')`,
    [TODAY]
  );
  getCapture(db, 'st-old') === undefined &&
  editLogCapture(db, 'st-old', { canonical: 100 }, off.deps) === null &&
  editLogCapture(db, 'no-such-id', { text: 'x' }, off.deps) === null &&
  db.get(`SELECT value FROM wearable_data WHERE id = 'st-old'`).value === 200
    ? ok('an old screen-time row and an unknown id are not captures: nothing is found, nothing is written')
    : bad('not a capture');

  // AFTER A CORRECTION, the × and its Undo still round-trip the corrected row.
  const corrected = whole('log_entries', creatineId);
  const removed = removeLogCapture(db, creatineId, off.deps);
  void restoreLogCapture(db, removed, off.deps);
  whole('log_entries', creatineId) === corrected
    ? ok('a corrected row removes and comes back as corrected')
    : bad('undo after edit');
}

// ---------------------------------------------------------------------------
// 24–27. The quick-log box behind the Action Button (item 63; ADR "Action
// Button via a native App Intent", 2026-10-21). §24 the gate, §25 what a line
// does, §26 the link and the screens it reaches, §27 the native wiring — the
// Swift is uncompiled on this machine, so its names are pinned at the source.
console.log('24. quick launch: held while the lock is up, delivered once when it lifts');
{
  const NOW = Date.UTC(2026, 9, 21, 9, 0, 0);
  const fakeSource = () => {
    const listeners = new Set();
    return {
      stamp: null,
      takes: 0,
      take() {
        this.takes++;
        const s = this.stamp;
        this.stamp = null;
        return s;
      },
      onRequest(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      fire() {
        for (const l of [...listeners]) l();
      },
      get listening() {
        return listeners.size;
      },
    };
  };
  const fakeGate = (ready = false) => ({
    ready,
    delivered: 0,
    isReady() {
      return this.ready;
    },
    deliver() {
      this.delivered++;
    },
  });

  // COLD, LOCKED: the intent ran before JavaScript; the stamp is waiting.
  const ledger = createQuickLaunchLedger();
  const source = fakeSource();
  source.stamp = NOW - 1500;
  const gate = fakeGate(false);
  const routing = routeQuickLaunches(source, gate, ledger, () => NOW);
  gate.delivered === 0 && ledger.pending === true && source.stamp === null
    ? ok('a cold intent launch under the lock is taken (once) and HELD, not routed')
    : bad('cold locked', JSON.stringify({ d: gate.delivered, p: ledger.pending }));
  routing.flush();
  routing.flush();
  gate.delivered === 0
    ? ok('state changes while still locked deliver nothing')
    : bad('delivered under the lock');
  gate.ready = true;
  routing.flush();
  routing.flush();
  routing.check();
  gate.delivered === 1 && ledger.pending === false
    ? ok('the lock lifts: delivered exactly once, however many re-checks follow')
    : bad('once after unlock', String(gate.delivered));

  // WARM: the event, and a second press, before Face ID — one box.
  gate.ready = false;
  source.stamp = NOW;
  source.fire();
  source.stamp = NOW;
  source.fire();
  gate.ready = true;
  routing.flush();
  gate.delivered === 2
    ? ok('two warm presses behind the lock open ONE box when it lifts')
    : bad('warm coalesce', String(gate.delivered));
  // The event and the foreground re-check race on one press: whoever reads first.
  source.stamp = NOW;
  source.fire();
  routing.check();
  gate.delivered === 3
    ? ok('the event and the foreground re-check on one press deliver once')
    : bad('event vs foreground', String(gate.delivered));

  // THE LINK DOOR: arc://quick while the app is open and unlocked goes straight through.
  requestQuickLaunch(ledger);
  gate.delivered === 4
    ? ok('an arc://quick request wakes the router and delivers at once when the gate is open')
    : bad('link wake', String(gate.delivered));

  // STALE / SKEWED stamps.
  source.stamp = NOW - 3 * 60 * 1000;
  routing.check();
  source.stamp = NOW + 2000;
  routing.check();
  gate.delivered === 5 &&
  isFreshRequest(NOW - 119_000, NOW) &&
  !isFreshRequest(NOW - 121_000, NOW) &&
  !isFreshRequest(NOW + 6000, NOW) &&
  !isFreshRequest(null, NOW) &&
  !isFreshRequest(Number.NaN, NOW)
    ? ok('a stamp older than two minutes is dropped; a few seconds of clock skew is not')
    : bad('freshness', String(gate.delivered));

  // STOP: nothing is delivered after it, and a waiting request survives it.
  routing.stop();
  requestQuickLaunch(ledger);
  source.listening === 0 && gate.delivered === 5 && ledger.pending === true
    ? ok('a stopped router delivers nothing and lets go of the event; the request waits')
    : bad('stop', JSON.stringify({ l: source.listening, d: gate.delivered }));
  const again = routeQuickLaunches(null, gate, ledger, () => NOW);
  gate.delivered === 6 && ledger.pending === false
    ? ok('the next registration (a remounted layout) delivers what waited, once')
    : bad('remount', String(gate.delivered));
  again.stop();

  // A LINK BEFORE ANY ROUTER EXISTS — the cold initial URL is read first.
  const early = createQuickLaunchLedger();
  requestQuickLaunch(early);
  const lockedGate = fakeGate(false);
  const late = routeQuickLaunches(null, lockedGate, early, () => NOW);
  lockedGate.delivered === 0 && early.pending
    ? ok('a link read before the layout registers waits, and is held by a locked gate')
    : bad('early link');
  lockedGate.ready = true;
  late.flush();
  late.flush();
  lockedGate.delivered === 1
    ? ok('…and is delivered once when the gate opens')
    : bad('early link delivery', String(lockedGate.delivered));
  late.stop();

  // FAILURES: a throwing gate holds; a throwing delivery is not retried.
  const shaky = createQuickLaunchLedger();
  let attempts = 0;
  const r = routeQuickLaunches(
    null,
    {
      isReady: () => {
        throw new Error('no state');
      },
      deliver: () => attempts++,
    },
    shaky
  );
  requestQuickLaunch(shaky);
  r.stop();
  const r2 = routeQuickLaunches(
    null,
    {
      isReady: () => true,
      deliver: () => {
        attempts++;
        throw new Error('push failed');
      },
    },
    shaky
  );
  r2.flush();
  r2.stop();
  attempts === 1 && shaky.pending === false
    ? ok('a gate that throws holds the request; a delivery that throws is attempted once')
    : bad('failures', JSON.stringify({ attempts, pending: shaky.pending }));
}

console.log('25. quick box: a metric files as the Log tab files it, anything else is food');
{
  const act = (line) => quickLineAction(line, undefined);
  const cases = [
    ['weight 178', (a) => a.kind === 'metric' && a.metric === 'weight'],
    ['weight 178 this morning', (a) => a.kind === 'metric' && a.metric === 'weight'],
    ['16 oz water', (a) => a.kind === 'metric' && a.metric === 'water'],
    ['hrv 48', (a) => a.kind === 'metric' && a.metric === 'hrv' && a.canonical === 48],
    ['bf 18', (a) => a.kind === 'metric' && a.metric === 'body_fat' && a.canonical === 18],
    ['180 lb', (a) => a.kind === 'metric' && a.metric === 'weight'],
    ['48 ms', (a) => a.kind === 'metric' && a.metric === 'hrv'],
    ['st 200', (a) => a.kind === 'food'],
    ['weight 0', (a) => eq(a, { kind: 'note', text: 'weight 0' })],
    ['screen 30h', (a) => a.kind === 'food'],
    ['2 eggs and toast', (a) => eq(a, { kind: 'food', description: '2 eggs and toast' })],
    ['1 lb ground beef', (a) => a.kind === 'food'],
    ['chicken thighs 0.5 kg', (a) => a.kind === 'food'],
    ['grilled salmon, ½ cup rice, steamed broccoli', (a) => a.kind === 'food'],
    ['black coffee', (a) => a.kind === 'food'],
    ['glass of water', (a) => a.kind === 'food'],
    ['  oats  with   berries ', (a) => eq(a, { kind: 'food', description: 'oats  with   berries' })],
    ['   ', (a) => a.kind === 'empty'],
  ];
  const wrong = cases.filter(([line, pass]) => !pass(act(line)));
  wrong.length === 0
    ? ok(`${cases.length} sample lines land as metric, note, food or nothing as expected`)
    : bad('quick lines', wrong.map(([l]) => `${l} → ${JSON.stringify(act(l))}`).join('; '));

  // The one place the box is stricter than the Log tab, and why.
  parseCommand('1 lb ground beef').kind === 'metric' && act('1 lb ground beef').kind === 'food'
    ? ok('a unit-only weight inside a food line ("1 lb ground beef") is food here, not a weigh-in')
    : bad('unit-only hazard');

  // A line that is a metric here is the SAME metric the Log tab files.
  const same = ['weight 178', '16 oz water', 'hrv 48', 'bf 18'].every((line) => {
    const a = act(line);
    const p = parseCommand(line);
    return a.kind === 'metric' && p.kind === 'metric' && a.metric === p.metric && near(a.canonical, p.canonical);
  });
  same ? ok('every metric line files the value parseCommand gives the Log tab') : bad('metric parity');

  const small = new Date(2026, 9, 21, 1, 0, 0, 0);
  // The metric rows land under the LOGICAL day: at 01:00 under a 04:00
  // boundary that is still the 20th (the screen passes todayISODate(now)).
  todayISODate(small, '04:00') === '2026-10-20'
    ? ok('at 01:00 under a 04:00 boundary the box files to the 20th, the logical day')
    : bad('logical day', todayISODate(small, '04:00'));
}

console.log('25b. a measurement must be the whole line — in the quick box and on the Log tab (review, 2026-10-21)');
{
  const at = new Date(2026, 9, 21, 12, 0, 0, 0);
  const act = (line) => quickLineAction(line, undefined);
  // The reviewer's lines: each named a metric beside a number and was filed as
  // that metric, the food dropped — water and weight to Apple Health, an RHR
  // of 10 into the readiness baselines.
  const foods = [
    'oatmeal with 8 oz water',
    '2 eggs and toast with 16 oz water',
    'chicken thighs resting 10 min then 200g rice',
    'bw 1 banana',
    '2 scoops whey in 12 oz water',
    'electrolytes in 1 l water',
    'lemon water 16 oz',
    'protein shake with 500ml water',
    'steak, resting 30 minutes, then 2 eggs',
    'big glass of water 20 oz and a banana',
    '2 eggs, 1 slice toast, weight 180',
  ];
  const filed = foods.filter((line) => {
    const a = act(line);
    return !(a.kind === 'food' && a.description === line);
  });
  filed.length === 0
    ? ok(`${foods.length} food lines naming a metric beside a number are food, words kept whole`)
    : bad('food filed as a metric', filed.map((l) => `${l} → ${JSON.stringify(act(l))}`).join('; '));

  // Genuine measurement lines still file, with the value parseCommand gives.
  const metrics = [
    ['weight 178', 'weight'],
    ['weight 178 lb', 'weight'],
    ['bw 178', 'weight'],
    ['log weight 178', 'weight'],
    ['my weight 178.4 this morning', 'weight'],
    ['weight: 80 kg', 'weight'],
    ['water 16 oz', 'water'],
    ['16 oz water', 'water'],
    ['16oz water.', 'water'],
    ['water 2l', 'water'],
    ['drank 16 oz water', 'water'],
    ['rhr 52', 'rhr'],
    ['resting 60', 'rhr'],
    ['rhr 52 at 7am', 'rhr'],
    ['hrv 48 this morning', 'hrv'],
    ['hrv: 48 ms', 'hrv'],
    ['bf 15', 'body_fat'],
    ['body fat 15%', 'body_fat'],
    ['waist 34', 'waist'],
    ['dose 5 mg', 'dose'],
  ];
  const lost = metrics.filter(([line, key]) => {
    const a = act(line);
    const p = parseCommand(line);
    return !(
      a.kind === 'metric' &&
      a.metric === key &&
      p.kind === 'metric' &&
      near(a.canonical, p.canonical) &&
      isWholeMetricLine(line, key)
    );
  });
  lost.length === 0
    ? ok(`${metrics.length} measurement lines (filler, units, clock times allowed) still file as before`)
    : bad('metric line lost', lost.map(([l]) => `${l} → ${JSON.stringify(act(l))}`).join('; '));

  // The first cut's filler list was too short: everyday weigh-in and water
  // lines became notes on the Log tab and food in the quick box (review,
  // 2026-10-21). `logTab` is the command field's gate (pinned to the source
  // below): a metric only when parseCommand binds one AND the line is whole.
  const logTab = (line) => {
    const p = parseCommand(line);
    return p.kind === 'metric' && isWholeMetricLine(line, p.metric) ? p.metric : 'note';
  };
  const everyday = [
    ['weight 178 fasted', 'weight'],
    ['fasted weight 178', 'weight'],
    ['weight 178 (fasted)', 'weight'],
    ['weight 178 am', 'weight'],
    ['am weight 178', 'weight'],
    ['weight 178 this am', 'weight'],
    ['hrv 61 last night', 'hrv'],
    ['weight 178 after workout', 'weight'],
    ['weight 178 @ 7am', 'weight'],
    ['another 16 oz water', 'water'],
    ['16 oz water again', 'water'],
    ['16 oz water bottle', 'water'],
    ['+16 oz water', 'water'],
    ['waist 32"', 'waist'],
  ];
  const dropped = everyday.filter(([line, key]) => {
    const a = act(line);
    const p = parseCommand(line);
    return !(
      logTab(line) === key &&
      a.kind === 'metric' &&
      a.metric === key &&
      p.kind === 'metric' &&
      near(a.canonical, p.canonical)
    );
  });
  dropped.length === 0
    ? ok(`${everyday.length} everyday lines ("weight 178 fasted", "+16 oz water", 'waist 32"') file as metrics on the Log tab and in the quick box`)
    : bad('everyday metric line dropped', dropped.map(([l]) => `${l} → tab ${logTab(l)}, box ${JSON.stringify(act(l))}`).join('; '));
  // …and the whitelist stays a whitelist: the food lines are still food in
  // the box and notes on the Log tab, the sentence still a note.
  const stillFood = [
    'bw 1 banana',
    'oatmeal with 8 oz water',
    '2 eggs and toast with 16 oz water',
    'chicken thighs resting 10 min then 200g rice',
    '1 lb ground beef',
  ];
  stillFood.every((line) => act(line).kind === 'food' && logTab(line) === 'note') &&
  logTab('took 2 pills, weight 181') === 'note'
    ? ok('the widened filler keeps the food lines food (box) and notes (Log tab); "took 2 pills, weight 181" stays a note')
    : bad(
        'whitelist widened too far',
        [...stillFood, 'took 2 pills, weight 181'].map((l) => `${l} → tab ${logTab(l)}, box ${act(l).kind}`).join('; ')
      );
  // There is no sleep metric to type: "slept 7h 20m" was never one, and is food.
  act('slept 7h 20m').kind === 'food'
    ? ok('"slept 7h 20m" is not a metric ARC parses (no sleep entry), so it is food')
    : bad('slept', JSON.stringify(act('slept 7h 20m')));
  // The range check still runs on a whole line, and only on one.
  eq(act('weight 0'), { kind: 'note', text: 'weight 0' }) && act('weight 0 and 2 eggs').kind === 'food'
    ? ok('"weight 0" is still a note; "weight 0 and 2 eggs" is food, not a refused weigh-in')
    : bad('range order');

  // The LOG TAB had the same bug: its command field filed any adjacent binding
  // and dropped the rest of the note. It gates on the same predicate now, and a
  // line that fails it is a note there (the parser is unchanged — §2 still pins
  // which number a metric takes).
  ['took 2 pills, weight 181', 'felt rough, resting 10 min after the walk', 'bw 1 banana'].every(
    (line) => parseCommand(line).kind === 'metric' && !isWholeMetricLine(line, parseCommand(line).metric)
  ) &&
  !isWholeMetricLine('weight 178', 'water')
    ? ok('isWholeMetricLine refuses a measurement inside a sentence, and a metric the line does not bind')
    : bad('isWholeMetricLine');
  const field = readFileSync(
    new URL('../src/components/log/command-field.tsx', import.meta.url),
    'utf8'
  );
  /isWholeMetricLine\(trimmed, result\.metric\) &&\s*isLoggableCanonical\(metric, result\.canonical\)/.test(
    field
  )
    ? ok('the Log tab files a metric only when isWholeMetricLine passes — otherwise a note')
    : bad('command field gate');
}

console.log('25c. the quick box’s metric receipt has an Undo: the Log tab’s own removal, Health included');
{
  const { db } = freshDb();
  const seam = (inHealth) => {
    const deleted = [];
    return {
      deleted,
      deps: {
        isAvailable: () => true,
        save: async () => true,
        deleteByTag: async (identifier, id) => {
          deleted.push(`${identifier}:${id}`);
          return inHealth.has(id) ? 1 : 0;
        },
      },
    };
  };
  const feedIds = () => listEntriesOn(db, TODAY).map((e) => e.id);
  // Sync OFF while filing, so no publish walk runs; the Health half of the
  // Undo is then proved with sync on and the samples "already out".
  setHealthSyncEnabled(db, false);
  const ids = {};
  for (const [key, value] of [
    ['weight', 80],
    ['water', 473],
    ['rhr', 52],
    ['hrv', 48],
    ['body_fat', 15],
    ['dose', 5],
  ]) {
    ids[key] = logMetricCapture(db, TODAY, key, value);
  }
  Object.values(ids).every((id) => feedIds().includes(id)) && /:weight_kg$/.test(ids.weight)
    ? ok('logMetricCapture returns the id the Log feed lists the capture under, for every kind')
    : bad('feed ids', JSON.stringify({ ids, feed: feedIds() }));

  setHealthSyncEnabled(db, true);
  const out = seam(new Set([ids.weight.split(':')[0], ids.water]));
  const removed = ['weight', 'water', 'rhr'].map((k) => removeLogCapture(db, ids[k], out.deps));
  await Promise.all(removed.map((r) => r?.health));
  removed.every(Boolean) &&
  !feedIds().includes(ids.weight) &&
  !feedIds().includes(ids.water) &&
  !feedIds().includes(ids.rhr) &&
  out.deleted.includes(`HKQuantityTypeIdentifierBodyMass:${ids.weight.split(':')[0]}`) &&
  out.deleted.includes(`HKQuantityTypeIdentifierDietaryWater:${ids.water}`) &&
  out.deleted.length === 2
    ? ok('undoing a weight, a glass and an RHR takes each off the record; weight and water leave Apple Health by tag')
    : bad('undo path', JSON.stringify(out.deleted));
  removeLogCapture(db, ids.weight, out.deps) === null
    ? ok('a second Undo finds nothing and removes nothing (the screen then says it is already gone)')
    : bad('double undo');

  const screen = readFileSync(new URL('../app/quick-log.tsx', import.meta.url), 'utf8');
  /const feedId = logMetricCapture\(db, date, action\.metric, action\.canonical\)/.test(screen) &&
  /undo: \{ feedId, label \}/.test(screen) &&
  /removeLogCapture\(getDb\(\), undo\.feedId\)/.test(screen) &&
  /accessibilityLabel=\{`Undo logging \$\{receipt\.undo\.label\}`\}/.test(screen)
    ? ok('the box keeps the filed id and its Undo button removes exactly that capture')
    : bad('quick-log undo wiring');
}

console.log('26. quick box: arc://quick, the route it reaches, and the hand-offs');
{
  const yes = ['arc://quick', 'arc:///quick', 'arc://quick/', 'arc://quick?from=shortcut', '/quick', 'quick', 'ARC://Quick'];
  const no = ['arc://quick-log', 'arc://quickly', 'arc://log/quick', 'arc://', 'arc://log/screen-time?minutes=200', 'arc://expo-sharing'];
  yes.every(isQuickLink) && !no.some(isQuickLink)
    ? ok('arc://quick (any slash, query or case) is the link; its neighbours are not')
    : bad('isQuickLink', JSON.stringify({ y: yes.filter((p) => !isQuickLink(p)), n: no.filter(isQuickLink) }));

  // The redirect queues on the APP ledger and navigates nowhere on its own.
  const gate = { delivered: 0, isReady: () => true, deliver() { this.delivered++; } };
  const routing = routeQuickLaunches(null, gate);
  const cold = redirectSystemPath({ path: 'arc://quick', initial: true });
  const warm = redirectSystemPath({ path: 'arc://quick', initial: false });
  routing.stop();
  cold === null && warm === null && gate.delivered === 2
    ? ok('+native-intent hands arc://quick to the gate and returns null, cold or warm')
    : bad('redirect', JSON.stringify({ cold, warm, d: gate.delivered }));
  redirectSystemPath({ path: 'arc://quick-log', initial: false }) === 'arc://quick-log' &&
  redirectSystemPath({ path: 'arc://expo-sharing', initial: true }) === '/share-choose'
    ? ok('every other path is untouched, and a share goes to the share chooser (round 4 L9)')
    : bad('redirect neighbours');

  const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const layout = src('app/_layout.tsx');
  QUICK_LOG_ROUTE === '/quick-log' &&
  /<Stack\.Screen name="quick-log" \/>/.test(layout) &&
  /registerQuickLaunchRouting\(\{\s*isReady: \(\) =>\s*!coveredRef\.current &&\s*navRef\.isReady\(\) &&\s*appNavigatorMounted\(/.test(layout) &&
  /router\.push\(QUICK_LOG_ROUTE\)/.test(layout) &&
  /quickRef\.current\?\.flush\(\);/.test(layout) &&
  /if \(state === 'active'\) quick\.check\(\);/.test(layout)
    ? ok('the layout gates the box on the cover AND the mounted Stack, and re-checks on unlock and foreground')
    : bad('layout wiring');

  const screen = src('app/quick-log.tsx');
  /quickLineAction\(text, units\)/.test(screen) &&
  /pathname: '\/meal-estimate', params: \{ describe: action\.description \}/.test(screen) &&
  /pathname: '\/meal-estimate', params: \{ start: 'camera' \}/.test(screen) &&
  /todayISODate\(now\)/.test(screen) &&
  /logMetricCapture\(db, date, action\.metric, action\.canonical\)/.test(screen) &&
  !/screen-time|recordScreenTime/.test(screen) &&
  /autoFocus/.test(screen)
    ? ok('the screen focuses its box, files metrics on the logical day, and hands food and the camera to /meal-estimate')
    : bad('quick-log screen');

  const estimate = src('app/meal-estimate.tsx');
  /describe\?: string/.test(estimate) &&
  /useState\(handoff\)/.test(estimate) &&
  /void run\(\{ kind: 'text', description: handoff \}\)/.test(estimate)
    ? ok('meal-estimate fills its field from `describe` and runs it once')
    : bad('meal-estimate handoff');
}

console.log('27. quick box: the App Intent and its module are wired into the build');
{
  const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  const exists = (p) => {
    try {
      readFileSync(new URL(`../${p}`, import.meta.url));
      return true;
    } catch {
      return false;
    }
  };
  const intent = src('modules/arc-intents/app-target/ArcQuickLogIntent.swift');
  const module = src('modules/arc-intents/ios/ArcIntentsModule.swift');
  const podspec = src('modules/arc-intents/ios/ArcIntents.podspec');
  const config = JSON.parse(src('modules/arc-intents/expo-module.config.json'));
  const plugin = src('modules/arc-intents/app.plugin.js');
  const app = JSON.parse(src('app.json')).expo;

  /^import AppIntents$/m.test(intent) &&
  /struct ArcQuickLogIntent: AppIntent \{/.test(intent) &&
  /static let title: LocalizedStringResource = "Log in ARC"/.test(intent) &&
  /static let openAppWhenRun: Bool = true/.test(intent) &&
  /func perform\(\) async throws -> some IntentResult \{/.test(intent) &&
  /struct ArcAppShortcuts: AppShortcutsProvider \{/.test(intent) &&
  /static var appShortcuts: \[AppShortcut\] \{/.test(intent) &&
  /intent: ArcQuickLogIntent\(\)/.test(intent)
    ? ok('the Swift declares the "Log in ARC" intent (opens the app) and its AppShortcutsProvider')
    : bad('intent declarations');
  const phrases = [...intent.matchAll(/^\s*"([^"]*)",?$/gm)].map((m) => m[1]);
  phrases.length >= 1 && phrases.every((p) => (p.match(/\\\(\.applicationName\)/g) ?? []).length === 1)
    ? ok(`every App Shortcut phrase names the app exactly once (${phrases.length} phrases)`)
    : bad('phrases', JSON.stringify(phrases));

  // The three strings, spelled in three places.
  const key = /"arc\.quickLog\.requestedAt"/;
  const note = /Notification\.Name\("ArcQuickLogRequested"\)/;
  key.test(intent) && key.test(module) && note.test(intent) && note.test(module)
    ? ok('the intent and the module agree on the UserDefaults key and the notification name')
    : bad('stamp strings');
  module.includes(`Name("${ARC_INTENTS_MODULE}")`) &&
  module.includes(`let arcQuickLogEvent = "${QUICK_LOG_EVENT}"`) &&
  /Events\(arcQuickLogEvent\)/.test(module) &&
  /Function\("takeQuickLogRequest"\)/.test(module) &&
  /takeQuickLogRequest/.test(src('src/lib/log/quick-launch.ts'))
    ? ok('the module name, event and function match what quick-launch.ts asks for')
    : bad('module ↔ JS names');

  eq(config, { platforms: ['apple'], apple: { modules: ['ArcIntentsModule'] } }) &&
  /public class ArcIntentsModule: Module/.test(module) &&
  /s\.name\s+= 'ArcIntents'/.test(podspec) &&
  /s\.dependency 'ExpoModulesCore'/.test(podspec)
    ? ok('expo-module.config.json, the class and the podspec name one module (autolinked from modules/)')
    : bad('module config');

  // The intent rides the APP target, never the pod: outside ios/, and a plugin puts it there.
  !exists('modules/arc-intents/ios/ArcQuickLogIntent.swift') &&
  app.plugins.includes('./modules/arc-intents/app.plugin.js') &&
  /withBuildSourceFile/.test(plugin) &&
  /'app-target', INTENT_FILE/.test(plugin) &&
  /const INTENT_FILE = 'ArcQuickLogIntent\.swift'/.test(plugin) &&
  !/AppShortcutsProvider/.test(module)
    ? ok('app.json runs the plugin that compiles the intent into the app target; the pod holds no second provider')
    : bad('plugin wiring');
}

console.log('28. The Journal (round 4, C9) — the day notes across days, written as notes');
{
  const J = await import('../src/lib/db/repositories/journal.ts');
  const { listEntriesOn } = await import('../src/lib/db/repositories/logs.ts');
  const { db } = freshDb();
  const yesterday = shiftISODate(TODAY, -1);
  J.writeJournalEntry(db, yesterday, 'Slept badly.\nWoke at 3.') !== null &&
  J.writeJournalEntry(db, TODAY, '  Good session, knee fine.  ') !== null &&
  J.writeJournalEntry(db, TODAY, '   ') === null
    ? ok('an entry writes; blank writes nothing')
    : bad('write');
  // A capture that is not a note never appears.
  logCapture(db, TODAY, 'supplement', 'Creatine · 5 g');
  const entries = J.listJournal(db);
  entries.length === 2 &&
  entries[0].date === TODAY &&
  entries[0].text === 'Good session, knee fine.' &&
  entries[1].text === 'Slept badly.\nWoke at 3.' &&
  /^\d\d:\d\d$/.test(entries[0].time)
    ? ok('notes only, newest day first, trimmed, line breaks kept')
    : bad('list', JSON.stringify(entries));
  const days = J.groupJournal(entries);
  days.length === 2 && days[0].date === TODAY && days[1].entries.length === 1
    ? ok('grouped by day')
    : bad('group', JSON.stringify(days));
  // The same row is a Log-tab note on its day: the Coach reads it as it reads notes.
  listEntriesOn(db, TODAY).some((e) => e.note && e.title === 'Good session, knee fine.')
    ? ok('a journal entry is a Log-tab note on its day (the captures domain reads it)')
    : bad('not a note');
  const screen = readFileSync(new URL('../app/journal.tsx', import.meta.url), 'utf8');
  screen.includes('writeJournalEntry(getDb(), todayISODate(), draft)') &&
  screen.includes('saveCaptureEdit(getDb(), editing, next)')
    ? ok('the screen writes today’s note and corrects through the Log tab’s own save')
    : bad('journal screen wiring');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
