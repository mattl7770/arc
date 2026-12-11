/**
 * The Coach's write tools — logging on the user's behalf and managing
 * reminders (docs/ai-coach.md, "Tool set"). None are readOnly, so the service
 * layer surfaces every call here to the user for confirmation before execute
 * runs (the one exception: five simple logs may save at once, with an Undo,
 * under the three rules of "Saving at once" below); `confirmSummary` is the one line the confirmation card shows, and it
 * must carry everything consequential about the write — what, how much, and
 * (when not today) which day — so the user never approves blind.
 *
 * Each wraps an existing repository write — the same code paths the capture
 * screens use — so a Coach-logged meal is indistinguishable from a hand-logged
 * one downstream. Values arrive in the user's CHOSEN display units (their
 * Settings preference — lb or kg, in or cm, oz or ml) unless a unit is named;
 * conversion to canonical happens HERE, reading UnitPreferences via the metric
 * registry / exercise helpers exactly like the keypad — the model is never
 * trusted to convert units itself.
 *
 * Every log tool takes an optional "YYYY-MM-DD" `date` for backdating
 * ("yesterday I did 40 min zone 2"); omitted means today. The confirmation
 * line shows a backdate explicitly.
 *
 * A day can also be DERIVED rather than given — set_reminder pins the day of a
 * bare-time one-off, which is tomorrow once that clock time has gone by. Those
 * summaries take the turn's `context` (the third `confirmSummary` argument,
 * REQUIRED — see tools/types.ts) so they resolve the day off the very same
 * clock `execute` will, and name it on the card instead of letting the user
 * approve "at 09:00" and get a row dated tomorrow.
 */
import type { Database } from '@/lib/db/database';
import { shiftISODate, todayISODate } from '@/lib/db/date';
import { logCapture, logNote } from '@/lib/db/repositories/logs';
import { logMetricCapture } from '@/lib/health/publish';
import { exerciseMeasures, logWorkout } from '@/lib/db/repositories/exercise';
import { pairIngestedWorkouts } from '@/lib/db/repositories/workout-ingest';
import { tickTrainingForWorkout, trainingRowFor } from '@/lib/db/repositories/training-tick';
import { exerciseLoadBases, resolveExerciseByName } from '@/lib/db/repositories/exercise-catalog';
import {
  activeNutritionTargets,
  logMeal,
  setNutritionTargets,
} from '@/lib/db/repositories/nutrition';
import {
  addMonthsClamped,
  getScreening,
  markScreeningDone,
} from '@/lib/db/repositories/screenings';
import {
  addVersion,
  createProtocolWithVersion,
  getCurrentVersion,
  getProtocol,
  getProtocolBySlug,
} from '@/lib/db/repositories/protocols';
import {
  getKnowledgeEntry,
  KNOWLEDGE_SECTIONS,
  saveKnowledgeEntry,
  updateKnowledgeEntry,
  type KnowledgeEntryRow,
} from '@/lib/db/repositories/knowledge';
import {
  createReminder,
  listActiveReminders,
  resolveOneOffDay,
} from '@/lib/db/repositories/reminders';
import {
  endAllStatuses,
  normalizeStatusLabel,
  openStatusNamed,
  openStatuses,
  startStatus,
} from '@/lib/db/repositories/statuses';
import {
  addGroceryItems,
  addRecipeToGroceryList,
  checkGroceryItem,
  getGroceryItem,
} from '@/lib/db/repositories/grocery';
import {
  createRecipe,
  getRecipe,
  listIngredients,
  logRecipe,
  portionFactor,
  recipeNutrition,
  scaleRecipeLines,
} from '@/lib/db/repositories/recipes';
import { caffeineCheck } from '@/lib/db/repositories/caffeine-check';
import { caffeineCardNote } from '@/lib/nutrition/caffeine-cutoff';
import { catalogResolveRecipe } from '@/lib/recipes/estimate';
import type { RecipePortion } from '@/lib/recipes/types';
import { createExperiment } from '@/lib/db/repositories/experiments';
import { isReadableMetric } from '@/lib/ai/metric-catalog';
import { findMemories, rememberFact } from '@/lib/db/repositories/coach-memory';
import {
  rederiveDaysAhead,
  rederiveMissionFromToday,
} from '@/lib/db/repositories/mission-generate';
import { arriveDay } from '@/lib/db/seed';
import {
  getOrCreateDailyLog,
  insertMissionItem,
  listMission,
  moveMissionItem,
  removeMissionItem,
  setMissionStatus,
} from '@/lib/db/repositories/mission';
import { logSymptom } from '@/lib/db/repositories/symptoms';
import { getPreferences } from '@/lib/db/repositories/user';
import { syncAndReportForReminder } from '@/lib/notifications/reminders';
import { lbToKg, measuredSetLine } from '@/lib/exercise/format';
import { maskByMeasures } from '@/lib/exercise/measures';
import {
  isLoggableCanonical,
  metricByKey,
  resolveDisplay,
  roundToSpec,
  type MetricKey,
} from '@/lib/log/metrics';
import type { LogEntryType, ProtocolType } from '@/lib/db/types';
import type { SetInput, WorkoutKind } from '@/lib/exercise/types';
import { newId } from '@/lib/db/id';
import { parseCadenceText } from '@/lib/protocols/cadence';
import {
  allItems,
  DAILY,
  emptyContent,
  normalizeContent,
  parseProtocolContent,
  validateContent,
} from '@/lib/protocols/content';
import type {
  Cadence,
  ProtocolContent,
  ProtocolItem,
  RotationSession,
} from '@/lib/protocols/types';

import {
  asRecord,
  optBool,
  optDate,
  optEnum,
  optNumber,
  optPastDate,
  optString,
  optTime,
  reqEnum,
  reqNumber,
  reqString,
  type AutoSaveTurn,
  type CoachTool,
} from './types';

const json = (value: unknown): string => JSON.stringify(value);

/** The local day a log lands on: an explicit backdate (never future), else today. */
function logDate(args: Record<string, unknown>, now: Date): string {
  return optPastDate(args, 'date', now) ?? todayISODate(now);
}

/**
 * The log tools' date suffix: validates the future bound at CARD time, not
 * just at execute — a knowable failure must never cost the user an Approve
 * tap (the model mis-parses "next Tuesday", the card shows it, the user
 * approves, execute throws, and the model re-asks: two cards for one fact).
 * A confirmSummary throw becomes a pre-gate is_error the model corrects from.
 */
function pastDateSuffix(args: Record<string, unknown>, now?: Date): string {
  const date = optPastDate(args, 'date', now ?? new Date());
  return date ? ` · ${date}` : '';
}

/** The shared optional-date schema property for log tools. */
const DATE_PROPERTY = {
  date: {
    type: 'string',
    description:
      '"YYYY-MM-DD" — pass when the user reports a PAST event ("yesterday…"); omit for today.',
  },
} as const;

// --- Saving at once (owner, 2026-10-21) --------------------------------------
//
// The five simple logs below may skip their card and save with an Undo
// (docs/decisions.md, "Simple logs save at once, with Undo"). Each says so
// with an `autoApprove` predicate built from the three rules here, and the
// gate (write-gate.ts) is the only caller. The rules are the whole definition
// of "simple", so they are strict on purpose: a miss costs one tap on a card,
// a false yes writes something he never said.
//
//   1. THE LOGICAL TODAY. No `date`, or today's. A backdate keeps its card.
//   2. EVERY FIGURE IS HIS. Each number the call carries, in a field or inside
//      its words, is one he typed this turn. A macro the model estimated, a
//      glass it turned into 250 ml, a dose it read off his protocol, a pound
//      figure it converted from kilos: all go to the card.
//   3. EVERY WORD IS HIS. Each word of three letters or more in what is stored
//      (a name, a title, a note) appears in what he typed. "Took my stack"
//      logged as "Magnesium" is the model's inference, so it gets a card; a
//      note in his own words saves, a précis of them does not.
//   4. EVERY UNIT IS HIS. A unit is two letters, so rule 3 cannot see it: a
//      "5 g" he typed stored as "5 mg", or his "80kg" saved in pounds, would
//      pass on the figure alone. Units are compared as tokens of their own
//      (unitPairs): one in what is stored must be one he typed, beside the
//      same figure when he gave that figure a unit.
//   5. THE THING IS HIS. A metric he named (resting HR is not HRV), a capture
//      type he named — a supplement excepted, which is what "took X" means
//      when he names no other kind.
//   6. IT HAPPENED. A message that negates, hedges, plans or asks ("didn't
//      take magnesium", "going to weigh in", "should I take zinc?") states no
//      act, so nothing in it saves at once — the model may still draft a card,
//      or log nothing. Word-based and deliberately blunt (`negatedOrHedged`):
//      a cue ANYWHERE in the message refuses, because "magnesium? no, didn't"
//      puts the negation after the thing. A miss is one extra card; the other
//      direction is a silent write of something that never happened.
//
// A `time` keeps its card too: "this morning" → "08:00" is a figure he did
// not type, and judging which clock spellings match is not worth a false yes.

/** The numbers in a piece of text: "5g", "178.4", "6/10" → 5, 178.4, 6, 10. */
function figuresIn(text: string): number[] {
  return (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => Number(n.replace(',', '.')));
}

/** The words that must be his: letters only, three or more, crude plural folded. */
function wordsIn(text: string): string[] {
  // A spelled-out class rather than `\p{L}`, which is not a safe bet on Hermes.
  return (text.toLowerCase().match(/[a-zß-ɏ]+/g) ?? [])
    .filter((word) => word.length >= 3)
    .map((word) => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word));
}

/**
 * Rules 2 and 3: is every figure and every word of what the call stores one
 * the user typed this turn? `texts` are stored words (absent ones skipped);
 * `figures` are stored numbers (null/absent skipped).
 */
/**
 * Rule 6's cues, matched as whole words or phrases: negation, a plan, a
 * question, a condition. "no" is a cue too ("no magnesium today"), except in
 * the few fixed phrases that report an act went fine ("no issues").
 */
const HEDGE_CUES = [
  'no',
  'not',
  'never',
  'none',
  'nothing',
  'didnt',
  'havent',
  'hasnt',
  'dont',
  'doesnt',
  'wasnt',
  'isnt',
  'wont',
  'cant',
  'couldnt',
  'shouldnt',
  'skip',
  'skipped',
  'skipping',
  'forgot',
  'forget',
  'missed',
  'will',
  'shall',
  'gonna',
  'going to',
  'about to',
  'planning',
  'plan to',
  'want to',
  'wanna',
  'should',
  'could',
  'would',
  'can i',
  'may i',
  'maybe',
  'might',
  'perhaps',
  'probably',
  'if',
  'unless',
  'later',
  'tomorrow',
  'tonight',
];
/** "no" that reports how an act went rather than denying it. */
const NO_THAT_REPORTS = ['no issues', 'no issue', 'no problems', 'no problem', 'no side effects'];

/**
 * Rule 6: does his message negate, hedge, plan or ask rather than report?
 * Any `n't` contraction counts, as does a question mark anywhere.
 */
function negatedOrHedged(userText: string): boolean {
  let text = userText.toLowerCase().replace(/[’‘`]/g, "'");
  if (text.includes('?')) return true;
  if (/[a-z]n't(?![a-z])/.test(text) || /(^|[^a-z])can't(?![a-z])/.test(text)) return true;
  for (const phrase of NO_THAT_REPORTS) text = text.split(phrase).join(' ');
  return HEDGE_CUES.some((cue) => phraseIn(cue, text));
}

function saidThisTurn(
  turn: AutoSaveTurn,
  texts: (string | undefined)[],
  figures: (number | null | undefined)[]
): boolean {
  if (negatedOrHedged(turn.userText)) return false;
  const saidFigures = figuresIn(turn.userText);
  const saidWords = new Set(wordsIn(turn.userText));
  const said = (value: number) => saidFigures.some((n) => Math.abs(n - value) < 1e-9);
  const saidPairs = unitPairs(turn.userText);
  const saidUnits = new Set(saidPairs.map((p) => p.unit));
  for (const text of texts) {
    if (text === undefined) continue;
    if (!figuresIn(text).every(said)) return false;
    if (!wordsIn(text).every((word) => saidWords.has(word))) return false;
    // Rule 4: a stored unit he never typed, or one beside a figure he typed
    // with a different unit, is not his.
    for (const { value, unit } of unitPairs(text)) {
      if (!saidUnits.has(unit)) return false;
      const sameFigure = saidPairs.filter((p) => Math.abs(p.value - value) < 1e-9);
      if (sameFigure.length > 0 && !sameFigure.some((p) => p.unit === unit)) return false;
    }
  }
  return figures.every((value) => value == null || said(value));
}

/** Rule 1: no `date`, or the logical today's. */
function onLogicalToday(args: Record<string, unknown>, now: Date): boolean {
  const date = optDate(args, 'date');
  return date === undefined || date === todayISODate(now);
}

/**
 * Every spelling of a unit, folded to one. Short on purpose: these are what a
 * dose, a measurement or a duration is written in, and nothing else.
 */
const UNIT_SPELLINGS: Record<string, string> = {
  g: 'g',
  gram: 'g',
  grams: 'g',
  mg: 'mg',
  milligram: 'mg',
  milligrams: 'mg',
  mcg: 'mcg',
  'µg': 'mcg',
  'μg': 'mcg',
  ug: 'mcg',
  microgram: 'mcg',
  micrograms: 'mcg',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  oz: 'oz',
  'fl oz': 'oz',
  ounce: 'oz',
  ounces: 'oz',
  ml: 'ml',
  milliliter: 'ml',
  milliliters: 'ml',
  millilitre: 'ml',
  millilitres: 'ml',
  l: 'l',
  liter: 'l',
  liters: 'l',
  litre: 'l',
  litres: 'l',
  iu: 'iu',
  cm: 'cm',
  in: 'in',
  inch: 'in',
  inches: 'in',
  ms: 'ms',
  bpm: 'bpm',
  '%': '%',
  percent: '%',
  min: 'min',
  mins: 'min',
  minute: 'min',
  minutes: 'min',
  hr: 'h',
  hrs: 'h',
  hour: 'h',
  hours: 'h',
};

/** One spelling of a unit token ("lbs" → "lb"); an unknown token as given. */
function foldUnit(unit: string): string {
  const token = unit.trim().toLowerCase();
  return UNIT_SPELLINGS[token] ?? token;
}

/**
 * A figure followed by a unit token ("5 g", "80kg", "2000 IU"), the longest
 * spelling tried first. No spelling holds a regex metacharacter but `%`, which
 * is literal in a pattern.
 */
const UNIT_PAIR = new RegExp(
  '(\\d+(?:[.,]\\d+)?)\\s*(' +
    Object.keys(UNIT_SPELLINGS)
      .sort((a, b) => b.length - a.length)
      .join('|') +
    ')(?![a-zµμ])',
  'g'
);

/**
 * Rule 4's tokens: each figure that carries a unit, with the unit folded.
 * Only a unit BESIDE a figure counts, so "in the morning" is not inches.
 */
function unitPairs(text: string): { value: number; unit: string }[] {
  return [...text.toLowerCase().matchAll(UNIT_PAIR)].map((m) => ({
    value: Number(m[1]!.replace(',', '.')),
    unit: foldUnit(m[2]!),
  }));
}

/** Does `phrase` (lowercase) appear in `text` as whole words? */
function phraseIn(phrase: string, text: string): boolean {
  const lower = text.toLowerCase();
  const letter = /[a-z]/;
  for (let i = lower.indexOf(phrase); i !== -1; i = lower.indexOf(phrase, i + 1)) {
    const before = lower[i - 1] ?? '';
    const after = lower[i + phrase.length] ?? '';
    if (!letter.test(before) && !letter.test(after)) return true;
  }
  return false;
}

/** A unit token he typed himself ("500 ml", "80kg"), not one the model chose. */
function unitSaid(unit: string, text: string): boolean {
  const token = unit.toLowerCase().replace(/[^a-z%]/g, '');
  return token.length > 0 && new RegExp(`(^|[^a-z])${token}([^a-z]|$)`).test(text.toLowerCase());
}

// --- log_metric --------------------------------------------------------------

const METRIC_KEYS = ['weight', 'body_fat', 'waist', 'hrv', 'rhr', 'water'] as const;

/** Rule 5: the metric is one he named — the keypad parser's keywords, plus "weighed". */
function metricNamed(key: MetricKey, text: string): boolean {
  const words = [...(metricByKey(key)?.keywords ?? []), ...(key === 'weight' ? ['weighed'] : [])];
  return words.some((word) => phraseIn(word, text));
}

/**
 * Validated input → canonical value + display string, shared by summary/execute.
 *
 * An UNQUALIFIED value ("weight 80") is interpreted in the user's chosen display
 * unit (Settings › Units) via {@link resolveDisplay} — exactly like the keypad —
 * so a kg-preference user's "80" stores 80 kg, not 36 kg. An explicit `unit`
 * token in the call ("80 kg", "waist 90 cm") always wins over the preference.
 * The `db` handle carries the preference in; every call site already holds it.
 */
function parseMetricInput(
  input: Record<string, unknown>,
  db: Database
): {
  key: MetricKey;
  canonical: number;
  display: string;
} {
  const args = asRecord(input);
  const key = reqEnum(args, 'metric', METRIC_KEYS);
  const value = reqNumber(args, 'value');
  const unit = optString(args, 'unit')?.toLowerCase();
  const metric = metricByKey(key)!;
  const spec = resolveDisplay(metric, getPreferences(db).units);

  let canonical: number;
  if (unit !== undefined) {
    const convert = metric.units?.[unit];
    if (!convert) {
      throw new Error(
        `"unit" ${unit} is not valid for ${key}; use ${Object.keys(metric.units ?? {}).join('/') || metric.displayUnit}.`
      );
    }
    canonical = convert(value);
  } else {
    canonical = spec.toCanonical(value);
  }
  if (!isLoggableCanonical(metric, canonical)) {
    throw new Error(`${key} value out of loggable range.`);
  }
  const display = `${roundToSpec(spec, spec.fromCanonical(canonical))} ${spec.unit}`;
  return { key, canonical, display };
}

const logMetricTool: CoachTool = {
  name: 'log_metric',
  description:
    'Log one body/vital measurement: weight, body_fat, waist, hrv, rhr, or water. Values are ' +
    'in the user\'s display units unless "unit" names another. Use when the user states a ' +
    'measurement ("weight was 178 this morning").',
  inputSchema: {
    type: 'object',
    properties: {
      metric: { type: 'string', enum: [...METRIC_KEYS] },
      value: { type: 'number' },
      unit: {
        type: 'string',
        description: 'Optional explicit unit token ("kg", "cm", "ml") — overrides the preference.',
      },
      ...DATE_PROPERTY,
    },
    required: ['metric', 'value'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const { key, display } = parseMetricInput(input, db);
    return `Log ${metricByKey(key)!.label.toLowerCase()} ${display}${pastDateSuffix(asRecord(input), context?.now)}`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const { key, canonical, display } = parseMetricInput(input, db);
    // What the keypad calls (the parity rule), so a glass the Coach logs goes
    // to Apple Health when it is logged, as a tapped one does.
    // The id is the Log feed's (a body reading as `id:column`): what the
    // `captures` delete takes, so a weight saved at once can be undone.
    const id = logMetricCapture(db, logDate(args, context.now), key, canonical);
    return json({ logged: true, id, metric: key, value: display });
  },
  // Saves at once only when the metric, the value and any unit are what he
  // typed — and the unit it saves in is the one he typed, if he typed one.
  autoApprove: (input, db, context, turn) => {
    const args = asRecord(input);
    if (!onLogicalToday(args, context.now)) return false;
    const key = reqEnum(args, 'metric', METRIC_KEYS);
    if (!metricNamed(key, turn.userText)) return false;
    const unit = optString(args, 'unit');
    if (unit !== undefined && !unitSaid(unit, turn.userText)) return false;
    // "weight 80kg" with no unit in the call saves 80 in his DISPLAY unit:
    // a unit he typed for this metric that is not the one saved is a card.
    const metric = metricByKey(key)!;
    const saved = foldUnit(unit ?? resolveDisplay(metric, getPreferences(db).units).unit);
    const vocabulary = new Set(
      [...Object.keys(metric.units ?? {}), metric.displayUnit].map(foldUnit)
    );
    const typed = unitPairs(turn.userText)
      .map((p) => p.unit)
      .filter((u) => vocabulary.has(u));
    if (typed.length > 0 && !typed.includes(saved)) return false;
    return saidThisTurn(turn, [], [reqNumber(args, 'value')]);
  },
  undoDomain: 'captures',
};

// --- log_meal ----------------------------------------------------------------

/**
 * The four optional macros, each rejected if negative — the `meals` table
 * enforces CHECK(kcal IS NULL OR kcal >= 0) (and the same for every macro) since
 * 0002, so a negative would pass the card and only blow up at INSERT. Shared by
 * summary and execute so the card can never show a value execute then rejects.
 */
function parseMealMacros(args: Record<string, unknown>): {
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
} {
  const read = (key: string): number | null => {
    const value = optNumber(args, key);
    if (value !== undefined && value < 0) throw new Error(`"${key}" cannot be negative.`);
    return value ?? null;
  };
  return {
    kcal: read('kcal'),
    protein_g: read('protein_g'),
    carbs_g: read('carbs_g'),
    fat_g: read('fat_g'),
  };
}

const logMealTool: CoachTool = {
  name: 'log_meal',
  // TRIMMED 2026-08-26 to pay for save_knowledge_entry's `section`
  // (db/coach-eval.test.mjs §6: "the next addition trims"). What went was a
  // sentence enumerating this schema's OWN property names — "(kcal, protein_g,
  // carbs_g, fat_g) and wall-clock time" — which the properties directly below
  // it declare, `time` with its own format description. A description that
  // recites its schema is the same duplication class as a description that
  // recites a system-prompt rail.
  description:
    'Log an eaten meal, macros optional. Use when the user describes food they ate; ' +
    'estimate macros only if asked, and say so.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'e.g. "Salmon, rice, broccoli"' },
      time: { type: 'string', description: '24h "HH:MM", omit if unknown.' },
      kcal: { type: 'number', minimum: 0 },
      protein_g: { type: 'number', minimum: 0 },
      carbs_g: { type: 'number', minimum: 0 },
      fat_g: { type: 'number', minimum: 0 },
      notes: { type: 'string' },
      ...DATE_PROPERTY,
    },
    required: ['name'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, _db, context) => {
    const args = asRecord(input);
    const name = reqString(args, 'name');
    // Validate exactly what execute enforces — negative macros (the meals CHECK)
    // and a malformed time — so an approvable card can never carry a value the
    // INSERT then rejects.
    const values = parseMealMacros(args);
    optTime(args, 'time');
    // Everything consequential goes on the card — approving writes ALL of it.
    const macros = [
      ['kcal', values.kcal, 'kcal'],
      ['protein', values.protein_g, 'g protein'],
      ['carbs', values.carbs_g, 'g carbs'],
      ['fat', values.fat_g, 'g fat'],
    ]
      .filter(([, value]) => value != null)
      .map(([, value, unit]) => `${Math.round(value as number)} ${unit}`)
      .join(', ');
    return `Log meal "${name}"${macros ? ` · ${macros}` : ''}${pastDateSuffix(args, context?.now)}`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const id = logMeal(db, {
      // The model's words for what he said, not a name he typed (0073).
      name_typed: false,
      date: logDate(args, context.now),
      time: optTime(args, 'time') ?? null,
      name: reqString(args, 'name'),
      ...parseMealMacros(args),
      notes: optString(args, 'notes') ?? null,
    });
    return json({ logged: true, id });
  },
  // A meal in his words saves at once; an ESTIMATE does not. Macros the model
  // produced are its numbers, and they move the day's totals and every target
  // read off them, so they keep the card. Macros he typed himself are his.
  autoApprove: (input, _db, context, turn) => {
    const args = asRecord(input);
    if (!onLogicalToday(args, context.now) || optString(args, 'time') !== undefined) return false;
    const macros = parseMealMacros(args);
    return saidThisTurn(
      turn,
      [reqString(args, 'name'), optString(args, 'notes')],
      [macros.kcal, macros.protein_g, macros.carbs_g, macros.fat_g]
    );
  },
  undoDomain: 'meals',
};

// --- log_workout -------------------------------------------------------------

const WORKOUT_KINDS: readonly WorkoutKind[] = ['strength', 'cardio', 'mobility', 'other'];
const SET_UNITS = ['lb', 'kg'] as const;

type ParsedSet = SetInput & { displayLine: string };

/**
 * Resolve a spoken exercise name to a catalog id — the identity every piece of
 * engine intelligence (e1RM, freshness, volume, progression) keys on. A set
 * stored with a NULL exercise_id is invisible to all of it, so the more the
 * user logged through the Coach, the blinder "Train today" got (the 2026-08-08
 * review's self-defeating loop).
 *
 * It delegates to the ONE matcher (`resolveExerciseByName`) rather than keeping
 * its own, and that is the 2026-08-14 fix. The copy that used to live here
 * matched on strict exact name or alias, which is why the loop was never really
 * closed: people write their logs in plurals, so "lat pulldowns" and "barbell
 * rows" resolved to nothing and a whole Coach-logged back day left the body
 * figure almost untouched. The shared resolver de-pluralises and keeps the
 * labs-pipeline discipline — a UNIQUE match resolves, anything ambiguous stays
 * null rather than guessing, so "Press" is still null (pinned by §27 of
 * db/coach-tools.test.mjs) and "Bench" never becomes "Bench Press" while a
 * "Bench Dip" also exists.
 *
 * Kept as a named local because `unmatchedExercises` in the tool result must be
 * computed from exactly the answer the row will be given.
 */
function resolveExerciseId(db: Database, name: string): string | null {
  return resolveExerciseByName(db, name);
}

/**
 * Sets arrive in the user's weight unit by default (their Settings preference —
 * lb or kg), which an explicit per-set `unit` overrides; conversion to canonical
 * kg happens here, never in the model, and the display line renders back in the
 * same preferred unit (measuredSetLine) so the confirmation card matches the app.
 * Each set also resolves its catalog exercise_id (see resolveExerciseId).
 */
function parseSets(input: Record<string, unknown>, db: Database): ParsedSet[] {
  const raw = input['sets'];
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('"sets" must be an array.');
  const units = getPreferences(db).units;
  return raw.map((entry) => {
    const set = asRecord(entry);
    const exercise = reqString(set, 'exercise');
    const reps = optNumber(set, 'reps') ?? null;
    const weight = optNumber(set, 'weight') ?? null;
    const unit = optEnum(set, 'unit', SET_UNITS) ?? units.weight;
    const weightKg = weight == null ? null : unit === 'kg' ? weight : lbToKg(weight);
    // Time and distance (0046) arrive CANONICAL — seconds and metres — which is
    // why neither takes a unit property the way weight does. "I ran five miles"
    // is a conversion the model does once, correctly, at no schema cost; the
    // property NAMES carry the units, which is the cheapest description there
    // is against the tool-schema token ceiling.
    const exerciseId = resolveExerciseId(db, exercise);
    // MASKED HERE, not just in the repository. `insertSet` nulls whatever the
    // movement does not measure, and the confirmation card must promise the row
    // that will actually exist — otherwise a model that guesses "Plank 3 × 45
    // lb" gets that approved and then stores a bare 90-second hold. One rule,
    // two callers (maskByMeasures).
    const measures = exerciseId == null ? null : exerciseMeasures(db, exerciseId);
    const raw = {
      reps,
      weightKg,
      durationSec: optNumber(set, 'duration_s') ?? null,
      distanceM: optNumber(set, 'distance_m') ?? null,
    };
    const fields = measures == null ? raw : maskByMeasures(measures, raw);
    // What the weight COUNTS (0062), said on the card before he approves it:
    // "DB bench 3 × 8 with 60s" read as 60 lb PER HAND must not be stored as a
    // total, or it raises the movement's records for good and every honest
    // session after it reads as a stall. Payload text, not schema — the §6
    // ceilings are untouched. A free-text movement has no basis to state.
    const basis =
      exerciseId == null ? null : (exerciseLoadBases(db, [exerciseId]).get(exerciseId) ?? null);
    return {
      exercise,
      exerciseId,
      ...fields,
      // A run's whole content is its time and distance — a card reading just
      // "Treadmill Run" would be asking the owner to approve a blank.
      displayLine: `${exercise} ${measuredSetLine(fields, units, basis)}`,
    };
  });
}

const logWorkoutTool: CoachTool = {
  name: 'log_workout',
  // TRIMMED 2026-08-26, same trade and same duplication class as log_meal
  // above: "name, kind (strength/cardio/mobility/other), duration in minutes,
  // and optional strength sets" listed four properties the schema declares one
  // line below, and inlined `kind`'s enum verbatim beside the enum itself.
  //
  // TRIMMED AGAIN 2026-09-14, and this one is a fact the app no longer has.
  // `name` was a REQUIRED property with an example ("Upper A", "Zone 2 ride")
  // — 25 tokens spent asking the model to invent a string that goes into
  // `workouts.name`, a column the owner retired on 2026-08-14 (*"Workouts dont
  // need names, remove this"*) and that NOTHING has rendered since: the session
  // list titles itself off its movements (`sessionTitle`), the logger shows no
  // name field, and the repository already defaults the column to ''. The
  // confirmation card quoted the invented name back — the one place it was
  // visible, and a label the owner would never see again after approving it.
  // It pays for B1's `duration_s` / `distance_m` on the set item.
  description: 'Log a training session, sets optional. Use when the user reports a workout.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: { type: 'string', enum: [...WORKOUT_KINDS] },
      duration_min: { type: 'number', minimum: 0 },
      notes: { type: 'string' },
      sets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            exercise: { type: 'string' },
            reps: { type: 'number', minimum: 0 },
            weight: {
              type: 'number',
              minimum: 0,
              description: "In `unit`; defaults to the user's weight unit.",
            },
            unit: { type: 'string', enum: [...SET_UNITS] },
            // Seconds and metres — the property names are the units, which is
            // why neither carries a description. A plank is duration_s alone; a
            // run is duration_s + distance_m and no reps. Fields the exercise
            // does not measure are dropped by the repository, not stored.
            duration_s: { type: 'number', minimum: 0 },
            distance_m: { type: 'number', minimum: 0 },
          },
          required: ['exercise'],
          additionalProperties: false,
        },
      },
      ...DATE_PROPERTY,
    },
    required: ['kind'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const args = asRecord(input);
    // execute requires a valid kind (reqEnum); check it here so a bad or missing
    // enum fails before the approve, not after.
    reqEnum(args, 'kind', WORKOUT_KINDS);
    const duration = optNumber(args, 'duration_min');
    const sets = parseSets(args, db);
    const now = context?.now ?? new Date();
    // Item 70: the card names the Training row the save will tick, so the
    // approve covers it. No routine — the Coach logs free sessions — so only a
    // row that names no saved workout can be meant.
    //
    // `arriveDay` first (fix3), as execute's tick does: the Coach tab can be
    // the first thing to touch today, and a card read over a day not yet
    // arrived named no row while execute, arriving it, ticked one. Idempotent,
    // the same call Home and the caffeine check make. The row is held in the
    // context, and execute ticks that one only (`tickTrainingForWorkout`'s
    // `only`): the card is drawn before the gate and re-read after it.
    // Not at draft time (`context.draft`): the unattended pass writes nothing,
    // so its card reads the day as it stands, and the tap's redraw (which
    // does arrive it) refuses as stale if that names a row the draft did not.
    const today = todayISODate(now);
    const date = logDate(args, now);
    if (date === today && !context?.draft) arriveDay(db, today);
    const row = trainingRowFor(db, { date, routineId: null, away: false }, today);
    if (context) context.trainingRow = row;
    const parts = [
      'Log workout',
      ...(duration != null ? [`${Math.round(duration)} min`] : []),
      ...sets.map((s) => s.displayLine),
      ...(row ? [`ticks Training: ${row.title}`] : []),
    ];
    return parts.join(' · ') + pastDateSuffix(args, context?.now);
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const sets = parseSets(args, db);
    const id = logWorkout(
      db,
      {
        date: logDate(args, context.now),
        kind: reqEnum(args, 'kind', WORKOUT_KINDS),
        durationMin: optNumber(args, 'duration_min') ?? null,
        notes: optString(args, 'notes') ?? null,
      },
      sets.map(({ exercise, exerciseId, reps, weightKg, durationSec, distanceM }) => ({
        exercise,
        exerciseId,
        reps,
        weightKg,
        durationSec,
        distanceM,
      }))
    );
    // Pair-on-save, exactly as the free-form logger does after the same
    // `logWorkout` (round 3, owner item 94: "fully automatic, no manual
    // syncing"). Without it a session the Coach logged waited for the next
    // Health sync to meet the watch's copy of it. Bookkeeping, not part of the
    // write the card described: the session is committed, so a pairing problem
    // must not turn this receipt into an error.
    try {
      pairIngestedWorkouts(db, context.now);
    } catch {
      // The next sync runs the same pass.
    }
    // Item 70: the row the card named, and only that one (fix3) — after the
    // commit, in its own try, for the pairing's reason. A card that named none
    // (or no card at all) ticks nothing, and a named row that was ticked,
    // skipped or removed while the card was open stays as he left it: the
    // receipt is the card's line, so the result says what really happened. The
    // reminder re-sync is the Coach tab's, after every turn.
    const named = context.trainingRow ?? null;
    let ticked: string | null = null;
    let tickFailed = false;
    try {
      ticked =
        tickTrainingForWorkout(db, id, todayISODate(context.now), named?.id ?? null)?.title ?? null;
    } catch {
      // A row left open is one tap on Home.
      tickFailed = true;
    }
    // Unmatched names still log (free-text sets are valid) but stay invisible
    // to e1RM/freshness/progression — tell the model so it can tell the user.
    const unmatched = [...new Set(sets.filter((s) => !s.exerciseId).map((s) => s.exercise))];
    return json({
      logged: true,
      id,
      ...(ticked !== null ? { tickedTraining: ticked } : {}),
      ...(named !== null && ticked === null
        ? {
            trainingNotTicked: named.title,
            trainingNote: tickFailed
              ? `The card said this would tick Training: ${named.title}, but the tick failed. ` +
                'The session is saved; the row is one tap on Home. Tell the user.'
              : `The card said this would tick Training: ${named.title}, but that row was no ` +
                'longer open when the session saved, so nothing was ticked. Tell the user.',
          }
        : {}),
      ...(unmatched.length > 0
        ? {
            unmatchedExercises: unmatched,
            note:
              'These set names did not uniquely match the exercise catalog, so they will not ' +
              'count toward strength progression/freshness. Suggest the exact catalog name ' +
              'next time.',
          }
        : {}),
    });
  },
};

// --- log_symptom -------------------------------------------------------------

const logSymptomTool: CoachTool = {
  name: 'log_symptom',
  description:
    'Log a symptom (headache, brain fog, GI, pain…) with optional 1–10 severity, body ' +
    'area, time, and note. Use when the user reports feeling off.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      severity: { type: 'integer', minimum: 1, maximum: 10 },
      body_area: { type: 'string' },
      time: { type: 'string', description: '24h "HH:MM", omit if unknown.' },
      notes: { type: 'string' },
      ...DATE_PROPERTY,
    },
    required: ['name'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, _db, context) => {
    const args = asRecord(input);
    const name = reqString(args, 'name');
    const severity = optNumber(args, 'severity');
    // Match execute's guards at CARD time — a severity of 5.5 or a malformed
    // time must fail before the user approves, not after.
    if (severity !== undefined && (!Number.isInteger(severity) || severity < 1 || severity > 10)) {
      throw new Error('"severity" must be an integer from 1 to 10.');
    }
    optTime(args, 'time');
    return `Log symptom "${name}"${severity != null ? ` · ${severity}/10` : ''}${pastDateSuffix(args, context?.now)}`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const severity = optNumber(args, 'severity');
    if (severity !== undefined && (!Number.isInteger(severity) || severity < 1 || severity > 10)) {
      throw new Error('"severity" must be an integer from 1 to 10.');
    }
    const id = logSymptom(db, {
      date: logDate(args, context.now),
      time: optTime(args, 'time') ?? null,
      name: reqString(args, 'name'),
      severity: severity ?? null,
      bodyArea: optString(args, 'body_area') ?? null,
      notes: optString(args, 'notes') ?? null,
    });
    return json({ logged: true, id });
  },
  autoApprove: (input, _db, context, turn) => {
    const args = asRecord(input);
    if (!onLogicalToday(args, context.now) || optString(args, 'time') !== undefined) return false;
    return saidThisTurn(
      turn,
      [reqString(args, 'name'), optString(args, 'body_area'), optString(args, 'notes')],
      [optNumber(args, 'severity')]
    );
  },
  undoDomain: 'captures',
};

// --- log_capture (supplement / medication / therapy) -------------------------

const CAPTURE_TYPES = ['supplement', 'medication', 'therapy'] as const;
type CaptureType = (typeof CAPTURE_TYPES)[number];

/** Rule 5's words for each capture type. */
const CAPTURE_TYPE_WORDS: Record<CaptureType, string[]> = {
  supplement: ['supplement', 'supplements', 'supp', 'supps', 'vitamin', 'vitamins'],
  medication: [
    'medication',
    'medications',
    'medicine',
    'meds',
    'med',
    'prescription',
    'prescribed',
    'rx',
  ],
  therapy: [
    'therapy',
    'sauna',
    'plunge',
    'ice bath',
    'cold bath',
    'cryo',
    'red light',
    'massage',
    'physio',
  ],
};

/**
 * Rule 5 for a capture: he named its type — or it is a supplement and he named
 * no other kind, since "took creatine" means a supplement and nothing else.
 */
function captureTypeSaid(type: CaptureType, text: string): boolean {
  const named = (t: CaptureType) => CAPTURE_TYPE_WORDS[t].some((word) => phraseIn(word, text));
  if (named(type)) return true;
  return type === 'supplement' && !named('medication') && !named('therapy');
}

const logCaptureTool: CoachTool = {
  name: 'log_capture',
  description:
    'Log a supplement, medication, or therapy taken/done, as one display line — e.g. ' +
    '"Creatine · 5 g", "Sauna · 20 min". Use when the user says they took or did one.',
  inputSchema: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [...CAPTURE_TYPES] },
      title: { type: 'string', description: 'Display line, e.g. "Magnesium · 400 mg".' },
      ...DATE_PROPERTY,
    },
    required: ['type', 'title'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, _db, context) => {
    const args = asRecord(input);
    return `Log ${reqEnum(args, 'type', CAPTURE_TYPES)}: ${reqString(args, 'title')}${pastDateSuffix(args, context?.now)}`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const id = logCapture(
      db,
      logDate(args, context.now),
      reqEnum(args, 'type', CAPTURE_TYPES),
      reqString(args, 'title')
    );
    return json({ logged: true, id });
  },
  // "Creatine · 5 g" saves at once when he said creatine and 5 g; a dose the
  // model filled in from his protocol is not his, and keeps the card, as does
  // a type he did not name.
  autoApprove: (input, _db, context, turn) => {
    const args = asRecord(input);
    return (
      onLogicalToday(args, context.now) &&
      captureTypeSaid(reqEnum(args, 'type', CAPTURE_TYPES), turn.userText) &&
      saidThisTurn(turn, [reqString(args, 'title')], [])
    );
  },
  undoDomain: 'captures',
};

// --- log_note ----------------------------------------------------------------

const logNoteTool: CoachTool = {
  name: 'log_note',
  description:
    'Save a free-text note to the day\'s log ("slept badly, 3am wake"). Use when the ' +
    'user says something worth remembering that fits no structured tool.',
  inputSchema: {
    type: 'object',
    properties: { text: { type: 'string' }, ...DATE_PROPERTY },
    required: ['text'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, _db, context) => {
    const args = asRecord(input);
    return `Save note: "${reqString(args, 'text')}"${pastDateSuffix(args, context?.now)}`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const id = logNote(db, logDate(args, context.now), reqString(args, 'text'));
    return json({ logged: true, id });
  },
  // His words, saved as he said them. A summary of them keeps the card.
  autoApprove: (input, _db, context, turn) => {
    const args = asRecord(input);
    return onLogicalToday(args, context.now) && saidThisTurn(turn, [reqString(args, 'text')], []);
  },
  undoDomain: 'captures',
};

// --- set_reminder ------------------------------------------------------------

const REPEATS = ['once', 'daily', 'weekly'] as const;

/** Weekday / month names spelled out by hand: Hermes ships no `Intl`, so
 * `toLocaleDateString` is unavailable on device. Sunday-first, matching getDay(). */
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/** "Sat 8 Aug" for a validated "YYYY-MM-DD". Split componentwise and fed to the
 * Date CONSTRUCTOR — never `new Date('2026-08-08')`, which some runtimes read as
 * UTC midnight and would print the wrong weekday west of Greenwich. */
function humanDay(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${WEEKDAY_NAMES[new Date(y, m - 1, d).getDay()]} ${d} ${MONTH_NAMES[m - 1]}`;
}

/**
 * The day part of a reminder's confirmation line: empty when the reminder lands
 * TODAY (nothing to warn about), otherwise the day named plainly —
 * " · tomorrow (Sat 8 Aug)". This is the whole point of threading `context`
 * into `confirmSummary`: approving "at 09:00" at 22:00 writes a row dated
 * tomorrow, and the card has to say so.
 *
 * Relative wording is only used for a one-off, where the date IS the day the
 * thing happens. A weekly's date is an anchor picking a weekday, so it is
 * printed as the ISO day plus its weekday and nothing else.
 */
function reminderDaySuffix(date: string | null, repeat: string, now: Date): string {
  if (date == null) return '';
  if (repeat !== 'once') return ` · ${date} (${humanDay(date)})`;
  const dayFrom = (offset: number) => shiftISODate(todayISODate(now), offset);
  if (date === dayFrom(0)) return '';
  if (date === dayFrom(1)) return ` · tomorrow (${humanDay(date)})`;
  if (date === dayFrom(-1)) return ` · yesterday (${humanDay(date)})`;
  return ` · ${date} (${humanDay(date)})`;
}

const setReminderTool: CoachTool = {
  name: 'set_reminder',
  description:
    // Compressed 2026-08-10 (token budget), then again 2026-08-11. The one-off
    // pinning rule and the notification-reporting rule are still load-bearing —
    // they have MOVED, into the system prompt's Reminders bullet, which is
    // cached once for the whole registry rather than restated per tool. Only
    // the shape of this call stays here.
    'Create a reminder: title, optional 24h "HH:MM" time, optional "YYYY-MM-DD" date, repeat ' +
    'once/daily/weekly (weekly needs a date to anchor its weekday). Use when asked, or propose ' +
    'one when a logging gap warrants a nudge. Check list_reminders first to avoid duplicates.',
  // 0064: `checkin` PAID FOR by the two property descriptions that only
  // restated the description's own "HH:MM" and "YYYY-MM-DD" — ~20 tokens out,
  // ~25 in. Its explanation lives in the property, so the system prompt pays
  // nothing (the plan's §4 "ceiling squeeze").
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'Imperative, e.g. "Take magnesium".' },
      time: { type: 'string' },
      date: { type: 'string' },
      repeat: { type: 'string', enum: [...REPEATS] },
      notes: { type: 'string' },
      checkin: {
        type: 'boolean',
        description: 'For "check in with me about X": you speak first when it is tapped.',
      },
    },
    required: ['title'],
    additionalProperties: false,
  },
  readOnly: false,
  // Takes `context` because the day is DERIVED, not just passed: a bare-time
  // one-off is pinned as it saves, and after that clock time has gone by the
  // day it pins to is TOMORROW. Resolving it here through the very function
  // createReminder uses, against the SAME CoachToolContext instance execute
  // receives, is what keeps the card and the row from disagreeing. `context` is
  // required (see tools/types.ts): the service reads the clock once per tool
  // call, so there is no second read for the two to drift apart across however
  // long the user takes to approve.
  confirmSummary: (input, _db, context) => {
    const args = asRecord(input);
    const title = reqString(args, 'title');
    const time = optTime(args, 'time');
    const repeat = optEnum(args, 'repeat', REPEATS) ?? 'once';
    // execute refuses a weekly with no anchoring date (createReminder can't pick
    // a weekday without one); enforce it HERE so that refusal never rides in on
    // a card the user is invited to approve.
    if (repeat === 'weekly' && optDate(args, 'date') === undefined) {
      throw new Error('A weekly reminder needs a "date" anchoring its weekday.');
    }
    const now = context.now;
    const day =
      optDate(args, 'date') ?? (repeat === 'once' && time ? resolveOneOffDay(time, now) : null);
    const cadence = repeat === 'once' ? '' : ` · ${repeat}`;
    const when = reminderDaySuffix(day, repeat, now);
    // A check-in says so on the card: approving one means agreeing to a paid
    // Coach reply when it is tapped, not only to a buzz.
    const kind = optBool(args, 'checkin') === true ? 'check-in' : 'reminder';
    return `Set ${kind} "${title}"${time ? ` at ${time}` : ''}${cadence}${when}`;
  },
  // Async because the honest answer isn't knowable until the OS has been asked:
  // whether a notification exists depends on the running binary, the permission
  // grant and the clock. So we resync and report the OBSERVED outcome rather
  // than letting the description promise one (see notifications/reminders.ts).
  // `date` in the result is read back off the SAVED ROW, not off the input, so
  // it reports the day a bare-time one-off was actually pinned to (today or
  // tomorrow — createReminder resolves it once, against context.now).
  execute: async (db, input, context) => {
    const args = asRecord(input);
    const repeat = optEnum(args, 'repeat', REPEATS) ?? 'once';
    const date = optDate(args, 'date');
    if (repeat === 'weekly' && date === undefined) {
      throw new Error('A weekly reminder needs a "date" anchoring its weekday.');
    }
    const id = createReminder(
      db,
      {
        title: reqString(args, 'title'),
        time: optTime(args, 'time') ?? null,
        date: date ?? null,
        repeat,
        createdBy: 'ai',
        notes: optString(args, 'notes') ?? null,
        checkin: optBool(args, 'checkin') === true,
      },
      context.now
    );
    const saved = listActiveReminders(db).find((r) => r.id === id);
    const notification = await syncAndReportForReminder(db, id, context.now);
    return json({ created: true, id, repeat, date: saved?.date ?? null, notification });
  },
};

// `complete_reminder` and `dismiss_reminder` RETIRED 2026-09-19 into
// `edit_record { domain: 'reminders', fields: { status } }` — both were one
// `UPDATE reminders SET status`, and the two of them cost 259 tokens of the
// cached prefix. The cards, the id-resolution and the recurring-reminder rail
// all moved intact to src/lib/ai/domains/status-domains.ts; the rail is now a
// card-time throw plus a `list_reminders` payload note, because a generic
// tool's description cannot carry domain prose. See `RETIRED_WRITE_NAMES` in
// ./index — a stored call naming either of these must still print its receipt.

// --- update_protocol (versioned stack / routine edit) ------------------------

/**
 * The COMPLETE new content — ordered phases of items — validated and
 * canonicalized through the same `normalizeContent` + `validateContent` the
 * editor uses, so a Coach-written version is byte-identical to a hand-edited
 * one and a document the editor would refuse cannot arrive by tool instead.
 *
 * Every throw names the offending path (`phases[1].items[3].cadence`) and, for
 * a cadence, the vocabulary — so the model can fix the call rather than have a
 * broken protocol persisted or an item silently dropped.
 *
 * **Item ids are inherited by title from the live content.** The tool contract
 * is a complete replacement, so the model re-sends every item it is keeping;
 * minting fresh ids for those would reset each item's identity, which is what
 * an N-per-week quota counts on and what the version diff matches by. Matched
 * as a MULTISET, because a stack may legitimately list the same title twice.
 */
function parseProtocolContentInput(
  db: Database,
  input: Record<string, unknown>,
  live: ProtocolContent
): ProtocolContent {
  const raw = input['phases'];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(
      '"phases" must be a non-empty array — the COMPLETE new content. One phase is the normal case.'
    );
  }

  const inherited = new Map<string, string[]>();
  for (const item of allItems(live)) {
    const key = item.title.trim().toLowerCase();
    inherited.set(key, [...(inherited.get(key) ?? []), item.id]);
  }
  const idFor = (title: string): string =>
    inherited.get(title.trim().toLowerCase())?.shift() ?? newId(db);

  // `remind` (C10) is INHERITED, not accepted from the model.
  //
  // The tool contract is "anything you omit is DROPPED", which is right for the
  // PLAN — the model is shown the plan and re-sends it. It is wrong for this:
  // whether an item nudges the phone is the owner's setting, `get_protocols`
  // does not spend prompt tokens saying so, and a model that cannot see a field
  // cannot re-send it. Without this, any Coach edit would silently switch off
  // every reminder in the protocol. Keyed on the id `idFor` just resolved, so a
  // renamed item that inherits an id keeps its reminder and a genuinely new
  // item starts off. An item the edit leaves untimed has it forced off by
  // `normalizeItem` regardless — a notification needs a moment to fire at.
  //
  // ## `notes` is deliberately NOT inherited the same way (2026-09-19)
  //
  // It was the same defect — the model could not see the field, so every edit
  // erased every rationale line — and it has the opposite fix. `get_protocols`
  // now EMITS `notes`, which costs the schema budget nothing, so the model
  // re-sends a note exactly as it re-sends a dose and the complete-set rule is
  // true for this field too.
  //
  // Inheriting it by id was considered and rejected on three grounds. The
  // `remind` exception above is justified BY invisibility, and emitting `notes`
  // removes that justification. The prompt's "anything you omit is DROPPED"
  // would become false for one field, which needs a sentence the prompt does
  // not have the tokens for. And `optString` returns `undefined` for an absent
  // key and for an empty string alike, so at the item below "omitted" and
  // "cleared" are ONE case: inheritance would make a note un-clearable by the
  // Coach, and letting it reword but not clear would need a sentinel value plus
  // a second sentence to explain it.
  //
  // The owner's call (2026-09-19): he writes the why-line in the item editor;
  // the Coach reads it, re-sends it, and in an update he APPROVES may reword or
  // clear it — clearing is omitting, the complete-set rule — and the
  // confirmation card names the item whose note changed, so neither is silent.
  const remindById = new Map<string, boolean>();
  for (const item of allItems(live)) remindById.set(item.id, item.remind);

  // Round 4 (C1/P1): `workout` and `sessions` name SAVED WORKOUTS by name, the
  // way get_protocols prints them — exact after trim and case-fold, never a
  // substring (the Labs rule). A session keeps its id when the item it is in
  // already had a session on that workout, so the rotation's order survives
  // an edit that re-sends it.
  const routineByName = new Map<string, string>();
  for (const r of db.all<{ id: string; name: string }>('SELECT id, name FROM routines')) {
    const key = r.name.trim().toLowerCase();
    if (key !== '' && !routineByName.has(key)) routineByName.set(key, r.id);
  }
  const routineNamed = (name: string, path: string): { id: string; name: string } => {
    const id = routineByName.get(name.trim().toLowerCase());
    if (!id) {
      throw new Error(
        `${path} "${name}" is not a saved workout. Use a saved workout's exact name (get_routines).`
      );
    }
    return { id, name: name.trim() };
  };
  const sessionsById = new Map<string, RotationSession[]>();
  for (const item of allItems(live)) sessionsById.set(item.id, item.sessions ?? []);

  const content = normalizeContent({
    phases: raw.map((entry, p) => {
      const phase = asRecord(entry);
      const items = phase['items'];
      if (!Array.isArray(items)) {
        throw new Error(`phases[${p}].items must be an array of items.`);
      }
      return {
        // Phases are matched to the live ones by POSITION, which is the only
        // stable thing about them — a phase has no natural key, and its title
        // is optional.
        id: live.phases[p]?.id ?? newId(db),
        title: optString(phase, 'title') ?? null,
        duration_days: optNumber(phase, 'duration_days') ?? null,
        items: items.map((raw2, i) => {
          const item = asRecord(raw2);
          if (typeof item['title'] !== 'string' || item['title'].trim().length === 0) {
            throw new Error(`phases[${p}].items[${i}].title must be a non-empty string.`);
          }
          const id = idFor(item['title']);
          const path = `phases[${p}].items[${i}]`;
          const workout = optString(item, 'workout');
          const named = Array.isArray(item['sessions']) ? (item['sessions'] as unknown[]) : [];
          const before = [...(sessionsById.get(id) ?? [])];
          const sessions = named.map((name, k) => {
            if (typeof name !== 'string' || name.trim() === '') {
              throw new Error(`${path}.sessions[${k}] must be a saved workout's name.`);
            }
            const routine = routineNamed(name, `${path}.sessions[${k}]`);
            const at = before.findIndex((s) => s.routine_id === routine.id);
            const kept = at === -1 ? undefined : before.splice(at, 1)[0];
            return { id: kept?.id ?? newId(db), routine_id: routine.id, title: routine.name };
          });
          return {
            id,
            title: item['title'],
            scheduled_time: optTime(item, 'scheduled_time') ?? null,
            dose: optString(item, 'dose') ?? null,
            notes: optString(item, 'notes') ?? null,
            cadence: parseCadence(optString(item, 'cadence'), path),
            remind: remindById.get(id) ?? false,
            ...(workout !== undefined && sessions.length === 0
              ? { routine_id: routineNamed(workout, `${path}.workout`).id }
              : {}),
            ...(sessions.length > 0 ? { sessions } : {}),
          };
        }),
      };
    }),
  });

  const invalid = validateContent(content);
  if (invalid) throw new Error(invalid);
  return content;
}

/** A cadence phrase, or the failure the model can act on. Absent means daily. */
function parseCadence(text: string | undefined, path: string): Cadence {
  if (text === undefined) return DAILY;
  const cadence = parseCadenceText(text);
  if (cadence === null) {
    throw new Error(
      `${path}.cadence "${text}" is not readable. Use: daily | mon,wed,fri | every 3 days | 3/week.`
    );
  }
  return cadence;
}

/** Resolve the slug → protocol, with a message that points the model at the fix. */
function requireProtocol(db: Database, slug: string) {
  const protocol = getProtocolBySlug(db, slug);
  if (!protocol) {
    throw new Error(`No protocol with slug "${slug}". Call get_protocols first for valid slugs.`);
  }
  return protocol;
}

/**
 * The seven values `protocols.type` may take (the CHECK in 0001_init.sql).
 *
 * Declared as a **bare string** in the schema and validated here, rather than
 * as an `enum`. Measured: the seven-value enum costs **52 tokens** of schema on
 * a tool that already has 8 of headroom; a bare string plus this check costs 9,
 * and the error names the whole set — the registry's own pattern, so the model
 * recovers on the next turn either way.
 */
const PROTOCOL_TYPE_VALUES: ProtocolType[] = [
  'daily_routine',
  'supplement_stack',
  'meal_template',
  'training_block',
  'therapy_protocol',
  'sleep_protocol',
  'other',
];

function requireProtocolType(raw: string | undefined): ProtocolType {
  const value = (raw ?? '').trim();
  if ((PROTOCOL_TYPE_VALUES as string[]).includes(value)) return value as ProtocolType;
  throw new Error(
    `"type" must be one of: ${PROTOCOL_TYPE_VALUES.join(', ')}. Got ${value === '' ? 'nothing' : `"${value}"`}.`
  );
}

/**
 * What an `update_protocol` call is: a revision of an existing protocol, or the
 * creation of a new one.
 *
 * **Creation is signalled by the ABSENCE of `protocol_slug`**, not by a
 * sentinel and not by a separate tool. That is load-bearing in one direction:
 * a call that names a slug is ALWAYS an update, so a typo in a slug still
 * errors with "call get_protocols first" and can never silently create a second
 * protocol beside the one the user meant.
 *
 * Why not a separate `create_protocol`: ~150 tokens of schema against the
 * headroom this budget actually has, for a tool whose body would be this one's
 * minus a lookup. The hub's empty state has sent the owner to the Coach to
 * "draft one" since it shipped, and no tool could write the result — the Coach
 * drafted in prose and the path ended there.
 */
type ProtocolTarget =
  | { kind: 'update'; id: string; name: string; slug: string }
  | { kind: 'create'; name: string; type: ProtocolType };

function resolveTarget(db: Database, args: Record<string, unknown>): ProtocolTarget {
  const slug = optString(args, 'protocol_slug');
  if (slug !== undefined) {
    const protocol = requireProtocol(db, slug);
    return { kind: 'update', id: protocol.id, name: protocol.name, slug: protocol.slug };
  }
  const name = optString(args, 'name');
  if (name === undefined) {
    throw new Error(
      'Give "protocol_slug" to change an existing protocol, or "name" and "type" to create one.'
    );
  }
  return { kind: 'create', name, type: requireProtocolType(optString(args, 'type')) };
}

/** The live content of the protocol a call names, for id inheritance + counts. */
const liveContentOf = (db: Database, protocolId: string): ProtocolContent =>
  parseProtocolContent(getCurrentVersion(db, protocolId)?.content ?? null);

/** Two titles by name, more than two by count — a card is one line. */
const nameList = (titles: string[]): string =>
  titles.length <= 2 ? titles.map((t) => `"${t}"`).join(' and ') : `${titles.length} items`;

/**
 * What this call does to the rationale lines, for the confirmation card.
 *
 * The why-line is the owner's writing and the Coach may reword or clear it —
 * clearing is OMITTING, by the complete-set rule, which is exactly the thing a
 * model does by accident. So the card says so out loud rather than letting a
 * note disappear inside "12 items (was 12)", which is what the item counts
 * would otherwise report for a call that wiped every reason in the stack.
 *
 * Compared by inherited ITEM ID, not by title, so a renamed item is still the
 * same item; an item the call ADDS has no previous note and is not a change.
 * An item the call drops is covered by the "(was N)" count.
 */
function linkChangePhrase(live: ProtocolContent, next: ProtocolContent): string {
  // Round 4: a link or rotation dropped by omission is the complete-set rule
  // biting, so the card names it like a cleared why-line.
  const linked = (item: ProtocolItem) =>
    item.sessions && item.sessions.length > 0
      ? item.sessions.map((x) => x.routine_id).join(',')
      : (item.routine_id ?? '');
  const before = new Map(allItems(live).map((item) => [item.id, linked(item)]));
  const cleared: string[] = [];
  const changed: string[] = [];
  for (const item of allItems(next)) {
    const was = before.get(item.id);
    const now = linked(item);
    if (was === undefined ? now === '' : was === now) continue;
    (now === '' ? cleared : changed).push(item.title);
  }
  const parts: string[] = [];
  if (cleared.length > 0) parts.push(`workout link cleared on ${nameList(cleared)}`);
  if (changed.length > 0) parts.push(`workout link set on ${nameList(changed)}`);
  return parts.length === 0 ? '' : ` · ${parts.join('; ')}`;
}

function noteChangePhrase(live: ProtocolContent, next: ProtocolContent): string {
  const before = new Map(allItems(live).map((item) => [item.id, item.notes ?? '']));
  const cleared: string[] = [];
  const rewritten: string[] = [];
  for (const item of allItems(next)) {
    const was = before.get(item.id);
    if (was === undefined) continue;
    const now = item.notes ?? '';
    if (was === now) continue;
    (now === '' ? cleared : rewritten).push(item.title);
  }
  const parts: string[] = [];
  if (cleared.length > 0) parts.push(`why-line cleared on ${nameList(cleared)}`);
  if (rewritten.length > 0) parts.push(`why-line rewritten on ${nameList(rewritten)}`);
  return parts.length === 0 ? '' : ` · ${parts.join('; ')}`;
}

const updateProtocolTool: CoachTool = {
  name: 'update_protocol',
  description:
    // The COMPLETE-SET rule and its "anything omitted is dropped" consequence
    // live once, in the system prompt's VERSIONED SETS bullet, which governs
    // this tool and set_nutrition_targets together (2026-08-11 trim).
    //
    // `apply_today` is GONE (2026-08-25): a protocol edit now always reaches
    // today, by the owner's call, so the flag had one legal value and cost the
    // model a decision it could get wrong in only one direction.
    'Save a new version of a protocol by its slug from get_protocols. "phases" is the COMPLETE ' +
    'new content; it takes effect today. No slug + "name" + "type" creates one.',
  inputSchema: {
    type: 'object',
    properties: {
      protocol_slug: { type: 'string' },
      name: { type: 'string' },
      type: { type: 'string' },
      phases: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string', description: 'e.g. "Loading". Omit if single-phase.' },
            duration_days: {
              type: 'integer',
              description: 'Required except on the LAST phase, which then runs on.',
            },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  scheduled_time: { type: 'string', description: '"HH:MM" 24h.' },
                  dose: { type: 'string', description: 'e.g. "400 mg".' },
                  notes: { type: 'string' },
                  cadence: {
                    type: 'string',
                    description:
                      'daily (default) | mon,wed,fri | every 3 days | 3/week (any 3 days).',
                  },
                  workout: { type: 'string', description: 'Saved workout name; its row opens it.' },
                  sessions: {
                    type: 'array',
                    items: { type: 'string' },
                    description: 'A rotation: saved workout names in order (2+).',
                  },
                },
                required: ['title'],
                additionalProperties: false,
              },
            },
          },
          required: ['items'],
          additionalProperties: false,
        },
      },
      change_notes: { type: 'string', description: 'What changed and why.' },
    },
    required: ['phases', 'change_notes'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db) => {
    const args = asRecord(input);
    const target = resolveTarget(db, args);
    // A protocol that does not exist yet has no live content, and an empty
    // document is exactly what `liveContentOf` returns for a version-less one —
    // so the create path needs no branch here beyond which document to diff.
    const live = target.kind === 'update' ? liveContentOf(db, target.id) : emptyContent();
    const next = parseProtocolContentInput(db, args, live);
    const count = allItems(next).length;
    const plural = count === 1 ? '' : 's';
    if (target.kind === 'create') {
      // No "(was N)" and no why-line clause: there is nothing to replace and no
      // note to lose. What the card must say is that this makes a NEW protocol.
      return `Create "${target.name}": ${count} item${plural} · starts on today's plan`;
    }
    const wasCount = allItems(live).length;
    const notes = optString(args, 'change_notes');
    // "(was N)" makes a destructive replace visible — the user must never
    // approve a stack-wipe thinking it is an add. WHEN it lands is
    // consequential too: approving "add magnesium" and seeing nothing on
    // today's mission reads as a broken promise, so the card says the day.
    // And a why-line change is named ({@link noteChangePhrase}): the counts
    // cannot show it, and clearing one is done by omitting it.
    return (
      `Update "${target.name}": ${count} item${plural} ` +
      `(was ${wasCount})${notes ? ` — ${notes}` : ''}${noteChangePhrase(live, next)}` +
      `${linkChangePhrase(live, next)} ` +
      `· applies to today's plan now`
    );
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const target = resolveTarget(db, args);
    const notes = optString(args, 'change_notes') ?? null;

    if (target.kind === 'create') {
      // ONE transaction for the protocol row and its v1 — a mid-sequence
      // failure cannot strand a version-less protocol that a retry would
      // duplicate. The slug is the repository's to mint, which is why the tool
      // does not take one: a model-chosen slug would collide silently.
      const content = parseProtocolContentInput(db, args, emptyContent());
      const id = createProtocolWithVersion(
        db,
        { name: target.name, type: target.type },
        content,
        notes,
        'ai'
      );
      const created = getProtocol(db, id);
      // It reaches TODAY like every other protocol write, through the same
      // diff: a protocol the user just approved that put nothing on the day
      // would read as a broken promise.
      const rederived = rederiveMissionFromToday(db, todayISODate(context.now));
      return json({
        created: true,
        protocol: created?.slug ?? null,
        versionNumber: 1,
        itemCount: allItems(content).length,
        effective: 'today',
        missionAdded: rederived.added,
        missionRemoved: rederived.removed,
      });
    }

    const content = parseProtocolContentInput(db, args, liveContentOf(db, target.id));
    const versionId = addVersion(db, target.id, content, notes, 'ai');
    const version = getCurrentVersion(db, target.id);
    // The edit reaches TODAY, through the same diff a mode change uses:
    // untouched machine-made rows follow the new content, and everything the
    // user has already acted on is preserved.
    const rederived = rederiveMissionFromToday(db, todayISODate(context.now));
    return json({
      updated: true,
      protocol: target.slug,
      versionId,
      versionNumber: version?.version_number ?? null,
      itemCount: allItems(content).length,
      effective: 'today',
      missionAdded: rederived.added,
      missionRemoved: rederived.removed,
    });
  },
};

// --- remember / forget (durable coach memory, 0028) --------------------------

const MEMORY_CATEGORIES = ['preference', 'constraint', 'context', 'goal'] as const;

const rememberTool: CoachTool = {
  name: 'remember',
  description:
    // The what-not-to-remember rail lives in the system prompt's Memory bullet.
    //
    // TRIMMED BY C14 to help pay for retire_knowledge_entry (db/coach-eval.test
    // .mjs §6: the next addition trims). "a preference, a constraint or adverse
    // reaction (…), stable context, or a goal" spelled out the four values of
    // the `category` enum declared three lines below — the description-recites-
    // its-own-schema class the 2026-08-26 round established as the right thing
    // to delete. The parenthetical EXAMPLE is the half that teaches (it shows
    // the shape and the length, which no enum can), so it survives attached to
    // the sentence it illustrates.
    'Store ONE durable fact so you still know it next conversation — "magnesium citrate upsets ' +
    'his stomach". One sentence per call; the user sees and can delete every memory.',
  inputSchema: {
    type: 'object',
    properties: {
      content: { type: 'string', description: 'The fact, one sentence.' },
      category: { type: 'string', enum: [...MEMORY_CATEGORIES] },
    },
    required: ['content', 'category'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input) => {
    const args = asRecord(input);
    const content = reqString(args, 'content');
    // execute requires a valid category (reqEnum); validate it here so a missing
    // or non-enum category fails before the card is approved.
    reqEnum(args, 'category', MEMORY_CATEGORIES);
    return `Remember: "${content}"`;
  },
  execute: (db, input) => {
    const args = asRecord(input);
    const content = reqString(args, 'content');
    const before = findMemories(db, content, 1);
    const id = rememberFact(db, {
      content,
      category: reqEnum(args, 'category', MEMORY_CATEGORIES),
      source: 'coach',
    });
    // Re-remembering the same line returns the existing row; say so rather
    // than implying a new fact was added.
    const alreadyKnown = before.some((m) => m.id === id);
    return json({ remembered: true, id, alreadyKnown });
  },
};

// `forget` RETIRED 2026-09-19 into `edit_record { domain: 'memories', fields:
// { status: 'archived' } }` (153 tok). `remember` deliberately did NOT fold:
// its input is a fact plus a category, not a patch, and putting a fact into the
// base is not the same act as taking one out. The card is unchanged —
// `Forget: "…"` — and RESTORING is still the user's alone, which is why the
// memories domain accepts `archived` and no other value.

// --- adjust_today (mission surgery, one card) --------------------------------

const ADJUST_ACTIONS = ['complete', 'skip', 'add', 'move', 'remove'] as const;
type AdjustAction = (typeof ADJUST_ACTIONS)[number];

const ADJUST_TYPES: readonly LogEntryType[] = [
  'habit',
  'meal',
  'workout',
  'supplement',
  'medication',
  'therapy',
  'metric',
  'note',
];

type AdjustOp = {
  action: AdjustAction;
  id?: string;
  title?: string;
  type?: LogEntryType;
  scheduledTime?: string | null;
  why?: string;
};

/** Validate the ops array; every op is checked before ANY of them runs. */
function parseAdjustOps(input: Record<string, unknown>): AdjustOp[] {
  const raw = input['ops'];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('"ops" must be a non-empty array of adjustments.');
  }
  return raw.map((entry, i) => {
    const op = asRecord(entry);
    const action = reqEnum(op, 'action', ADJUST_ACTIONS);
    const id = optString(op, 'id');
    const title = optString(op, 'title');
    if (action === 'add') {
      if (!title) throw new Error(`ops[${i}]: "add" needs a "title".`);
    } else if (!id) {
      throw new Error(
        `ops[${i}]: "${action}" needs the item's "id" from get_today_snapshot's mission list.`
      );
    }
    // "move" with no time is a real intent (untimed = any time today), so the
    // key's PRESENCE is what distinguishes it from "not supplied".
    const hasTime = Object.prototype.hasOwnProperty.call(op, 'scheduled_time');
    return {
      action,
      ...(id ? { id } : {}),
      ...(title ? { title } : {}),
      ...(optEnum(op, 'type', ADJUST_TYPES) ? { type: optEnum(op, 'type', ADJUST_TYPES) } : {}),
      ...(hasTime ? { scheduledTime: optTime(op, 'scheduled_time') ?? null } : {}),
      ...(optString(op, 'why') ? { why: optString(op, 'why') } : {}),
    };
  });
}

/** Resolve an op's id to its current row for the confirmation card. */
function missionItemById(db: Database, date: string, id: string) {
  return listMission(db, date).find((m) => m.id === id);
}

const adjustTodayTool: CoachTool = {
  name: 'adjust_today',
  description:
    "Restructure TODAY's mission in one batch: complete / skip / move / remove items by their id " +
    'from get_today_snapshot, and add new ones. One confirmation covers the batch. Today only — ' +
    'edit the protocol to change future days.',
  inputSchema: {
    type: 'object',
    properties: {
      ops: {
        type: 'array',
        minItems: 1,
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: [...ADJUST_ACTIONS] },
            id: { type: 'string', description: "Every action but 'add'." },
            title: { type: 'string', description: "'add' only." },
            type: {
              type: 'string',
              enum: [...ADJUST_TYPES],
              description: "'add' only, default habit.",
            },
            scheduled_time: { type: 'string', description: '"HH:MM" 24h; move or add.' },
            why: { type: 'string', description: "One line; 'add' only." },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    },
    required: ['ops'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const date = todayISODate(context?.now ?? new Date());
    const ops = parseAdjustOps(asRecord(input));
    // Every op is named on the ONE card, resolved to real titles — a batch the
    // user approves must be as legible as a single write.
    const parts = ops.map((op) => {
      const current = op.id ? missionItemById(db, date, op.id) : undefined;
      const name = current?.title ?? op.title ?? op.id ?? 'item';
      switch (op.action) {
        case 'complete':
          return `complete "${name}"`;
        case 'skip':
          return `skip "${name}"`;
        case 'remove':
          return `remove "${name}"`;
        case 'move':
          return `move "${name}" → ${op.scheduledTime ?? 'any time'}`;
        case 'add':
          return `add "${op.title}"${op.scheduledTime ? ` at ${op.scheduledTime}` : ''}`;
      }
    });
    return `Today: ${parts.join(' · ')}`;
  },
  execute: (db, input, context) => {
    const date = todayISODate(context.now);
    const ops = parseAdjustOps(asRecord(input));

    // Make sure the day EXISTS before adjusting it. Home normally does this on
    // its first render, but the Coach tab can be the first thing opened — and
    // then an `add` created the daily_log and a planned row, which made the
    // seed guard (`countMissionEntries > 0`) skip generation permanently. The
    // user's whole protocol-driven day vanished, replaced by the one item the
    // Coach added. Idempotent, so this is a no-op the other 99% of the time.
    //
    // `arriveDay`, not the bare generator: if the user committed this day ahead
    // on the Plan screen and the Coach is the first surface to open it, the
    // arrival re-derive has to happen here too — otherwise the Coach would
    // adjust a day still wearing its `ahead` marks and missing its carry.
    arriveDay(db, date);

    const log = getOrCreateDailyLog(db, date);
    const applied: string[] = [];
    const rejected: { op: string; reason: string }[] = [];

    // One transaction: a partially-applied batch would leave the day in a
    // state the user never approved.
    db.transaction(() => {
      for (const op of ops) {
        if (op.action === 'add') {
          insertMissionItem(db, log.id, op.type ?? 'habit', {
            id: 'generated-on-insert',
            title: op.title!,
            status: 'pending',
            category: CATEGORY_FOR_TYPE[op.type ?? 'habit'],
            ...(op.scheduledTime ? { scheduledTime: op.scheduledTime } : {}),
            ...(op.why ? { why: op.why } : {}),
          });
          applied.push(`added "${op.title}"`);
          continue;
        }

        const current = missionItemById(db, date, op.id!);
        if (!current) {
          rejected.push({ op: `${op.action} ${op.id}`, reason: 'no such mission item today' });
          continue;
        }
        if (op.action === 'complete' || op.action === 'skip') {
          const target = op.action === 'complete' ? 'completed' : 'skipped';
          if (current.status === target) {
            // Idempotent, and deliberately NOT re-run: re-completing would
            // restamp completed_at to now, moving a 06:40 workout to 21:00 in
            // the record because the Coach batched it twice.
            applied.push(`"${current.title}" was already ${target}`);
          } else if (current.status === 'completed' || current.status === 'skipped') {
            // Flipping a settled row throws away when it happened (setMissionStatus
            // nulls completed_at for any non-completed status). Execution history
            // is not the Coach's to rewrite — the user can correct it in the UI.
            rejected.push({
              op: `${op.action} ${current.title}`,
              reason: `already ${current.status} today — its record stands; change it on the mission if that's wrong`,
            });
          } else {
            // `date` is the turn's own logical today (context.now), which is
            // what `value.done_on` must record — never the wall clock inside
            // the repository, which a long turn can outrun.
            setMissionStatus(db, op.id!, target, date);
            applied.push(`${op.action}d "${current.title}"`);
          }
        } else if (op.action === 'move') {
          if (moveMissionItem(db, log.id, op.id!, op.scheduledTime ?? null)) {
            applied.push(`moved "${current.title}"`);
          } else {
            rejected.push({
              op: `move ${current.title}`,
              reason: 'only a pending planned item can be moved',
            });
          }
        } else if (removeMissionItem(db, log.id, op.id!)) {
          applied.push(`removed "${current.title}"`);
        } else {
          rejected.push({
            op: `remove ${current.title}`,
            reason:
              'already completed or skipped — its history is preserved; skip it instead of removing',
          });
        }
      }
    });

    // Outside the batch transaction, because it opens its own: a completion in
    // the batch can change what lands on a day already committed ahead (an
    // `adjusting` clock, a quota's allowance), exactly as a tap on Home does.
    rederiveDaysAhead(db, date);

    return json({
      adjusted: true,
      applied,
      ...(rejected.length > 0 ? { rejected } : {}),
      mission: listMission(db, date).map((m) => ({
        id: m.id,
        title: m.title,
        status: m.status,
        scheduledTime: m.scheduledTime ?? null,
      })),
    });
  },
};

/** Display category for an added item, matching the mission's own mapping. */
const CATEGORY_FOR_TYPE: Record<LogEntryType, string> = {
  habit: 'Routine',
  meal: 'Nutrition',
  workout: 'Training',
  supplement: 'Supplements',
  medication: 'Medications',
  therapy: 'Therapies',
  metric: 'Metrics',
  note: 'Notes',
};

// --- set_status (the fact; what to do about it is the model's call) ---------

/**
 * Validate and resolve a `set_status` call into the row it will actually write.
 *
 * Shared by `confirmSummary` and `execute` deliberately, the rule `set_mode`
 * established here: when only execute validated, an out-of-range window
 * produced a perfectly reasonable-looking confirmation card that threw the
 * moment the user approved it. **A card is a promise — "press yes and this
 * happens"** — including the case where it cannot.
 */
function resolveStatus(
  args: Record<string, unknown>,
  today: string
): {
  label: string;
  startDate: string;
  endDate: string;
  excuses: boolean | undefined;
  reset: boolean;
} {
  const label = normalizeStatusLabel(reqString(args, 'label'));
  if (label.length === 0) throw new Error('"label" cannot be empty.');
  if (label.length > 40) {
    throw new Error(`"label" is ${label.length} characters — keep it under 40, e.g. "sick".`);
  }
  const from = optDate(args, 'from');
  if (from !== undefined && from < today) {
    throw new Error(
      `"from" (${from}) is in the past — a status can only be set for today or a future day.`
    );
  }
  const startDate = from ?? today;
  const until = optDate(args, 'until');
  if (until !== undefined && until < startDate) {
    throw new Error(
      `"until" (${until}) is before the start (${startDate}) — a status can't end before it begins.`
    );
  }
  // **Omitted `until` means one day**, the rule `set_mode` already held. An
  // OPEN-ENDED status stays a rail affordance — a user gesture with a visible
  // chip he can see and end — so the model can never mint the permanently-open
  // row that 0061's retirement row exists to clean up after.
  return {
    label,
    startDate,
    endDate: until ?? startDate,
    excuses: optBool(args, 'excuses'),
    reset: label === 'normal',
  };
}

const setStatusTool: CoachTool = {
  name: 'set_status',
  description:
    'Record a standing state the user reports ("sick", "traveling") so its days are excused in ' +
    'adherence and left out of readiness baselines. Never for a deload — that is a plan change ' +
    '(update_protocol). "normal" ends every open status.',
  inputSchema: {
    type: 'object',
    properties: {
      // 'normal ends all open ones' is NOT repeated here: the tool description
      // one line above already says it, and that class of restatement is exactly
      // what the ceiling comment in db/coach-eval.test.mjs says to delete first.
      label: { type: 'string', description: 'Short, lower-case.' },
      from: { type: 'string', description: '"YYYY-MM-DD"; omit for today. Never past.' },
      until: { type: 'string', description: '"YYYY-MM-DD" inclusive; omit for one day.' },
      // THE OWNER'S Q2(b), IN ONE CLAUSE. The second sentence is the whole
      // point and is not trimmable: an omitted flag must never silently
      // re-excuse a day this tool has just un-excused, so "omit" has to mean
      // "leave it" rather than "default true".
      excuses: {
        type: 'boolean',
        description: 'Do its skips stop counting? Omit to leave an existing one as it is.',
      },
      note: { type: 'string', description: 'e.g. "day 3, fever broke".' },
    },
    required: ['label'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const today = todayISODate(context?.now ?? new Date());
    const { label, startDate, endDate, excuses, reset } = resolveStatus(asRecord(input), today);

    if (reset) {
      // Name what it ENDS. "Back to normal" with nothing open is a no-op and
      // must say so rather than presenting an empty promise.
      const open = openStatuses(db, today);
      if (open.length === 0) return 'Nothing is set — no status to end';
      return `End the ${open.map((r) => r.label).join(' and ')} status${
        open.length === 1 ? '' : 'es'
      } today`;
    }

    const already = openStatusNamed(db, label, startDate);
    // A re-ask is a no-op UNLESS the flag is being changed, and the card has to
    // be the one the repository will honour: the guard there returns the open
    // row untouched except for an explicitly-stated `excuses`.
    if (already && (excuses === undefined || (already.excuses === 1) === excuses)) {
      return `${label} is already set`;
    }
    if (already) {
      return excuses
        ? `${label}: skips stop counting again`
        : `${label}: skips still count from now on`;
    }

    // Name the actual span — approving "traveling" must never silently mean
    // "starting right now" when the user meant Monday.
    const span =
      startDate > today
        ? ` from ${startDate}${endDate !== startDate ? ` through ${endDate}` : ''}`
        : endDate !== startDate
          ? ` through ${endDate}`
          : ' today';
    // …and when it does NOT excuse, say so. Otherwise the one thing the user
    // would want to argue with is the one thing the card does not mention.
    return `Status: ${label}${span}${excuses === false ? ' — skips still count' : ''}`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const today = todayISODate(context.now);
    const { label, startDate, endDate, excuses, reset } = resolveStatus(args, today);

    if (reset) {
      const ended = endAllStatuses(db, today);
      return json({ ended, note: ended === 0 ? 'Nothing was open.' : undefined });
    }

    const row = startStatus(db, {
      label,
      startDate,
      endDate,
      source: 'coach',
      note: optString(args, 'note') ?? null,
      ...(excuses === undefined ? {} : { excuses }),
    });
    // NOTHING IS RE-DERIVED. `set_mode` called `rederiveMissionForDay` here,
    // because a mode reshaped the plan by construction. A status does not: it
    // records the fact, and what today should become is this turn's own work —
    // adjust_today, or update_protocol for something longer. That is the whole
    // split, and it is kept by this function doing less than its predecessor.
    return json({
      set: true,
      label: row.label,
      from: row.start_date,
      until: row.end_date,
      excuses: row.excuses === 1,
      id: row.id,
      note:
        startDate > today
          ? `Scheduled — it applies from ${startDate}.`
          : 'Recorded. Today does not change on its own — adjust it if it should.',
    });
  },
};

// --- create_experiment / complete_experiment (n-of-1) ------------------------

/** Validate the metrics-to-watch: a non-empty array of non-empty strings. */
function parseMetricsArray(input: Record<string, unknown>): string[] {
  const raw = input['metrics'];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('"metrics" must be a non-empty array of metric names to watch.');
  }
  return raw.map((m, i) => {
    if (typeof m !== 'string' || m.trim().length === 0) {
      throw new Error(`metrics[${i}] must be a non-empty string.`);
    }
    return m.trim();
  });
}

const createExperimentTool: CoachTool = {
  name: 'create_experiment',
  description:
    'Design an n-of-1 experiment: title, hypothesis, the ONE intervention being changed, metrics ' +
    'to watch, duration in days, optional success criteria. Starts TODAY. Keep it to ONE change ' +
    'so the readout is attributable.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      hypothesis: { type: 'string' },
      intervention: { type: 'string', description: 'e.g. "400 mg magnesium at night".' },
      metrics: {
        type: 'array',
        items: { type: 'string' },
        // The readable-name list is not repeated here: the result WARNS, by
        // name, about any metric get_metric_series cannot return (see
        // `unreadableMetrics` below), which is the same information delivered
        // only in the case where it matters.
        description: 'Prefer names get_metric_series can read back.',
      },
      duration_days: { type: 'integer', minimum: 3 },
      success_criteria: { type: 'string', description: 'What would confirm the hypothesis.' },
    },
    required: ['name', 'hypothesis', 'intervention', 'metrics', 'duration_days'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input) => {
    const args = asRecord(input);
    const name = reqString(args, 'name');
    const days = reqNumber(args, 'duration_days');
    // Validate everything execute requires, so the card can't promise an
    // experiment execute then refuses: an integer duration ≥ 3, a non-empty
    // metrics array, and the two required prose fields.
    if (!Number.isInteger(days) || days < 3) {
      throw new Error('"duration_days" must be an integer of at least 3.');
    }
    parseMetricsArray(args);
    reqString(args, 'hypothesis');
    reqString(args, 'intervention');
    return `Start experiment "${name}" — ${Math.round(days)} days`;
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const metrics = parseMetricsArray(args);
    const durationDays = reqNumber(args, 'duration_days');
    if (!Number.isInteger(durationDays) || durationDays < 3) {
      throw new Error('"duration_days" must be an integer of at least 3.');
    }
    const id = createExperiment(db, {
      title: reqString(args, 'name'),
      hypothesis: reqString(args, 'hypothesis'),
      intervention: reqString(args, 'intervention'),
      metrics,
      startDate: todayISODate(context.now),
      durationDays,
      successCriteria: optString(args, 'success_criteria') ?? null,
    });
    // A RUNNING experiment's intervention is a mission row (mission-generate.ts),
    // so creating one changes what today and every committed day ahead should
    // hold. This seam re-derived nothing at all until 2026-09-19: the row
    // appeared only when the next unrelated write happened to re-derive, or the
    // next morning.
    rederiveMissionFromToday(db, todayISODate(context.now));
    // Warn at CREATE time about metrics no tool can read, rather than letting
    // readout day arrive with nothing to measure (the schema's own old example
    // — "sleep score" — was exactly this trap).
    const unreadable = metrics.filter((m) => !isReadableMetric(db, m));
    return json({
      created: true,
      id,
      durationDays,
      ...(unreadable.length > 0
        ? {
            unreadableMetrics: unreadable,
            note:
              'These are not series get_metric_series can return, so their readout will be ' +
              'qualitative. Tell the user, and consider watching a readable metric alongside.',
          }
        : {}),
    });
  },
};

// Readability is the catalog's call (`isReadableMetric`, the very rule the
// readout reads through), not a hand-kept list: the list this replaced
// (2026-10-21) still called every Garmin metric unreadable. It only WARNS —
// experiment metrics are free text on purpose, since some things are worth
// watching qualitatively.

// `abandon_experiment` and `complete_experiment` RETIRED 2026-09-19 into
// `edit_record { domain: 'experiments', fields: { status } }` — 439 tokens, the
// most expensive pair in the fold. `create_experiment` stays: designing one is
// a hypothesis, an intervention, watched metrics and a duration, which is not a
// patch. The abandon-not-conclude rail their descriptions carried now rides the
// `get_experiments` payload and a card-time refusal; the status patch's
// companions (`conclusion` for concluded, `reason` for abandoned) are required
// in code, since a schema cannot express "this field when that value" without
// becoming two tools again.

// --- Grocery + recipes (docs/recipes-grocery.md §6) ---------------------------

/** Pluralize the card copy without an Intl dependency. */
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

/** " · milk (2) · eggs" card fragment, capped so a big batch stays readable. */
function itemListForCard(names: string[], cap: number = 8): string {
  const shown = names.slice(0, cap).join(' · ');
  const more = names.length - Math.min(names.length, cap);
  return more > 0 ? `${shown} +${more} more` : shown;
}

type GroceryToolItem = { name: string; qty?: string };

/** Validate add_grocery_items' batch: 1..30 items, each a non-empty name. */
function parseGroceryItems(input: Record<string, unknown>): GroceryToolItem[] {
  const raw = input.items;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('"items" must be a non-empty array — batch every add into ONE call.');
  }
  if (raw.length > 30) throw new Error('"items" is capped at 30 per call.');
  return raw.map((entry) => {
    const e = asRecord(entry);
    return { name: reqString(e, 'name'), qty: optString(e, 'qty') };
  });
}

const addGroceryItemsTool: CoachTool = {
  name: 'add_grocery_items',
  description:
    'Add items to the standing grocery list. BATCH into ONE call and pass "qty" whenever you ' +
    'know it. For an existing recipe use add_recipe_to_grocery_list instead.',
  inputSchema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        description: 'Up to 30.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            // Owner report, 2026-08-12: the Coach specified a dinner down to
            // "300 g ribeye steak" and then added a quantity-less "ribeye
            // steak" to the list. It knew the number and dropped it, which
            // sends the user to the shop to re-decide something already
            // decided. The schema now names an amount rather than "free text".
            qty: { type: 'string', description: 'Amount, e.g. "2 L", "300 g", "1 bag".' },
          },
          required: ['name'],
          additionalProperties: false,
        },
      },
    },
    required: ['items'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input) => {
    const items = parseGroceryItems(asRecord(input));
    const names = items.map((i) => (i.qty ? `${i.name} (${i.qty})` : i.name));
    return `Add ${plural(items.length, 'item')} to the grocery list: ${itemListForCard(names)}`;
  },
  // The summary IS the consequence, already in the proposed tense. One of the
  // three survivors of the card's old hardcoded allowlist, now declared here
  // beside the line it is a judgment about.
  confirmMeta: () => ({ kind: 'create', selfEvident: true }),
  execute: (db, input) => {
    const items = parseGroceryItems(asRecord(input));
    const ids = addGroceryItems(
      db,
      items.map((i) => ({ name: i.name, qty_text: i.qty ?? null, source: 'coach' as const }))
    );
    return json({ added: ids.length });
  },
};

/** Resolve a grocery-item id → its row; the card never shows a blind id. */
function requireGroceryItem(db: Database, id: string) {
  const item = getGroceryItem(db, id);
  if (!item) throw new Error(`No grocery item "${id}" — call get_grocery_list for current ids.`);
  return item;
}

/** Validate a 1..30 array of id strings. */
function parseIdArray(input: Record<string, unknown>, key: string): string[] {
  const raw = input[key];
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error(`"${key}" must be a non-empty array of ids.`);
  }
  if (raw.length > 30) throw new Error(`"${key}" is capped at 30 per call.`);
  return raw.map((v) => {
    if (typeof v !== 'string' || v.trim() === '') throw new Error(`"${key}" entries must be ids.`);
    return v.trim();
  });
}

const completeGroceryItemsTool: CoachTool = {
  name: 'complete_grocery_items',
  description: 'Check items off the list, by id, batched. A soft state, never a delete.',
  inputSchema: {
    type: 'object',
    properties: { ids: { type: 'array', items: { type: 'string' } } },
    required: ['ids'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db) => {
    const ids = parseIdArray(asRecord(input), 'ids');
    const names = ids.map((id) => requireGroceryItem(db, id).name);
    return `Check off ${plural(ids.length, 'item')}: ${itemListForCard(names)}`;
  },
  // A soft state on a working list, undone with a tap on the Eat tab.
  confirmMeta: () => ({ kind: 'status', selfEvident: true }),
  execute: (db, input) => {
    const ids = parseIdArray(asRecord(input), 'ids');
    for (const id of ids) {
      requireGroceryItem(db, id);
      checkGroceryItem(db, id);
    }
    return json({ checked: ids.length });
  },
};

/** Resolve a recipe id → its row, with a message that points the model at the fix. */
function requireRecipe(db: Database, id: string) {
  const recipe = getRecipe(db, id);
  if (!recipe) throw new Error('No recipe with that id — call get_recipes to see the book.');
  return recipe;
}

const addRecipeToGroceryListTool: CoachTool = {
  name: 'add_recipe_to_grocery_list',
  description: "A recipe's ingredients onto the list, minus any excluded ingredient ids.",
  inputSchema: {
    type: 'object',
    properties: {
      recipe_id: { type: 'string' },
      exclude: {
        type: 'array',
        description: 'Ingredient ids (from get_recipe) the user already has.',
        items: { type: 'string' },
      },
    },
    required: ['recipe_id'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db) => {
    const args = asRecord(input);
    const recipe = requireRecipe(db, reqString(args, 'recipe_id'));
    const exclude = new Set(Array.isArray(args.exclude) ? (args.exclude as string[]) : []);
    const include = listIngredients(db, recipe.id).filter((l) => !exclude.has(l.id));
    if (include.length === 0) {
      throw new Error('Nothing to add — every ingredient is excluded (or the recipe has none).');
    }
    return `Add ${plural(include.length, 'ingredient')} from "${recipe.title}" to the grocery list`;
  },
  // The same working-list argument as add_grocery_items.
  confirmMeta: () => ({ kind: 'create', selfEvident: true }),
  execute: (db, input) => {
    const args = asRecord(input);
    const recipe = requireRecipe(db, reqString(args, 'recipe_id'));
    const exclude = new Set(Array.isArray(args.exclude) ? (args.exclude as string[]) : []);
    const includeIds = listIngredients(db, recipe.id)
      .filter((l) => !exclude.has(l.id))
      .map((l) => l.id);
    const ids = addRecipeToGroceryList(db, recipe.id, includeIds);
    return json({ added: ids.length, recipe: recipe.title });
  },
};

/**
 * log_recipe's portion argument: servings XOR grams; NEITHER → 1 serving.
 * Validation throws BEFORE the card renders (grams needs a recorded cooked
 * weight — portionFactor's corrective error names the fix).
 */
function parseRecipePortion(args: Record<string, unknown>): RecipePortion {
  const servings = optNumber(args, 'servings');
  const grams = optNumber(args, 'grams');
  if (servings !== undefined && grams !== undefined) {
    throw new Error('Log by "servings" OR "grams", not both.');
  }
  if (grams !== undefined) {
    if (grams <= 0) throw new Error('"grams" must be > 0.');
    return { grams };
  }
  if (servings !== undefined && servings <= 0) throw new Error('"servings" must be > 0.');
  return { servings: servings ?? 1 };
}

/**
 * His caffeine cut-off (item 72) on the log_recipe card — one clause, never a
 * second dialog: the card is already where he decides, and a native Alert
 * stacked on an Approve would ask the same question twice. Measured over the
 * counted lines (the ones logRecipe writes as priced items), at the card's own
 * time, or now when the model gives none. Empty when nothing breaks his rule,
 * and empty rather than a thrown card if the read fails — a reminder must never
 * cost him the log. (log_meal records typed totals only, with no caffeine
 * figure, so its card has nothing to say.)
 */
function recipeCaffeineNote(
  db: Database,
  recipeId: string,
  factor: number,
  args: Record<string, unknown>,
  now: Date | undefined
): string {
  try {
    const at = now ?? new Date();
    const counted = scaleRecipeLines(listIngredients(db, recipeId), factor).filter(
      (line) => line.state === 'counted'
    );
    const warning = caffeineCheck(
      db,
      counted,
      { date: logDate(args, at), time: optTime(args, 'time') ?? null },
      { now: at }
    );
    return warning ? ` · ${caffeineCardNote(warning)}` : '';
  } catch {
    return '';
  }
}

const logRecipeTool: CoachTool = {
  name: 'log_recipe',
  description:
    'Log a cooked recipe as a meal: servings XOR grams (default 1 serving). A result with ' +
    'uncountedIngredients > 0 is a KNOWN UNDERCOUNT.',
  inputSchema: {
    type: 'object',
    properties: {
      recipe_id: { type: 'string' },
      servings: { type: 'number' },
      grams: { type: 'number', description: 'Cooked grams eaten; needs total_weight_g.' },
      date: { type: 'string', description: 'YYYY-MM-DD; omit for today.' },
      time: { type: 'string', description: 'HH:MM.' },
    },
    required: ['recipe_id'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const args = asRecord(input);
    const recipe = requireRecipe(db, reqString(args, 'recipe_id'));
    const portion = parseRecipePortion(args);
    const factor = portionFactor(recipe, portion);
    // execute parses the time (optTime throws on a malformed "HH:MM"); validate
    // it here too so a bad time never rides in on an approvable card.
    optTime(args, 'time');
    // Fully validate BEFORE the card: a recipe with nothing loggable (no lines,
    // or all-negligible) must refuse here, never after the user approves.
    const loggable = listIngredients(db, recipe.id).filter((l) => l.negligible === 0);
    if (loggable.length === 0) {
      throw new Error('That recipe has no ingredient lines to log.');
    }
    const nutrition = recipeNutrition(db, recipe.id);
    const portionLabel =
      'grams' in portion ? `${portion.grams} g` : plural(portion.servings, 'serving');
    const kcalNote =
      nutrition.complete && nutrition.perServing.kcal !== null
        ? ` (~${Math.round(nutrition.perServing.kcal * recipe.servings * factor)} kcal)`
        : ` (nutrition incomplete — ${plural(nutrition.unresolvedCount, 'ingredient')} uncounted)`;
    return (
      `Log ${portionLabel} of "${recipe.title}"${kcalNote}${pastDateSuffix(args, context?.now)}` +
      recipeCaffeineNote(db, recipe.id, factor, args, context?.now)
    );
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const recipeId = reqString(args, 'recipe_id');
    requireRecipe(db, recipeId);
    const result = logRecipe(db, recipeId, parseRecipePortion(args), {
      date: logDate(args, context.now),
      time: optTime(args, 'time') ?? null,
    });
    if (!result) throw new Error('That recipe has no ingredient lines to log.');
    return json({
      logged: true,
      mealId: result.mealId,
      uncountedIngredients: result.uncountedCount,
    });
  },
};

type RecipeToolIngredient = { raw: string; qty?: number; unit?: string; name?: string };

/** Validate save_recipe's ingredient lines: 1..40, each with a raw line. */
function parseRecipeIngredients(input: Record<string, unknown>): RecipeToolIngredient[] {
  const raw = input.ingredients;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('"ingredients" must be a non-empty array.');
  }
  if (raw.length > 40) throw new Error('"ingredients" is capped at 40 lines.');
  return raw.map((entry) => {
    const e = asRecord(entry);
    const qty = optNumber(e, 'qty');
    if (qty !== undefined && qty <= 0) throw new Error('ingredient "qty" must be > 0.');
    return {
      raw: reqString(e, 'raw'),
      qty,
      unit: optString(e, 'unit'),
      name: optString(e, 'name'),
    };
  });
}

/** Validate an optional array of step strings. */
function parseStepsArray(input: Record<string, unknown>): string[] {
  const raw = input.steps;
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new Error('"steps" must be an array of strings.');
  return raw.map((s) => {
    if (typeof s !== 'string' || s.trim() === '') {
      throw new Error('"steps" entries must be non-empty strings.');
    }
    return s.trim();
  });
}

const saveRecipeTool: CoachTool = {
  name: 'save_recipe',
  description:
    'Save a new recipe. Lines are priced automatically (catalog now, estimate on open) — ' +
    'never tell the user to link anything.',
  inputSchema: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      servings: { type: 'number', description: 'Default 1.' },
      ingredients: {
        type: 'array',
        description: 'Up to 40 lines as written, e.g. "200 g chicken thighs".',
        items: {
          type: 'object',
          properties: {
            raw: { type: 'string' },
            qty: { type: 'number' },
            unit: { type: 'string' },
            name: { type: 'string' },
          },
          required: ['raw'],
          additionalProperties: false,
        },
      },
      steps: { type: 'array', items: { type: 'string' } },
      notes: { type: 'string' },
    },
    required: ['title', 'ingredients'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input) => {
    const args = asRecord(input);
    const title = reqString(args, 'title');
    const servings = optNumber(args, 'servings') ?? 1;
    if (servings <= 0) throw new Error('"servings" must be > 0.');
    const ingredients = parseRecipeIngredients(args);
    parseStepsArray(args);
    return `Save recipe "${title}" — ${plural(ingredients.length, 'ingredient')}, ${plural(servings, 'serving')}`;
  },
  execute: (db, input) => {
    const args = asRecord(input);
    const servings = optNumber(args, 'servings') ?? 1;
    if (servings <= 0) throw new Error('"servings" must be > 0.');
    const id = createRecipe(db, {
      title: reqString(args, 'title'),
      source: 'ai',
      servings,
      steps: parseStepsArray(args),
      notes: optString(args, 'notes') ?? null,
      ingredients: parseRecipeIngredients(args).map((i) => ({
        raw_text: i.raw,
        qty: i.qty ?? undefined,
        unit: i.unit ?? undefined,
        name: i.name ?? undefined,
      })),
    });
    // The deterministic pricing pass, immediately (0034). Offline, free, and
    // the reason this tool no longer has to warn about "not computed": every
    // line stating a weight that matches a catalog food exactly is priced
    // before the confirmation message is even written. The rest are priced by
    // the model pass when the recipe is opened.
    const priced = catalogResolveRecipe(db, id);
    return json({
      saved: true,
      id,
      pricedFromCatalog: priced.resolved,
      awaitingEstimate: priced.remaining,
    });
  },
};

// --- set_nutrition_targets (0015: the versioned daily target set) ------------
//
// THE OWNER-REPORTED HOLE. The Coach told the owner *"nothing in your profile or
// protocols defines a kcal/protein/carb target"* about a feature they use, and
// then offered — in the same breath — "tell me a target and I'll track
// adherence", which it had no way to honour. The read half is fixed in
// read-tools.ts (get_today_snapshot.nutritionTargets); this is the offer.
//
// Targets are APPEND-ONLY versions, exactly like protocol_versions: saving
// inserts a row effective today and never mutates the past, so "was I under in
// March?" is still judged against March's numbers. That is also why this is a
// COMPLETE SET, not a patch — the same rule update_protocol enforces, for the
// same reason: a version means the whole thing, and a metric omitted from the
// new version has no target from today on. Approving that has to be legible, so
// the card names every drop by name.
//
// created_by is 'ai' by construction, which is what the targets screen renders
// as "set by Coach". A user reading Eat › Daily targets must be able to see
// whose numbers those are.

/** The five target columns, in the order the editor screen lays them out. */
const TARGET_FIELDS = ['kcal', 'protein_g', 'carbs_g', 'fat_g', 'fiber_g'] as const;
type TargetField = (typeof TARGET_FIELDS)[number];

const TARGET_LABELS: Record<TargetField, string> = {
  kcal: 'kcal',
  protein_g: 'g protein',
  carbs_g: 'g carbs',
  fat_g: 'g fat',
  fiber_g: 'g fiber',
};

/** "2400 kcal", "180 g protein" — integers stay integers, no Intl. */
function targetPart(field: TargetField, value: number): string {
  const n = Math.round(value * 10) / 10;
  return field === 'kcal' ? `${n} kcal` : `${n} ${TARGET_LABELS[field]}`;
}

function renderTargetSet(values: Partial<Record<TargetField, number | null>>): string {
  const parts = TARGET_FIELDS.filter((f) => values[f] != null && values[f]! > 0).map((f) =>
    targetPart(f, values[f]!)
  );
  return parts.length > 0 ? parts.join(' · ') : 'nothing';
}

/**
 * Validated target set, shared by summary and execute.
 *
 * Every value must be POSITIVE, not merely non-negative, even though the schema
 * CHECK allows 0 on the macros. That is the targets screen's own rule and it is
 * load-bearing: `dayFigure` (src/lib/nutrition/remaining.ts) treats a
 * non-positive target as NO target — it is what a progress rule divides by — so
 * a stored 0 would be user intent that every reader silently discards. Omitting
 * the field is the same intent, stated the way the app already reads.
 */
function parseTargets(input: Record<string, unknown>): Partial<Record<TargetField, number>> {
  const args = asRecord(input);
  const out: Partial<Record<TargetField, number>> = {};
  for (const field of TARGET_FIELDS) {
    const value = optNumber(args, field);
    if (value === undefined) continue;
    if (value <= 0) {
      throw new Error(
        `"${field}" must be greater than 0 — omit it to drop that target, never send 0.`
      );
    }
    out[field] = value;
  }
  if (Object.keys(out).length === 0) {
    throw new Error(
      'Set at least one of kcal, protein_g, carbs_g, fat_g, fiber_g. This is the COMPLETE new ' +
        'target set, so an empty call would mean "no targets at all".'
    );
  }
  return out;
}

const setNutritionTargetsTool: CoachTool = {
  name: 'set_nutrition_targets',
  description:
    "The user's daily nutrition targets — kcal, protein_g, carbs_g, fat_g, fiber_g — as the " +
    'COMPLETE new set (see VERSIONED SETS). Use when the user states a goal ("I want 180 g of ' +
    'protein a day") or agrees to one you proposed. Omit a value to have no target for it.',
  inputSchema: {
    type: 'object',
    properties: {
      kcal: { type: 'number', exclusiveMinimum: 0 },
      protein_g: { type: 'number', exclusiveMinimum: 0 },
      carbs_g: { type: 'number', exclusiveMinimum: 0 },
      fat_g: { type: 'number', exclusiveMinimum: 0 },
      fiber_g: { type: 'number', exclusiveMinimum: 0 },
      notes: { type: 'string', description: 'One line: why these numbers.' },
    },
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const args = asRecord(input);
    const next = parseTargets(args);
    const current = activeNutritionTargets(db, todayISODate(context.now));
    const parts = [`Set daily targets: ${renderTargetSet(next)}`];
    if (current) {
      const before = renderTargetSet(current);
      const after = renderTargetSet(next);
      if (before !== after) parts.push(`was ${before}`);
      // A DROP is the one consequence approving this can hide: the user says
      // "make it 180 g protein", the model sends protein alone, and the kcal
      // target they have been eating to for months is gone. Name it.
      const dropped = TARGET_FIELDS.filter(
        (f) => current[f] != null && current[f]! > 0 && next[f] === undefined
      );
      if (dropped.length > 0) {
        parts.push(
          `drops the ${dropped.map((f) => (f === 'kcal' ? 'kcal' : TARGET_LABELS[f].slice(2))).join(' and ')} target${dropped.length === 1 ? '' : 's'}`
        );
      }
    }
    return parts.join(' — ');
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const next = parseTargets(args);
    const today = todayISODate(context.now);
    const id = setNutritionTargets(db, {
      effective_date: today,
      kcal: next.kcal ?? null,
      protein_g: next.protein_g ?? null,
      carbs_g: next.carbs_g ?? null,
      fat_g: next.fat_g ?? null,
      fiber_g: next.fiber_g ?? null,
      created_by: 'ai',
      notes: optString(args, 'notes') ?? null,
    });
    return json({ set: true, id, effectiveFrom: today, targets: next });
  },
};

// --- log_screening_done (0007) ----------------------------------------------
//
// The write half of get_screenings, and deliberately the ONLY one. Recording
// that a screening HAPPENED is a fact the user reports in conversation ("had my
// DEXA last Thursday"), and leaving it unwritable is what makes the ledger drift
// out of date. Choosing a screening's cadence is a different act — "colonoscopy
// every five years or ten" is a clinical decision, and CLAUDE.md §6 puts those
// with a physician, not with this tool. So the Coach can close a cycle it is
// told about; it cannot invent one. Adding or re-scheduling a screening stays on
// app/screening-form.tsx.

/** Resolve a screening id → its row, with a message pointing at the fix. */
function requireScreening(db: Database, id: string) {
  const row = getScreening(db, id);
  if (!row) throw new Error(`No screening with id ${id}. Call get_screenings first.`);
  return row;
}

const logScreeningDoneTool: CoachTool = {
  name: 'log_screening_done',
  description:
    'Record that a tracked screening was completed, which rolls its cadence forward (next due ' +
    '= that date + its interval). Get the id from get_screenings. Pass "date" when it happened ' +
    'on an earlier day — the cadence is computed from the date you give, so a wrong one skews ' +
    'every future due date. Use when the user says they had a scan, exam or panel done.',
  inputSchema: {
    type: 'object',
    properties: {
      // "From get_screenings." was this tool's own description verbatim, two
      // lines above ("Get the id from get_screenings"). Cut by C14 — the fourth
      // and smallest payment, and the purest example of the class.
      id: { type: 'string' },
      ...DATE_PROPERTY,
    },
    required: ['id'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db, context) => {
    const args = asRecord(input);
    const screening = requireScreening(db, reqString(args, 'id'));
    const on = logDate(args, context.now);
    // Show the CONSEQUENCE, not just the act: rolling a decennial screening a
    // month early moves the next one by a month, and the user has to see the
    // date they are agreeing to. Derived through the repository's own
    // addMonthsClamped so the card cannot disagree with the row.
    const nextDue = screening.interval_months
      ? addMonthsClamped(on, screening.interval_months)
      : null;
    return (
      `Mark "${screening.name}" done ${on}` +
      (nextDue ? ` — next due ${nextDue}` : ' — one-off, nothing scheduled after it')
    );
  },
  execute: (db, input, context) => {
    const args = asRecord(input);
    const screening = requireScreening(db, reqString(args, 'id'));
    const on = logDate(args, context.now);
    markScreeningDone(db, screening.id, on);
    const updated = requireScreening(db, screening.id);
    return json({
      logged: true,
      id: screening.id,
      name: screening.name,
      lastCompleted: updated.last_completed,
      nextDue: updated.next_due,
    });
  },
};

// --- save_knowledge_entry (the knowledge base, 0035) -------------------------

/** The entry behind an id, or an error naming the tool that hands ids out. */
function requireEntry(db: Database, id: string): KnowledgeEntryRow {
  const entry = getKnowledgeEntry(db, id);
  if (!entry) throw new Error(`No knowledge entry with id ${id}. Find it with search_history.`);
  return entry;
}

/**
 * The Coach's one write path into the knowledge base
 * (docs/knowledge-subapp.md §6).
 *
 * ## Why the card can be this compact
 *
 * `Save knowledge entry "<title>" · <topic> · <N> words` names WHAT and HOW
 * MUCH, and nothing else — which would be a poor confirmation for a multi-
 * paragraph document if the card were the only thing on screen. It isn't: the
 * doctrine (system-prompt.ts TOOL_DOCTRINE) requires the model to present the
 * drafted entry VERBATIM in its message before calling, so the body the user
 * approves sits directly above the card. The card names the commitment; the
 * message is the content. Putting the whole body in `confirmSummary` instead
 * would be a wall of text in a one-line slot, and the user would stop reading
 * it — which is the failure mode a confirmation gate exists to prevent.
 *
 * ## It edits too, since C14
 *
 * The owner's requirement is read AND write on both stores, and the entry half
 * was write-once: the Coach could create a page and then never touch it again,
 * so a stance it had drafted with the user in March could only be corrected by
 * writing a second entry that contradicted the first. `id` fixes that, and it is
 * an OPTIONAL PROPERTY rather than a second tool on purpose — `title`, `topic`,
 * `body` and `section` are required either way, so a revision resends the whole
 * entry and the user approves the whole new text (the doctrine already makes the
 * model print it first). A patch-shaped tool would have made all four optional,
 * which would also have let a CREATE arrive with no body.
 *
 * Retiring is `retire_knowledge_entry` below, separate for the reason `forget`
 * is separate from `remember`: taking something out of the base is not a smaller
 * version of putting something in it, and it deserves its own card.
 *
 * Reading is `search_history`, which returns knowledge excerpts with citations —
 * and, since C14, the entry `id` that these two tools need.
 */
const saveKnowledgeEntryTool: CoachTool = {
  name: 'save_knowledge_entry',
  // TRIMMED BEFORE IT SHIPPED (db/coach-eval.test.mjs §6: "the next addition
  // trims"). The first draft restated three rails the system prompt's cached
  // Memory-and-knowledge bullet now carries — invitation-only, present the body
  // before calling, and the memory/knowledge line — which is the exact
  // eight-descriptions-say-it-eight-times duplication that comment was written
  // about. What stays is only what the doctrine does NOT say: what the tool
  // writes, and the topic vocabulary, which is data the prompt has no business
  // carrying.
  description:
    'Save ONE entry to the user’s knowledge base. `personal` = a durable fact about THEM, too ' +
    'long for a one-line memory; `scientific` = how something works, or a stance they commit ' +
    'to. Only on their request or invitation, and present the entry in your message first. ' +
    'With `id`, rewrites that entry whole instead of adding one.',
  inputSchema: {
    type: 'object',
    properties: {
      // C14. No per-property description: the tool description's last clause
      // says what passing it does, and where ids come from is the same answer
      // for every id-taking tool in the registry (search_history, and the id
      // this tool returns). A second copy here is the description-recites-its-
      // own-schema duplication db/coach-eval.test.mjs §6 punishes.
      id: { type: 'string' },
      title: { type: 'string', description: 'One line: what the entry commits to.' },
      // REQUIRED, with no per-property description of its own (0044). Required
      // rather than defaulted because the default would be wrong in exactly the
      // case that matters: a model omitting the field is usually one that has
      // just been told something about the USER, and silently filing that under
      // `scientific` puts a fact about his knee in with the articles. The two
      // enum values are defined once, in the description above — repeating them
      // here is the eight-descriptions-say-it-eight-times duplication that
      // db/coach-eval.test.mjs §6 exists to punish.
      section: { type: 'string', enum: ['personal', 'scientific'] },
      topic: {
        type: 'string',
        description:
          'cardiovascular, recovery, training, sleep, metabolic, method, supplements, ' +
          'lifestyle, or a new lowercase word.',
      },
      body: {
        type: 'string',
        description:
          'The entry in paragraphs, citable. Blank lines separate paragraphs and are kept.',
      },
    },
    required: ['title', 'section', 'topic', 'body'],
    additionalProperties: false,
  },
  readOnly: false,
  confirmSummary: (input, db) => {
    const args = asRecord(input);
    const title = reqString(args, 'title');
    const topic = reqString(args, 'topic');
    const body = reqString(args, 'body');
    const words = body.trim().split(/\s+/).length;
    // The section is on the CARD because it is a consequence the user is
    // approving: it decides which half of the base the entry can be found in
    // afterwards, and "personal" is the one he would want to catch being wrong.
    const section = reqEnum(args, 'section', KNOWLEDGE_SECTIONS);
    const id = optString(args, 'id');
    if (id === undefined) return `Save ${section} entry "${title}" · ${topic} · ${words} words`;
    // A rewrite is a DIFFERENT act and the card has to say so — approving
    // "Save …" for something that silently replaces a page the user already has
    // is the failure a confirmation gate exists to prevent. The old title is
    // named when it changed, because that is the entry about to disappear.
    const existing = requireEntry(db, id);
    const renamed = existing.title === title ? '' : ` (was “${existing.title}”)`;
    return `Rewrite ${section} entry "${title}"${renamed} · ${topic} · ${words} words`;
  },
  execute: (db, input) => {
    const args = asRecord(input);
    const patch = {
      title: reqString(args, 'title'),
      topic: reqString(args, 'topic'),
      body: reqString(args, 'body'),
      section: reqEnum(args, 'section', KNOWLEDGE_SECTIONS),
    };
    const id = optString(args, 'id');
    if (id !== undefined) {
      requireEntry(db, id);
      // The repository re-chunks on any change, so a rewritten entry can never
      // leave a stale passage behind for a later turn to retrieve and cite.
      updateKnowledgeEntry(db, id, patch);
      return json({ saved: true, id, replaced: true });
    }
    // The SAME repository path the editor and the import review screen use —
    // chunking included — so a Coach-saved entry is indistinguishable from a
    // hand-written one downstream, and is retrievable the moment it lands.
    return json({ saved: true, id: saveKnowledgeEntry(db, { ...patch, source: 'coach' }) });
  },
};

// `retire_knowledge_entry` RETIRED 2026-09-19 into `edit_record { domain:
// 'knowledge', fields: { status: 'archived' } }` (119 tok).
//
// This REVERSES C14's separate-tool call, and the reversal is narrower than it
// looks. C14's argument had two halves. The CARD half — "taking something out
// of the base is not a smaller version of putting something in it, and it
// deserves its own card" — the fold keeps exactly: the line still reads
// `Retire entry "…"`, `selfEvident` is false, and the lanes are drawn. The
// SCHEMA half was that a `retire: true` FLAG on `save_knowledge_entry` would
// force `title` and `body` to become optional, so a create could arrive with no
// body. `edit_record` is not that flag: it has no create path into this domain
// at all (`createVia: 'save_knowledge_entry'`), so nothing here can mint a
// bodiless entry. Only the tool NAME beneath the card changed.

export const WRITE_TOOLS: CoachTool[] = [
  logMetricTool,
  logMealTool,
  logWorkoutTool,
  logSymptomTool,
  logCaptureTool,
  logNoteTool,
  setNutritionTargetsTool,
  logScreeningDoneTool,
  rememberTool,
  adjustTodayTool,
  updateProtocolTool,
  setStatusTool,
  createExperimentTool,
  setReminderTool,
  addGroceryItemsTool,
  completeGroceryItemsTool,
  addRecipeToGroceryListTool,
  logRecipeTool,
  saveRecipeTool,
  saveKnowledgeEntryTool,
];
