/**
 * The command-field parser — the *offline* fast path for the "Log anything…"
 * field. It handles the common one-line structured logs deterministically
 * ("weight 178", "hrv 48", "16 oz water", "180 lb") and treats everything else
 * as a free note for the Coach.
 *
 * The core rule is ADJACENCY: a number only becomes a metric if it sits right
 * next to that metric's keyword or unit. Scanning "a keyword somewhere + the
 * first number somewhere" silently mis-logged notes ("took 2 pills, weight 181"
 * → 2 lb; "ran 5k then hrv 48" → HRV 5), which broke the module's own premise —
 * a note is always a valid interpretation, so the parser must never turn one
 * into a wrong measurement. Anything not matched adjacently is saved verbatim.
 *
 * This is intentionally narrow. Rich natural language ("ate eggs + oats, 45g
 * protein" → a meal with macros) needs the on-device model and lands with the
 * Coach (Phase 3, docs/architecture-migration.md).
 */
import { METRICS, resolveDisplay, type MetricDescriptor, type MetricKey } from './metrics';
import type { UnitPreferences } from '@/lib/user/types';

export type ParseResult =
  | {
      kind: 'metric';
      metric: MetricKey;
      /** Value in the metric's stored (canonical) unit. */
      canonical: number;
      /** Value as the user effectively typed it, in `displayUnit`. */
      display: number;
      displayUnit: string;
    }
  | { kind: 'note'; text: string };

/** A number: digits with an optional single decimal. No sign — a leading "-"
 * isn't consumed, so "weight -5" falls through to a note rather than logging 5. */
const NUM = '(\\d+(?:\\.\\d+)?)';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Alternation of tokens, longest first so "lbs" is tried before "lb". */
function alt(tokens: string[]): string {
  return tokens
    .slice()
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
}

/** A bound number, its unit if one was typed, and the stretch of the line that bound it. */
type Hit = { value: number; unit?: string; start: number; end: number };

function hitOf(m: RegExpExecArray, unit: string | undefined): Hit {
  return {
    value: Number(m[1]),
    unit: unit?.toLowerCase(),
    start: m.index,
    end: m.index + m[0].length,
  };
}

/**
 * Find a number *bound to* this metric: adjacent to one of its keywords, or (for
 * the few unambiguous `inferUnits`) adjacent to that unit. Returns the number,
 * the matched unit, if any, and where the binding sits on the line. Undefined if
 * the metric isn't referenced.
 */
function matchMetric(text: string, metric: MetricDescriptor): Hit | undefined {
  const unitKeys = metric.units ? Object.keys(metric.units) : [];
  // Optional unit immediately after the number ("178 lb", "16oz").
  const unitGroup = unitKeys.length ? `(?:\\s*(${alt(unitKeys)})\\b)?` : '';

  if (metric.keywords.length) {
    const kw = alt(metric.keywords);
    // keyword then number (+ optional unit): "weight 178", "hrv: 48 ms".
    // Separator excludes "-" so a stray minus doesn't get eaten as spacing.
    const kwFirst = new RegExp(`\\b(?:${kw})\\b[\\s:=]*${NUM}${unitGroup}`, 'i');
    const a = kwFirst.exec(text);
    if (a) return hitOf(a, a[2]);
    // number (+ optional unit) then keyword: "16 oz water", "48 resting".
    const numFirst = new RegExp(`${NUM}${unitGroup}\\s*\\b(?:${kw})\\b`, 'i');
    const b = numFirst.exec(text);
    if (b) return hitOf(b, b[2]);
  }

  if (metric.inferUnits?.length) {
    // number then an unambiguous unit, no keyword needed: "180 lb", "48 bpm".
    const infer = new RegExp(`${NUM}\\s*(${alt(metric.inferUnits)})\\b`, 'i');
    const m = infer.exec(text);
    if (m) return hitOf(m, m[2]);
  }

  return undefined;
}

// --- Is the measurement the whole line? ---------------------------------------
//
// Adjacency decides WHICH number a metric takes; it does not decide whether
// the line was a measurement at all. "oatmeal with 8 oz water" binds "8 oz
// water", "chicken thighs resting 10 min then 200g rice" binds "resting 10",
// and "bw 1 banana" binds "bw 1": each a measurement nobody took, filed in
// place of the words, which were lost (review, 2026-10-21). So a line files as
// a metric only when, with the binding taken out, nothing is left but the
// words a measurement line carries anyway: "log", "my", "this morning", a
// clock time. Anything else on it means the line was about something else.
//
// It stays a WORD WHITELIST, never "any short word": the list names when and
// how a reading was taken ("fasted", "am", "after workout", "last night") and
// how a glass of water is said ("another", "again", "bottle"), so a line whose
// extra words are a food ("bw 1 banana", "oatmeal with 8 oz water") still
// fails. The first cut carried only the "this morning" words, and everyday
// lines ("weight 178 fasted", "am weight 178", "16 oz water again") became
// notes on the Log tab and food in the quick box (review, 2026-10-21).

/**
 * Words a measurement line may carry beside its keyword, number and unit.
 * A phrase precedes the single words it contains, so the alternation takes
 * "this am" whole instead of leaving a stray "this".
 */
const FILLER = [
  'this afternoon',
  'this evening',
  'this morning',
  'this am',
  'this pm',
  'last night',
  'after workout',
  'before workout',
  'post workout',
  'pre workout',
  'post-workout',
  'pre-workout',
  'logged',
  'log',
  'my',
  'of',
  'at',
  'today',
  'tonight',
  'overnight',
  'morning',
  'evening',
  'am',
  'pm',
  'fasted',
  'fasting',
  'now',
  'just',
  'drank',
  'another',
  'again',
  'bottle',
  'glass',
];
const FILLER_RE = new RegExp(`\\b(?:${FILLER.map(escapeRegExp).join('|')})\\b`, 'gi');
/** "7am", "7:30 pm", "07:30": when it was taken, which the line may say. */
const CLOCK_RE = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b/gi;
/**
 * Separators, the percent sign of "bf 15%", the inch mark of `waist 32"`, the
 * "@" of "@ 7am", the "+" of "+16 oz water" and the brackets of "(fasted)".
 */
const PUNCT_RE = /[\s,.;:!=%()[\]\-–—@"'#+]+/g;

/**
 * True when `input` is a measurement of `metricKey` and nothing else: the
 * number {@link parseCommand} binds to that metric, its keyword and unit, and
 * at most the filler above. "weight 178", "16 oz water", "hrv 48 this
 * morning", "log rhr 52 at 7am" are whole; "oatmeal with 8 oz water" and
 * "took 2 pills, weight 181" are not.
 *
 * Both the Log tab's command field and the quick-log box gate on this before
 * filing a metric. The parser itself is unchanged, so a whole line files
 * exactly the value it filed before.
 */
export function isWholeMetricLine(input: string, metricKey: MetricKey): boolean {
  const text = input.trim();
  const metric = METRICS.find((m) => m.key === metricKey);
  if (!metric) return false;
  const hit = matchMetric(text, metric);
  if (!hit) return false;
  const rest = `${text.slice(0, hit.start)} ${text.slice(hit.end)}`
    .replace(CLOCK_RE, ' ')
    .replace(FILLER_RE, ' ')
    .replace(PUNCT_RE, '');
  return rest === '';
}

/**
 * Parse a raw command-field string into a structured metric or a note. The first
 * metric (in registry order) that a number is adjacently bound to wins;
 * otherwise the whole string is a note.
 *
 * `units` (the user's display preference) governs how a BARE number with no
 * explicit unit token is interpreted: "weight 80" means 80 in whatever unit the
 * user sees today (kg if they've switched, lb by default) — matching the keypad,
 * so the two Log-tab write paths never disagree. An EXPLICIT unit ("80 kg",
 * "180 lb") always wins and is unaffected by the preference. Omitting `units`
 * (the headless parse tests do) falls back to the metric's fixed display unit,
 * which equals the imperial-default resolution, so existing behaviour is intact.
 */
export function parseCommand(input: string, units?: UnitPreferences): ParseResult {
  const text = input.trim();

  for (const metric of METRICS) {
    const hit = matchMetric(text, metric);
    if (!hit) continue;

    if (hit.unit) {
      // Explicit unit token — convert via the metric's own units map, never the
      // preference. "80 kg" is 80 kg no matter what the display toggle says.
      const convert = metric.units?.[hit.unit];
      const canonical = convert ? convert(hit.value) : metric.toCanonical(hit.value);
      return {
        kind: 'metric',
        metric: metric.key,
        canonical,
        display: hit.value,
        displayUnit: hit.unit,
      };
    }

    // Bare number — interpret it in the user's preferred display unit for this
    // metric (falling back to the metric's fixed unit when no preference is given).
    const spec = units ? resolveDisplay(metric, units) : undefined;
    const canonical = spec ? spec.toCanonical(hit.value) : metric.toCanonical(hit.value);
    return {
      kind: 'metric',
      metric: metric.key,
      canonical,
      display: hit.value,
      displayUnit: spec ? spec.unit : metric.displayUnit,
    };
  }

  return { kind: 'note', text };
}
