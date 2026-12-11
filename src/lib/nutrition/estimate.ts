/**
 * The AI meal-estimation seam: photo → itemized macros, description → itemized
 * macros. This is the nutrition sub-app's ONE model touchpoint — and it now
 * REUSES the Coach's on-device model client (`src/lib/ai/model-client.ts`'s
 * `runCoachTurn`), never a second HTTP/model stack:
 *   1. {@link buildMealEstimationRequest} builds the `AgenticRequest` the client
 *      consumes (system + one user message, with a base64 image block for photos).
 *   2. {@link estimateMeal} runs that request through `runCoachTurn` (no tools),
 *      using the same key (iOS Keychain, `api-key-store`) and streaming fetch
 *      (`expo/fetch`) as Coach chat, then {@link parseMealEstimate} validates
 *      the model's JSON reply.
 *   3. {@link groundMealEstimate} matches each item against the local catalog
 *      and re-prices it from known per-100 g values (Lose-It's own-history lever
 *      / MacroFactor's retrieve-then-generate). Raw LLM photo MAPE is ~36%,
 *      portion-dominated (research §1) — so results ALWAYS land in an editable
 *      review screen, saved source='ai_suggested' with per-item confidence,
 *      NEVER auto-committed.
 * Describe-in-words is the same pipeline minus the image block.
 *
 * `expo/fetch` is loaded through a guarded require (like api-key-store's) so
 * this module — whose pure builder/parser the headless tests import — never
 * fails to load in node, where the native/Expo fetch is absent.
 */
import type { Database } from '@/lib/db/database';
import { normalizeFoodName, searchFoods } from '@/lib/db/repositories/foods';
import type { JsonText } from '@/lib/db/types';
import { apiKeyStore } from '@/lib/ai/api-key-store';
import { type FetchLike, runCoachTurn, type WireMessage } from '@/lib/ai/model-client';
import { deviceRegion, regionLine } from '@/lib/ai/region';
import { activeUsagePolicy } from '@/lib/ai/usage-policy';
import {
  webSearchesOf,
  webSearchTool,
  type WebSearchOptions,
  type WebSearchSummary,
} from '@/lib/ai/web-search';

import type { MealItemNode } from './composite';
import { countLabel } from './format';
import { coerceMicros, MICROS, mergeMicros, parseMicros, serializeMicros } from './micros';
import { itemForPortion } from './servings';
import type { AmountUnit, EstimateConfidence, FoodRow, MealItemWithServing } from './types';

export type EstimateInput = (
  | { kind: 'text'; description: string }
  | { kind: 'photo'; base64Jpeg: string; mediaType: 'image/jpeg'; description?: string }
) & {
  /** His most-logged foods, as a block for the USER turn (2026-10-21, item 73;
   *  src/lib/db/repositories/food-history.ts) — never the system prompt, which
   *  is at its ceiling. Absent or null on a cold start: nothing is added. */
  usual?: string | null;
  /** His last corrections of past estimates, as a block for the USER turn
   *  (2026-10-21, item 86; src/lib/db/repositories/food-log-ratings.ts) —
   *  never the system prompt. Absent or null when nothing was corrected. */
  corrections?: string | null;
};

/** One part of a composite dish (0058, backlog C4) — a plain priced row that
 *  happens to live under a header. One level only: a part has no parts. */
export type MealEstimateComponent = {
  name: string;
  amount: number | null;
  unit: AmountUnit;
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  fiber_g: number | null;
  /** Inherited from the dish the model priced — it stated one confidence for
   *  the pizza, and that is as true of the cheese as of the crust. */
  confidence: EstimateConfidence;
  foodId: string | null;
  micros: JsonText | null;
};

export type MealEstimateItem = {
  name: string;
  /** Estimated portion in {@link MealEstimateItem.unit}; null when the model can
   * only price energy — and always null on a composite HEADER, whose amount is
   * derived from its parts. */
  amount: number | null;
  /** What the model judged this item to be measured in — `'ml'` when it decided
   * the item is a DRINK, `'g'` otherwise and whenever it said nothing usable
   * (0047, backlog B2). Nothing downstream converts between the two. */
  unit: AmountUnit;
  /**
   * The item's own energy — and **null on a composite header** (0058). A header
   * is a name over its parts, not a row of numbers: one fact gets one number,
   * and a headline that cannot disagree with its parts is one that is derived
   * from them. Every reader must branch on {@link MealEstimateItem.components}
   * rather than treating a null as a zero.
   */
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  fiber_g: number | null;
  confidence: EstimateConfidence;
  /** Set when the item was grounded to a catalog food (macros re-priced from
   * its per-100 g values); null means raw model numbers. Never set on a
   * composite header — a dish is not a catalog food. */
  foodId: string | null;
  /**
   * Per-portion micronutrient snapshot (JSON), or null when nothing was
   * recorded. Two sources, in this order: a catalog food's own values when the
   * item grounds to one (as complete as the manual-add path, servings.ts), else
   * whatever SODIUM and CAFFEINE the model returned for the portion it
   * estimated (backlog A8). Null is "not recorded" and never a zero.
   */
  micros: JsonText | null;
  /**
   * The parts of a composite dish — at most 4, capped by the parser rather than
   * by hoping (0058, backlog C4). Null for a plain item, which is almost every
   * item. Non-empty means this row is a HEADER and carries no macros.
   */
  components: MealEstimateComponent[] | null;
  /**
   * How many countable pieces the model PRICED, and what one is called — a
   * whole pizza comes back `{slice, 8}`, three slices on a plate `{slice, 3}`
   * (0059), two eggs `{egg, 2}`.
   *
   * Read on a composite header and — since 2026-09-25 (the owner: *"read them
   * as a count too: '2 eggs'"*) — on a plain top-level item. It used to be
   * dropped there, because a count would have landed in three places built for
   * a catalog SERVING count (the recents rail's re-add, a template round-trip,
   * meal-detail's serving-mode predicate). All three now read the pair: a piece
   * count always travels WITH its noun, and a `serving_qty` beside a
   * `piece_name` is never read as servings of the food. Parts still never carry
   * one — a slice is not a fraction of the cheese.
   *
   * It is the model performing §4.1's DECLARATION — "what is priced here is N
   * pieces" — so a wrong answer costs one keypad entry and nothing else.
   */
  pieces: { name: string; count: number } | null;
};

/** Does this estimate item stand over parts? The one predicate every reader
 *  branches on, so "null kcal" is never mistaken for "zero kcal". */
export function isCompositeEstimateItem(item: MealEstimateItem): boolean {
  // `Array.isArray` rather than `!== null`: an estimate built by hand — a test
  // fixture, a future caller — omits the key entirely, and an undefined must
  // read as "a plain item", never crash a grounding pass.
  return Array.isArray(item.components) && item.components.length > 0;
}

/**
 * What choosing one button answer DOES to the estimate — a tiny closed
 * vocabulary the parser can validate (0058-adjacent, backlog C5).
 *
 * This is a **wire format for what the model decided**, not a decision table.
 * The model still decides whether to ask, what to ask, which answers are
 * plausible and what each implies; these four shapes are only how it says so.
 * That is the same relationship `MealEstimate`'s JSON already has to the
 * estimate itself, and it is what keeps ARC's standing rule intact — judgment
 * lives in the model, never in a rule table.
 *
 * Because the effect travels WITH the estimate, answering is pure on-device
 * arithmetic over the review rows: no second round trip, instant, and it works
 * with the network gone once the first reply has landed.
 */
export type QuestionEffect =
  /** Multiply that item's portion and macros — "how many shots?" */
  | { kind: 'scale_item'; name: string; factor: number }
  /**
   * Set that item's portion outright, in the item's OWN unit — "small, medium
   * or large?" on a latte's milk is millilitres, not grams. The spike called
   * this `set_grams`; `ml` landed (0047) between the design and the build, and
   * a key named for one unit describing a number in another is exactly the lie
   * that migration renamed three columns to avoid.
   */
  | { kind: 'set_amount'; name: string; amount: number }
  /** Add a whole item — "was there dressing?" → yes, ~30 g vinaigrette. */
  | {
      kind: 'add_item';
      name: string;
      amount: number | null;
      unit: AmountUnit;
      kcal: number;
      protein_g: number;
      carbs_g: number;
      fat_g: number;
      /**
       * The added item's micros for its portion, as stored JSON, or null
       * (2026-09-23). An answer that ADDS a shot has no item to scale a figure
       * from, so without its own micros "add a shot" put 30 ml on the plate and
       * no caffeine on the day. Through the same vocabulary filter as every
       * other micros the model returns (`coerceMicros`).
       */
      micros: string | null;
    }
  /** Drop an item — "did you eat the bun?" → no. */
  | { kind: 'remove_item'; name: string }
  /**
   * Scale EVERY item — never from the model (the parser's vocabulary stays
   * four), only ARC's own question when three photo runs disagree (round 4,
   * L8, {@link combineEstimateRuns}): "about 780 kcal" scales the plate.
   */
  | { kind: 'scale_all'; factor: number };

/** One button answer, carrying the effect of choosing it. */
export type QuestionOption = { label: string; effect: QuestionEffect };

/**
 * One clarifying question (backlog C5). **Usually absent** — most meals need
 * none, and the prompt says so twice.
 */
export type EstimateQuestion = {
  id: string;
  /** The question, as a sentence: "How many shots?" */
  ask: string;
  /** 2–4 button answers. A question left with fewer than two is dropped — one
   *  button is not a question. */
  options: QuestionOption[];
  /** Whether a typed answer is offered behind a click. It is the ONE path that
   *  costs a second model call, and the photo is never resent. */
  allowOther: boolean;
};

export type MealEstimate = {
  /** A short meal title, e.g. "Salmon, rice and greens". */
  title: string;
  items: MealEstimateItem[];
  /** Model-stated caveats worth showing in review ("dressing not visible"). */
  notes: string | null;
  /**
   * Up to three things the model would like to know, each answerable with a
   * button (backlog C5). Empty is the norm. **An unanswered question never
   * blocks Save** — the items already assume the most likely answer, so
   * skipping costs accuracy, not coherence.
   */
  questions: EstimateQuestion[];
  /**
   * The web searches the model ran for this estimate (2026-10-21), for the
   * review's "Searched" line. Absent or empty on most meals, and never written
   * anywhere: the review shows where a figure came from, the meal row does not
   * keep it.
   */
  searches?: WebSearchSummary[];
};

/** Thrown when no model key is configured (the UI points the user to Settings). */
export class MealEstimationUnavailableError extends Error {
  constructor() {
    super('Meal estimation needs a model key — set one in the Coach settings.');
    this.name = 'MealEstimationUnavailableError';
  }
}

/**
 * Thrown by {@link parseMealEstimate} when the model answered and the answer
 * was unusable — no JSON, bad JSON, or no item with a name.
 *
 * A named class rather than a bare `Error` because the offline queue (0057) has
 * to tell a reply it could not read from a request that never left the phone:
 * the first will fail identically tomorrow, the second is exactly what waiting
 * fixes. See `isQueueableFailure`.
 */
export class MealEstimateParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MealEstimateParseError';
  }
}

/**
 * Thrown when the model's safety classifiers declined the request
 * (`stop_reason: "refusal"`). Named for the same reason as the parse error: the
 * offline queue must PARK it, not retry it — the same request is declined the
 * same way, and each attempt is billed (2026-10-21). The message is the one
 * the screens have always printed.
 */
export class MealEstimateRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MealEstimateRefusedError';
  }
}

/**
 * Whether the estimation path can run — a model key is configured (same key the
 * Coach uses). The UI reads this to keep the "Describe or snap" affordance
 * honest; re-render via the Coach's useSessionKeySet() so it stays current.
 */
export function isMealEstimationAvailable(): boolean {
  return apiKeyStore.has();
}

/**
 * `expo/fetch` streams response bodies in React Native (the global fetch there
 * does not). Loaded through a guarded require so the node test loader — which
 * imports this module's pure functions — never fails on the missing module.
 */
function loadStreamingFetch(): FetchLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo/fetch') as { fetch?: unknown };
    return (mod.fetch ?? null) as FetchLike | null;
  } catch {
    return null;
  }
}

// --- The vision request the Coach client consumes -----------------------------
//
// The model client (src/lib/ai/model-client.ts) is imported directly above;
// these local block types just give the image/text content a precise shape. The
// client's WireContentBlock carries an image as an opaque block, so
// buildMealEstimationRequest's output is cast to WireMessage[] at the call site
// in estimateMeal — the shapes match the Anthropic vision wire format 1:1.

export type VisionTextBlock = { type: 'text'; text: string };
export type VisionImageBlock = {
  type: 'image';
  source: { type: 'base64'; media_type: 'image/jpeg'; data: string };
};
export type VisionContentBlock = VisionTextBlock | VisionImageBlock;

export type MealEstimationRequest = {
  system: string;
  messages: { role: 'user'; content: VisionContentBlock[] }[];
  /** The per-call context block (region, the search rule); see {@link estimatorContext}. */
  systemContext?: string;
  /** The provider's web search, capped; null when off. */
  webSearch?: WebSearchOptions | null;
};

/**
 * What every estimator call carries beyond its prompt (2026-10-21, items 62 and
 * 91): whether the model may search, and the phone's region line.
 */
export type EstimatorOptions = { webSearch: boolean; region: string | null };

/** No search and no region — the pure builders' default, and the tests'. */
export const NO_ESTIMATOR_OPTIONS: EstimatorOptions = { webSearch: false, region: null };

/**
 * The live options: the Settings switch (off for the session once the API has
 * refused the search tool on this key), and the region from the phone's settings.
 * Search is also off for a model that takes no search tool (Haiku 5.5,
 * web-search.ts), so the prompt never says "web search is available" on a
 * request that cannot carry it.
 */
export function currentEstimatorOptions(): EstimatorOptions {
  // Only the model decides whether a search tool exists; the cap does not.
  const searchable = webSearchTool(apiKeyStore.getUtilityModel(), 1) !== null;
  return {
    webSearch: apiKeyStore.isWebSearchUsable() && searchable,
    region: regionLine(deviceRegion()),
  };
}

/**
 * The estimators' per-call context: a SECOND system block, after the prompt
 * (model-client.ts sends it uncached), so none of it counts against
 * {@link ESTIMATOR_PROMPT_CEILING} — which is why it is here rather than in the
 * prompts, whose ceiling had two tokens left. It carries the region, so a Big
 * Mac is priced from the local menu, and the search rule, including the one
 * privacy line: a query is about the food and the place, never the person.
 */
export function estimatorContext(options: EstimatorOptions): {
  systemContext?: string;
  webSearch?: WebSearchOptions;
} {
  const lines: string[] = [];
  if (options.region) {
    lines.push(`${options.region}. Price a chain or branded item from that country's menu.`);
  }
  if (options.webSearch) {
    // Round 4, L1 (the owner: the logger "did not look up Carl's Jr"). The old
    // line was permissive ("use it when a published figure beats an
    // estimate"), so a named chain could be priced from memory. A named
    // restaurant, chain or brand is now a lookup, every time; everything else
    // keeps the old judgment. Wording only: the effort and the cap are as
    // they were. This block is uncached context, so it costs the prompt's
    // ceiling nothing.
    lines.push(
      'Web search is available. When the meal names a restaurant, chain or brand, you MUST ' +
        'search for its published figures (the menu, the nutrition page, the label) before ' +
        'you price those items, and price them from what you find. Otherwise search when a ' +
        'published figure beats an estimate. A query names only the food and the place, never ' +
        'anything about the person. Your reply is still ONLY the JSON object.'
    );
  }
  return {
    // Both keys are absent when there is nothing to say, so a request built
    // with no options is byte-identical to the one built before search existed.
    ...(lines.length > 0 ? { systemContext: lines.join('\n') } : {}),
    // The cap is the usage level's (2 under Lean), read at the call.
    ...(options.webSearch
      ? { webSearch: { maxUses: activeUsagePolicy().estimatorWebSearchesPerCall } }
      : {}),
  };
}

/**
 * The visual-estimation system prompt. Peer-reviewed work (docs/nutrition-subapp.md
 * §1) shows prompt design materially moves accuracy: estimate portions from
 * visual cues, itemize, own the hidden-fat uncertainty, and return JSON only so
 * {@link parseMealEstimate} can consume it deterministically.
 */
/**
 * The shortlist past sodium and caffeine, as the model is asked for it — read
 * off the vocabulary (src/lib/nutrition/micros.ts), so a key added there is a
 * key asked for here, and the prompt ceiling (§36) notices the cost.
 *
 * Asked for ONLY where the portion gives at least a tenth of a day's value
 * (2026-09-23): the FDA's own "good source" line (21 CFR 101.54(c), 10–19% of
 * the Daily Value), and the same bar the seed catalog was authored to — "present
 * only where the source is confident". A salmon fillet records its omega-3,
 * vitamin D and B12; a bowl of rice records none of them. Sparse by
 * construction, which is the point: an absent key is "not recorded", and the
 * micros screen already says its totals can run low.
 *
 * **Shared, not forked (2026-09-25).** Every prompt that asks for the shortlist
 * — the meal estimator, the revision, and the describe-a-food catalog entry
 * (C2) — reads these two constants, so the keys and the bar cannot drift
 * between the path a meal takes and the path a food takes into the catalog.
 */
export const NOTABLE_MICRO_KEYS = MICROS.map((m) => m.key)
  .filter((key) => key !== 'sodium_mg' && key !== 'caffeine_mg')
  .join(', ');

/** The notable-source bar, word for word in every prompt that asks for the
 *  shortlist: a tenth of a day's value, the FDA's "good source" line. */
export const NOTABLE_SOURCE_BAR = "gives 10%+ of a day's value";

export const MEAL_ESTIMATION_SYSTEM_PROMPT = [
  'You estimate the nutrition of a meal from a photo and/or a text description for a',
  'longevity-focused food logger. Be precise and calibrated, never confident beyond the',
  'evidence.',
  '',
  'Rules:',
  '- Itemize the meal: one entry per distinct food, not one blob.',
  '- A named prepared dish whose parts a person would change separately (a pizza, a burger,',
  '  a salad with dressing) comes back as ONE item carrying a "components" array of at most',
  '  4 parts, and NO macros of its own. Everything else is a plain item with no',
  '  "components". Never decompose a single ingredient or a packaged product.',
  '- If what you priced is a countable number of pieces (slices, wings, rolls), give',
  '  "pieces": the singular noun and the count; else null.',
  '- Estimate each portion from visual cues (glass and plate size, utensils) and any text,',
  '  as "amount" plus the "unit" it is measured in: "ml" for anything DRUNK (coffee, beer,',
  '  a smoothie; never convert it to grams), "g" for everything eaten.',
  '- Give kcal and protein/carbs/fat grams per item; fiber grams when inferable, else null.',
  '  Always grams, whatever the portion unit.',
  '- Set per-item confidence: "high" for clearly identified packaged/simple foods, "low" when',
  '  the food or portion is genuinely uncertain, else "medium".',
  '- Account for likely hidden fats (cooking oil, butter, dressing), say so in notes when they',
  '  matter, and prefer underestimating an unknown over inventing precision.',
  '- "micros" are for the portion, not per 100: sodium_mg and caffeine_mg on any item that',
  '  plausibly carries them (salted or restaurant-made; coffee, tea, cola, dark chocolate);',
  `  ${NOTABLE_MICRO_KEYS} only where the portion`,
  `  ${NOTABLE_SOURCE_BAR}. OMIT the key when you would be guessing — absent means`,
  '  "not recorded", 0 means "measured none".',
  '',
  'Questions (optional, and USUALLY ABSENT):',
  '- Ask nothing unless an answer would change a figure, not just a name:',
  "  the meal's energy, caffeine or sodium by ~15%, or its protein by ~10 g. Most meals need",
  '  no question at all; an empty list is the norm.',
  '- Ask only what the person was there for — how many shots, how big the glass, how much was',
  "  left. Never what happened in a kitchen they did not stand in (a restaurant's oil, the",
  '  butter under a steak). Never what the photo already answers.',
  '- At most 3, biggest change first; one good question beats three weak ones. ONE decision',
  '  each ("which kind and how many?" is two), with 2-4 short, common answers, each',
  '  carrying the EFFECT of choosing it, as one of:',
  '  {"scale_item": name, "factor": n} · {"set_amount": name, "amount": n} ·',
  '  {"remove_item": name} · {"add_item": {name, amount, unit, kcal, protein_g, carbs_g, fat_g,',
  '  micros}}',
  '- Name the most likely answer first; the items you return, micros included, must already',
  '  assume it.',
  '',
  'Respond with ONLY a JSON object, no prose, matching:',
  '{"title": string, "items": [{"name": string, "amount": number|null, "unit": "g"|"ml",',
  ' "kcal": number, "protein_g": number, "carbs_g": number, "fat_g": number,',
  ' "fiber_g": number|null, "micros": {<key>: number}|null,',
  ' "confidence": "high"|"medium"|"low",',
  ' "pieces": {"name": string, "count": number}|null,',
  ' "components": [{"name": string, "amount": number|null, "unit": "g"|"ml", "kcal": number,',
  '   "protein_g": number, "carbs_g": number, "fat_g": number, "fiber_g": number|null,',
  '   "micros": {<key>: number}|null}]|null}],',
  ' "notes": string|null,',
  ' "questions": [{"id": string, "ask": string, "allow_other": boolean,',
  '   "options": [{"label": string, "effect": <one of the four above>}]}]}',
].join('\n');

/**
 * The ceiling on {@link MEAL_ESTIMATION_SYSTEM_PROMPT}, in the estimator
 * db/coach-eval.test.mjs §6 uses (~3.6 chars per prose token).
 *
 * **This prompt had no guard at all until C4/C5, and it drifted 296 → 449
 * tokens in a single day** — backlog A8 (caffeine / fiber / sodium) merged five
 * lines and a schema key, a 52% growth nobody noticed, because the two Coach
 * ceilings measure `buildCoachSystemPrompt` and `toWireTools(COACH_TOOLS)` and
 * the estimator is neither: it is a different system prompt on a tool-less turn
 * (`tools: []`).
 *
 * So the number is here, it is asserted in db/nutrition-v2.test.mjs against
 * BOTH estimator prompts, and the rule the Coach's own budget note states
 * applies to it verbatim: **the next addition trims rather than raises it.**
 *
 * THE ACCOUNTING for the round that set it (C4 + C5, 2026-09-14):
 *
 *   542  `main` at branch point (449 + `ml`)
 *   +149 C4: the composite rule, and "components" on the schema line
 *   +279 C5: the question rules, and "questions" on the schema line
 *   −48  TRIMMED IN THE SAME ROUND, because the rule above binds this round
 *        too. Three enumerations became three examples each, with no rule
 *        lost: the drinks list (coffee/tea/juice/soda/beer/wine/milk/smoothie
 *        → coffee, beer, a smoothie), the sodium and caffeine lists, and the
 *        composite rule's five dishes → three. Examples teach; a catalogue of
 *        examples only teaches once.
 *   ---
 *   922, against 1,000. **78 tokens of headroom.**
 *
 * THE ROUND AFTER IT (0059, "slices", 2026-09-19) — and it paid the rule:
 *
 *   922  where C4 + C5 left it
 *   +38  the pieces rule, one bullet after the composite bullet
 *   +14  "pieces" on the schema line, after "confidence"
 *   −7   TRIMMED IN THE SAME ROUND, from the pair this note itself named as
 *        the cheapest cut: the hidden-fats bullet and "prefer underestimating
 *        an unknown over inventing precision" are one bullet now. They always
 *        overlapped — both say "do not invent what you cannot see" — and
 *        neither rule is lost.
 *   ---
 *   967, against 1,000. **33 tokens of headroom.**
 *
 * The REVISION prompt is measured too, and was not before: 798 → **834**
 * (the schema clause, and one rail telling the model to keep a count it was
 * not asked to change). It is the looser of the two and always has been.
 *
 * THE ROUND AFTER THAT (device feedback, "shots", 2026-09-23) — and it paid
 * the rule too. The owner's latte was asked what milk was in it and never how
 * many shots, "and therefore doesn't have good caffeination data". The bar the
 * questions were given counted energy and protein only, and one shot is ~1%
 * of a latte's energy and ~50% of its caffeine — so by the prompt's own rule
 * the one question that set a figure he tracks was not worth asking.
 *
 *   967  where "slices" left it
 *   +10  the bar names every figure the reply carries — energy, caffeine,
 *        sodium, protein — as "a figure, not just a name"
 *   +5   "biggest change first", on the cap
 *   +6   "micros included" on the assumed answer. An answer SCALES a figure
 *        an item already carries and cannot create one, so an item a question
 *        is about must carry its caffeine for the answer the items assume, or
 *        tapping "3 shots" moves 2.5 kcal and records nothing else.
 *   −6   TRIMMED IN THE SAME ROUND, the cut this note named: the confidence
 *        bullet's three definitions are two plus "else medium". The anchor
 *        "typical mixed dishes" is what it cost; "high" (the only level the
 *        questions' confidence gate reads) and "low" are word for word.
 *   −9   TRIMMED: the per-portion line after the schema is folded into the
 *        micros bullet ("for the portion, not per 100") — the revision
 *        prompt's own shape, and no rule lost.
 *   ---
 *   973, against 1,000. **27 tokens of headroom.**
 *
 * The revision prompt carries the same three clauses: 834 → **855**.
 *
 * THE ROUND AFTER THAT (micros, 2026-09-23) — paid inside the ceiling again,
 * which was NOT raised. The owner: "other micronutrients should start getting
 * something", and a composite could carry no sodium at all.
 *
 *   973  where "shots" left it
 *   +41  the rest of the shortlist, ONLY where the portion gives 10%+ of a
 *        day's value (the FDA's "good source" line) — what makes a salmon
 *        record its omega-3 on the path he actually logs by
 *   +10  "micros" on a composite's parts: a pizza's sodium, a latte that came
 *        back as a composite. The parser always kept them; nothing asked
 *   −13  TRIMMED: the micros bullet rewritten around its keys — including the
 *        cut this note named first, "and they are not the same claim" (the
 *        two definitions before it ARE the rule), and "cured" (salted covers
 *        it)
 *   −9   the item's micros schema is `{<key>: number}` — the keys are named
 *        once, in the bullet, instead of twice
 *   −9   TRIMMED: "Those are always grams of macronutrient, whatever the
 *        portion unit is." is "Always grams, whatever the portion unit." —
 *        the same rule, a third the length
 *   ---
 *   995, against 1,000. **5 tokens of headroom.**
 *
 * The revision prompt takes the same shortlist and the same components clause:
 * 855 → **895**.
 *
 * The review of that round (2026-09-23) moved the REVISION prompt only, which
 * has always been the looser of the two: 895 → **925**.
 *
 *   +2   "fiber" in the restraint rule. The request never printed an item's
 *        fiber, so every correction re-estimated it blind on the items it did
 *        not touch, and Save wrote the guess over the logged figure. The
 *        request prints it now; the rule says to hand it back.
 *   +28  the notable-source bound scoped to an item the model adds or
 *        re-estimates, and "Any other item keeps every key it was shown". As
 *        written, the 10% clause invited dropping a sub-10% key from an item
 *        the model was told to leave alone, and nothing would restore it.
 *
 * The estimation prompt did not move: 995.
 *
 * THE GAP ROUND (2026-09-23), which added three tokens and trimmed none,
 * because it fits and the cuts below are not free:
 *
 *   995  where the micros round left it
 *   +3   "micros" on the `add_item` effect, in both prompts. An answer that
 *        ADDS an item has no figure to scale, so "add a shot" logged 30 ml and
 *        no caffeine — the one answer shape "micros included" could not reach
 *   ---
 *   998, against 1,000. **2 tokens of headroom.** The revision prompt:
 *   925 → 928.
 *
 * The next addition to the estimation prompt therefore takes one of the cuts
 * below first.
 *
 * THE ONE-DECISION ROUND (device round 3, item 60, 2026-10-21) — paid inside
 * the ceiling, which was NOT raised. The owner: "Questions are being combined,
 * make sure separate questions are separated. and answer choices should be
 * improved". A question carries ONE effect per answer, so "what milk and how
 * many shots?" cannot be answered by any chip it offers.
 *
 *   998  where the gap round left it
 *   +13  "ONE decision each", with a compound as the example ("which kind and
 *        how many?" — the owner's latte in shape only: the question block
 *        names figures, never foods, and a test holds it to that), and
 *        "2-4 short, common answers" for "2-4 button answers" — the chips are
 *        the answers people actually give, not vague ones. The sentence was
 *        rebuilt around one subject, so the "and each answer carries" clause
 *        it replaced paid for most of the example
 *   −12  TRIMMED, the cut this note named first: "Estimate a drink in
 *        millilitres directly;" is gone, and "never convert it to grams" (a
 *        test pins it) moved inside the drink parenthesis, where "it" can only
 *        mean the drink
 *   ---
 *   998 (3,591 → 3,593 chars; the two rounded deltas net to two
 *   characters), against 1,000. **2 tokens of headroom** — the next
 *   addition takes the cut below first. The parser refuses a compound that
 *   slips past the prompt (`isCompoundAsk`), so the rule is not the prompt's
 *   alone.
 *
 * The revision prompt takes the same clause: 928 → **940**.
 *
 * What is left to cut, when it is genuinely needed: "Most meals need no
 * question at all;" (~−10 — "USUALLY ABSENT" and "an empty list is the norm"
 * would still say it twice, but it is the guard the shots round leaned on when
 * it widened the bar). It is not free — which is the point of a ceiling.
 */
export const ESTIMATOR_PROMPT_CEILING = 1000;

/**
 * Build the model request for a meal estimate — the exact shape the Coach
 * client's `runCoachTurn` takes (system + messages, no tools). The photo case
 * puts the image block before the text, as the vision docs recommend.
 */
export function buildMealEstimationRequest(
  input: EstimateInput,
  options: EstimatorOptions = NO_ESTIMATOR_OPTIONS
): MealEstimationRequest {
  const content: VisionContentBlock[] = [];
  if (input.kind === 'photo') {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: input.mediaType, data: input.base64Jpeg },
    });
    content.push({
      type: 'text',
      text: input.description
        ? `Estimate this meal. Extra context: ${input.description}`
        : 'Estimate this meal from the photo.',
    });
  } else {
    content.push({ type: 'text', text: `Estimate this meal: ${input.description}` });
  }
  if (input.usual) content.push({ type: 'text', text: input.usual });
  if (input.corrections) content.push({ type: 'text', text: input.corrections });
  return {
    system: MEAL_ESTIMATION_SYSTEM_PROMPT,
    messages: [{ role: 'user', content }],
    ...estimatorContext(options),
  };
}

const CONFIDENCES: EstimateConfidence[] = ['high', 'medium', 'low'];

/**
 * The model's `unit`, or `'g'` for anything else it said.
 *
 * Grams is the safe default rather than a refusal: it is what every item was
 * before 0047, it is what the overwhelming majority of items are, and a
 * mis-defaulted unit is visible and fixable on the review screen — which is
 * where every estimate lands anyway.
 */
function amountUnit(value: unknown): AmountUnit {
  return value === 'ml' ? 'ml' : 'g';
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** At most this many parts hang off one composite (0058). A hard number, and
 *  the PARSER enforces it rather than the prompt hoping: a nine-row pizza is a
 *  data dump, not a record you can read at a glance. */
export const MAX_COMPOSITE_COMPONENTS = 4;

/**
 * The model's `components` array, validated into parts — or null when there is
 * nothing usable, which is the overwhelmingly common case.
 *
 * Every part inherits the dish's `confidence`: the model stated one confidence
 * for the pizza, and that is as true of the cheese as of the crust. Asking for
 * a per-part confidence would cost tokens for a number that would only ever
 * repeat the parent's.
 */
function parseComponents(
  raw: unknown,
  confidence: EstimateConfidence
): MealEstimateComponent[] | null {
  if (!Array.isArray(raw)) return null;
  const parts: MealEstimateComponent[] = [];
  for (const entry of raw) {
    if (parts.length >= MAX_COMPOSITE_COMPONENTS) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name.trim() : '';
    if (name === '') continue;
    parts.push({
      name,
      amount: num(e.amount) ?? num(e.grams),
      unit: amountUnit(e.unit),
      kcal: num(e.kcal) ?? 0,
      protein_g: num(e.protein_g) ?? 0,
      carbs_g: num(e.carbs_g) ?? 0,
      fat_g: num(e.fat_g) ?? 0,
      fiber_g: num(e.fiber_g),
      confidence,
      foodId: null,
      micros: serializeMicros(coerceMicros(e.micros)),
    });
  }
  // A single part is not a composite — it is the item itself, wearing a header.
  // Collapsing it here keeps invariant 4 ("a composite always has ≥ 1
  // component") from becoming "a composite that is only ever one component",
  // which is a disclosure chevron over nothing worth disclosing.
  return parts.length >= 2 ? parts : null;
}

/**
 * The model's `pieces`, validated — or null, which is the common case (0059).
 *
 * Shape only. The RULE in the prompt is a criterion with three examples ("a
 * countable number of pieces — slices, wings, rolls"), not a dish list, because
 * judgment lives in the model and this is only how it says so — the same
 * relationship {@link QuestionEffect} has to a decision.
 *
 * The count's bounds are the review field's own (`parseCount`): finite, > 0 and
 * ≤ 100. Nothing a person eats is 101 slices, and a model typo that says so
 * would otherwise scale a dish by a hundred on the first later edit.
 */
function parsePieces(raw: unknown): { name: string; count: number } | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const p = raw as Record<string, unknown>;
  const name = typeof p.name === 'string' ? p.name.trim() : '';
  const count = typeof p.count === 'number' ? p.count : NaN;
  if (name === '' || !Number.isFinite(count) || count <= 0 || count > 100) return null;
  return { name, count };
}

/** The owner said three. The model is not the enforcer of that (backlog C5). */
export const MAX_ESTIMATE_QUESTIONS = 3;

/**
 * One option's effect, or null when it is not usable.
 *
 * `known` is the set of item names the estimate actually returned. **The
 * commonest model error is an effect naming an item it renamed**, so an effect
 * pointing at nothing is dropped rather than applied to nothing. `add_item` is
 * the exception: it names an item that does not exist yet, which is the point.
 *
 * Bounds are the schema's own: `CHECK (amount > 0)`, and the same ≤ 5,000
 * ceiling the review screen's `parseAmount` applies.
 */
function parseEffect(raw: unknown, known: Set<string>): QuestionEffect | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const e = raw as Record<string, unknown>;
  const named = (value: unknown): string | null => {
    const name = typeof value === 'string' ? value.trim() : '';
    return name !== '' && known.has(name.toLowerCase()) ? name : null;
  };
  const positive = (value: unknown): number | null => {
    const n = num(value);
    return n != null && n > 0 && n <= 5000 ? n : null;
  };

  if (e.scale_item !== undefined) {
    const name = named(e.scale_item);
    const factor = num(e.factor);
    // A factor of 0 is "remove_item" said badly, and a negative one is
    // meaningless; neither is silently reinterpreted.
    if (name === null || factor == null || factor <= 0 || factor > 50) return null;
    return { kind: 'scale_item', name, factor };
  }
  if (e.set_amount !== undefined || e.set_grams !== undefined) {
    // `set_grams` is read as a fallback for the same reason `grams` is read as
    // a fallback for `amount`: a model reaching for the older word still lands
    // on the row rather than being dropped.
    const name = named(e.set_amount ?? e.set_grams);
    const amount = positive(e.amount ?? e.grams);
    if (name === null || amount == null) return null;
    return { kind: 'set_amount', name, amount };
  }
  if (e.remove_item !== undefined) {
    const name = named(e.remove_item);
    return name === null ? null : { kind: 'remove_item', name };
  }
  if (typeof e.add_item === 'object' && e.add_item !== null) {
    const a = e.add_item as Record<string, unknown>;
    const name = typeof a.name === 'string' ? a.name.trim() : '';
    if (name === '') return null;
    const amount = num(a.amount) ?? num(a.grams);
    return {
      kind: 'add_item',
      name,
      amount: amount != null && amount > 0 && amount <= 5000 ? amount : null,
      unit: amountUnit(a.unit),
      kcal: num(a.kcal) ?? 0,
      protein_g: num(a.protein_g) ?? 0,
      carbs_g: num(a.carbs_g) ?? 0,
      fat_g: num(a.fat_g) ?? 0,
      micros: serializeMicros(coerceMicros(a.micros)),
    };
  }
  // An unknown effect key is dropped — the vocabulary is closed on purpose.
  return null;
}

/**
 * A second question, joined on: "and how", "and was", "plus what". A bare
 * "and" is not one — "how much rice and beans?" is one decision — and neither
 * is "or", which is how a single choice is spoken ("whole, or was it oat?").
 */
const JOINED_QUESTION =
  /\b(?:and|also|plus)\s+(?:how|what|which|whose|who|when|where|whether|was|were|is|are|did|do|does|had|has|have|any)\b/i;

/**
 * True when `ask` is two questions in one (device round 3, item 60): the
 * owner's "what milk and how many shots?".
 *
 * **Refused, not split.** Each answer carries exactly ONE effect, so a
 * compound question cannot be answered properly by any chip it offers — "Oat"
 * says nothing about the shots, "2 shots" nothing about the milk. And it cannot
 * be split here either: the options are one list written for the joined
 * sentence, and nothing says which half each belongs to. Dropping it is safe
 * by construction, because the items already assume the most likely answer to
 * both halves (the prompt's last question rule); what is lost is the chance to
 * correct it, which the prompt's "ONE decision each" exists to keep.
 *
 * Two signals, both about the SENTENCE, because judgment about what to ask
 * lives in the model and this is only a shape check:
 * - more than one question mark ("What milk? How many shots?");
 * - a second interrogative joined on by "and" / "also" / "plus"
 *   ({@link JOINED_QUESTION}).
 */
export function isCompoundAsk(ask: string): boolean {
  if ((ask.match(/\?+/g) ?? []).length > 1) return true;
  return JOINED_QUESTION.test(ask);
}

/**
 * The model's `questions`, put through the three gates (backlog C5 §3.5).
 *
 * 1. **The prompt** is the judgment gate, and the only one that can be smart.
 * 2. **A deterministic confidence gate, here:** if EVERY item came back
 *    `confidence: 'high'`, drop all questions. A model certain about every item
 *    and still wanting to ask has contradicted itself, and a certain estimate
 *    is the one case where an extra tap is pure friction.
 * 3. **A hard cap**, after the drops — so three good questions survive a fourth
 *    malformed one rather than being crowded out by it.
 */
function parseQuestions(raw: unknown, items: MealEstimateItem[]): EstimateQuestion[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  if (items.every((item) => item.confidence === 'high')) return [];

  // Components are addressable too: "was there dressing on the salad" may want
  // to scale a part rather than the dish.
  const known = new Set<string>();
  for (const item of items) {
    known.add(item.name.toLowerCase());
    for (const part of item.components ?? []) known.add(part.name.toLowerCase());
  }

  const questions: EstimateQuestion[] = [];
  for (const entry of raw) {
    if (questions.length >= MAX_ESTIMATE_QUESTIONS) break;
    if (typeof entry !== 'object' || entry === null) continue;
    const q = entry as Record<string, unknown>;
    const ask = typeof q.ask === 'string' ? q.ask.trim() : '';
    if (ask === '') continue;
    // Two questions in one cannot be answered by one effect — refused, and
    // the next question takes its slot (see isCompoundAsk).
    if (isCompoundAsk(ask)) continue;
    const options: QuestionOption[] = [];
    const labels = new Set<string>();
    for (const rawOption of Array.isArray(q.options) ? q.options : []) {
      if (options.length >= 4) break;
      if (typeof rawOption !== 'object' || rawOption === null) continue;
      const o = rawOption as Record<string, unknown>;
      const label = typeof o.label === 'string' ? o.label.trim() : '';
      // Two chips reading the same are one answer offered twice — and the
      // plate keys its chips by label. The first, likeliest, one stands.
      if (label === '' || labels.has(label.toLowerCase())) continue;
      const effect = parseEffect(o.effect, known);
      if (effect === null) continue;
      labels.add(label.toLowerCase());
      options.push({ label, effect });
    }
    // One button is not a question.
    if (options.length < 2) continue;
    // Ids key the answer trail and the plate's rows, so two questions must
    // never share one — a repeated or missing id gets the next free `qN`.
    let id = typeof q.id === 'string' ? q.id.trim() : '';
    for (let n = questions.length; id === '' || questions.some((x) => x.id === id); n++) {
      id = `q${n}`;
    }
    questions.push({ id, ask, options, allowOther: q.allow_other === true });
  }
  return questions;
}

/**
 * Parse and validate the model's JSON reply into a {@link MealEstimate}. Never
 * trusts the model's shape: unknown fields are dropped, missing macros default
 * to 0 (the review screen shows and lets the user fix them), an unknown
 * confidence falls back to 'low' (surface uncertainty, don't hide it), and a
 * reply with no usable items throws so the caller can tell the user the
 * estimate failed rather than logging an empty meal.
 *
 * Tolerant of a reply wrapped in ```json fences or surrounded by stray prose —
 * it extracts the outermost JSON object first.
 */
export function parseMealEstimate(replyText: string): MealEstimate {
  const start = replyText.indexOf('{');
  const end = replyText.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new MealEstimateParseError('Meal estimate reply contained no JSON object.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(replyText.slice(start, end + 1));
  } catch {
    throw new MealEstimateParseError('Meal estimate reply was not valid JSON.');
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new MealEstimateParseError('Meal estimate reply was not a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: MealEstimateItem[] = [];
  for (const entry of rawItems) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const name = typeof e.name === 'string' ? e.name.trim() : '';
    if (name === '') continue;
    const confidence: EstimateConfidence = CONFIDENCES.includes(e.confidence as EstimateConfidence)
      ? (e.confidence as EstimateConfidence)
      : 'low';
    const components = parseComponents(e.components, confidence);
    // A COMPOSITE HEADER keeps no numbers of its own — they are DROPPED, not
    // reconciled (0058). One fact gets one number, and the headline is derived
    // from the parts, so it cannot come to disagree with them.
    items.push({
      name,
      // `grams` is read as a fallback for `amount`: an older prompt's shape (and
      // a model that reaches for the word anyway) still lands on the row, as
      // grams, rather than silently becoming an unportioned item.
      amount: components ? null : (num(e.amount) ?? num(e.grams)),
      unit: amountUnit(e.unit),
      kcal: components ? null : (num(e.kcal) ?? 0),
      protein_g: components ? null : (num(e.protein_g) ?? 0),
      carbs_g: components ? null : (num(e.carbs_g) ?? 0),
      fat_g: components ? null : (num(e.fat_g) ?? 0),
      fiber_g: components ? null : num(e.fiber_g),
      confidence,
      foodId: null,
      // The model's own sodium/caffeine, put through the same vocabulary filter
      // as stored micros: unknown keys and non-numbers are dropped, and an item
      // that returned nothing usable serialises back to NULL rather than {}.
      micros: components ? null : serializeMicros(coerceMicros(e.micros)),
      components,
      // A count of pieces (0059): of a dish's slices, or — since 2026-09-25 —
      // of a plain item's own pieces, `2 eggs`. It travels with its noun
      // everywhere, so a `serving_qty` counting pieces is never mistaken for
      // one counting the catalog food's serving (`piece_name` says which).
      pieces: parsePieces(e.pieces),
    });
  }
  if (items.length === 0) {
    throw new MealEstimateParseError('Meal estimate reply had no usable items.');
  }
  const title =
    typeof obj.title === 'string' && obj.title.trim() !== '' ? obj.title.trim() : 'Meal';
  const notes = typeof obj.notes === 'string' && obj.notes.trim() !== '' ? obj.notes.trim() : null;
  return { title, items, notes, questions: parseQuestions(obj.questions, items) };
}

/**
 * Estimate a meal from a photo or a description — one turn through the Coach's
 * model client (no tools). Throws {@link MealEstimationUnavailableError} when no
 * key is set or the streaming fetch is absent (pre-rebuild); the caller shows
 * an honest "connect a key" message. The returned estimate is NOT logged — the
 * caller grounds it ({@link groundMealEstimate}) and lands it in an editable
 * review the user must confirm.
 */
export async function estimateMeal(
  input: EstimateInput,
  signal?: AbortSignal
): Promise<MealEstimate> {
  const apiKey = apiKeyStore.get();
  const fetchImpl = loadStreamingFetch();
  if (!apiKey || !fetchImpl) throw new MealEstimationUnavailableError();

  const req = buildMealEstimationRequest(input, currentEstimatorOptions());
  const once = async (): Promise<MealEstimate> => {
    const turn = await runEstimatorTurn({ apiKey, fetchImpl }, req, 'meal_estimate', signal);
    if (turn.refused) {
      throw new MealEstimateRefusedError('The model declined to estimate this meal.');
    }
    return { ...parseMealEstimate(turn.text), searches: turn.searches };
  };
  // Round 4, L8: a PHOTO on Generous runs three times at once. Each run is its
  // own call, so each is billed and filed in the spend ledger on its own
  // (runCoachTurn's usage sink, callType 'meal_estimate').
  const runs = input.kind === 'photo' ? photoEstimateRuns(activeUsagePolicy()) : 1;
  if (runs <= 1) return once();
  return settleEstimateRuns(await Promise.allSettled(Array.from({ length: runs }, once)));
}

/**
 * How many runs a photo estimate gets (round 4, L8): three on Generous, one
 * otherwise. The live level is the EFFECTIVE one, so a day over its soft
 * budget (which runs Lean) gets one.
 */
export function photoEstimateRuns(policy: { level: string }): number {
  return policy.level === 'generous' ? PHOTO_ESTIMATE_RUNS : 1;
}

/** The owner's number (round 4, L8). */
export const PHOTO_ESTIMATE_RUNS = 3;

/** Runs further apart than this share of their median ask him (round 4, L8). */
export const RUN_SPREAD_ASK = 0.2;

/**
 * The parallel runs, settled: the ones that came back are combined
 * ({@link combineEstimateRuns}); a run that failed is simply not one of them.
 * When EVERY run failed, the first failure is thrown as it was, so a network
 * failure still queues (0057) and a refusal still parks.
 */
export function settleEstimateRuns(results: PromiseSettledResult<MealEstimate>[]): MealEstimate {
  const landed = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (landed.length === 0) {
    const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    throw first?.reason ?? new MealEstimateParseError('No estimate came back.');
  }
  return combineEstimateRuns(landed);
}

/** An estimate's energy: plain items' kcal, a dish's parts' kcal. Null when none is priced. */
export function estimateTotalKcal(estimate: MealEstimate): number | null {
  let total = 0;
  let priced = false;
  for (const item of estimate.items) {
    const parts = isCompositeEstimateItem(item)
      ? item.components!.map((c) => c.kcal)
      : [item.kcal ?? null];
    for (const kcal of parts) {
      if (kcal == null) continue;
      total += kcal;
      priced = true;
    }
  }
  return priced ? total : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Several runs of one photo, made into one estimate (round 4, L8; the owner:
 * "three runs at once, median total, items from the run nearest the median, a
 * question to him when the runs disagree by >20%").
 *
 * - The median of the runs' totals; the run whose total is nearest it gives
 *   the items, title, notes and its own questions (ties to the earlier run).
 *   With three runs that is the median run itself; with two left (one failed)
 *   it is the nearer of the two to their mean.
 * - When (highest − lowest) / median is over {@link RUN_SPREAD_ASK}, a question
 *   leads: how big was it, with the median first (what the items already
 *   assume) and the low and high run as the other answers, each scaling every
 *   item ({@link QuestionEffect} `scale_all`). The run's own questions follow,
 *   up to {@link MAX_ESTIMATE_QUESTIONS} in all.
 * - The searches of every run are kept, for the "Searched" line.
 *
 * Arithmetic and a fact about the runs, never a judgment: what the plate is
 * stays the model's, and the size is his answer.
 */
export function combineEstimateRuns(runs: MealEstimate[]): MealEstimate {
  if (runs.length === 0) throw new MealEstimateParseError('No estimate came back.');
  const searches = runs.flatMap((run) => run.searches ?? []);
  const priced = runs
    .map((run, index) => ({ run, index, kcal: estimateTotalKcal(run) }))
    .filter((r): r is { run: MealEstimate; index: number; kcal: number } => r.kcal !== null);
  if (runs.length === 1 || priced.length === 0) {
    return { ...runs[0]!, searches };
  }
  const mid = median(priced.map((r) => r.kcal));
  const chosen = priced.reduce((best, r) =>
    Math.abs(r.kcal - mid) < Math.abs(best.kcal - mid) ? r : best
  );
  const low = Math.min(...priced.map((r) => r.kcal));
  const high = Math.max(...priced.map((r) => r.kcal));
  const questions = [...chosen.run.questions];
  if (priced.length >= 2 && chosen.kcal > 0 && mid > 0 && (high - low) / mid > RUN_SPREAD_ASK) {
    const about = (kcal: number) => `About ${Math.round(kcal / 10) * 10} kcal`;
    const options: QuestionOption[] = [
      { label: about(chosen.kcal), effect: { kind: 'scale_all', factor: 1 } },
    ];
    for (const kcal of [low, high]) {
      const label = about(kcal);
      if (options.some((o) => o.label === label)) continue;
      options.push({ label, effect: { kind: 'scale_all', factor: kcal / chosen.kcal } });
    }
    if (options.length >= 2) {
      questions.unshift({
        id: 'runs-spread',
        ask: `The estimates ranged from ${Math.round(low)} to ${Math.round(high)} kcal. How big was it?`,
        options,
        allowOther: false,
      });
    }
  }
  return {
    ...chosen.run,
    questions: questions.slice(0, MAX_ESTIMATE_QUESTIONS),
    searches,
  };
}

/**
 * One estimator call through the Coach's model client: no registry tools, the
 * provider's web search when the request carries it, and the reply's text.
 * Shared by the three estimators, so a meal, a revision and a food description
 * cannot differ in how they search or in what they report back.
 */
async function runEstimatorTurn(
  connection: { apiKey: string; fetchImpl: FetchLike },
  req: MealEstimationRequest,
  callType: 'meal_estimate' | 'meal_revision' | 'food_estimate',
  signal?: AbortSignal
): Promise<{ text: string; refused: boolean; searches: WebSearchSummary[] }> {
  let text = '';
  const result = await runCoachTurn(
    {
      apiKey: connection.apiKey,
      model: apiKeyStore.getUtilityModel(),
      fetchImpl: connection.fetchImpl,
      callType,
    },
    {
      system: req.system,
      ...(req.systemContext ? { systemContext: req.systemContext } : {}),
      messages: req.messages as unknown as WireMessage[],
      tools: [],
      webSearch: req.webSearch ?? null,
    },
    {
      onToken: (chunk) => {
        text += chunk;
      },
      signal,
      // No registry tools in an estimator turn: the model answers in text. A
      // web search is the provider's own tool and never reaches this callback.
      executeTool: async () => ({ content: '' }),
      // A key that cannot search: this estimate already went through without
      // it; the latch keeps the next one (and the queue's drain) from paying
      // the refused request first.
      onWebSearchUnavailable: () => apiKeyStore.markWebSearchUnavailable(),
    }
  );
  return {
    text: text.length > 0 ? text : result.text,
    refused: result.stopReason === 'refusal',
    searches: webSearchesOf(result.toolCalls),
  };
}

// --- Revising a logged meal in plain English ---------------------------------
//
// Owner request, 2026-08-12: *"I should be able to use plain-text input to have
// AI edit a meal. I.e. 'Actually, that was cooked in olive oil not butter' and
// it then makes those changes."*
//
// The correction path was manual and item-shaped: open the meal, find the
// butter row, remove it, search the catalog for olive oil, add it, set its
// grams. Six interactions to state one fact. That is also the moment a
// correction is least likely to be made — you are remembering something about a
// meal you have already logged and moved on from.
//
// It reuses the estimator wholesale rather than growing a second pipeline: the
// model returns THE WHOLE REVISED ITEM LIST in the same JSON shape, so
// {@link parseMealEstimate} validates it, {@link groundMealEstimate} re-prices
// it against the catalog, and the review screen is the same editable table with
// the same guarantees. One schema, one parser, one review.
//
// **A revision is a proposal, exactly like an estimate.** Nothing is written
// until the user confirms it on the review screen — which matters more here
// than for a new meal, because this one REPLACES a record that already exists.

/** One row of the meal as the model is shown it. */
export type MealRevisionItem = {
  name: string;
  amount: number | null;
  unit: AmountUnit;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  /** The item's fiber, printed beside its macros so it rides back on an item
   *  the model was not asked to change (2026-09-23). The reply schema always
   *  asked for fiber and the request never showed it, so every correction
   *  re-estimated every item's fiber blind — and a Save wrote the guess over
   *  the only copy. Optional only so a caller with no fiber to give compiles;
   *  every builder in this app passes it. */
  fiber_g?: number | null;
  /** The item's stored micro snapshot, so sodium and caffeine can be shown to
   * the model and carried back on an item it was not asked to change. */
  micros?: JsonText | null;
  /** The parts of a composite dish (0058) — printed indented beneath it, so a
   *  correction to the pepperoni is a correction to a part the model can see. */
  components?: MealRevisionItem[];
  /** A count of pieces and their noun (0059) — a composite's, printed in the
   *  header's tail as `8 × slice`, or (2026-09-25) a plain item's, printed at
   *  the head of its figures as `2 × egg` — so a correction can move it and a
   *  correction about something else leaves it where it is. */
  pieces?: { name: string; count: number } | null;
};

/** The meal as it stands, the way the model is shown it. */
export type MealRevisionSubject = {
  name: string;
  items: MealRevisionItem[];
};

/**
 * A LOGGED meal's tree (0058) as the model is shown it — the one builder for
 * the Adjust screen (app/meal-revise.tsx) and the offline drain
 * (estimate-queue.ts), which each carried their own copy until 2026-09-23 and
 * had both left fiber out. One builder, so what a stored item carries into a
 * revision cannot differ by whether the phone was online when it was typed.
 *
 * A composite goes as a header with its parts and, where it has one, its count
 * of pieces (0059); a plain item goes with its own count where it has one
 * (2026-09-25), and never with a catalog SERVING count — a `serving_qty` with
 * no `piece_name` beside it is not a count of pieces. Parts never carry one.
 * Nothing about the units is restated (0047's rule).
 */
export function loggedToRevisionItems(tree: MealItemNode[]): MealRevisionItem[] {
  const plain = (i: MealItemWithServing): MealRevisionItem => ({
    name: i.name,
    amount: i.amount,
    unit: i.unit,
    kcal: i.kcal,
    protein_g: i.protein_g,
    carbs_g: i.carbs_g,
    fat_g: i.fat_g,
    fiber_g: i.fiber_g,
    micros: i.micros,
  });
  const pieces = (i: MealItemWithServing) =>
    i.serving_qty != null && i.piece_name != null
      ? { name: i.piece_name, count: i.serving_qty }
      : null;
  return tree.map((node) =>
    node.kind === 'composite'
      ? {
          ...plain(node.item),
          pieces: pieces(node.item),
          components: node.components.map(plain),
        }
      : { ...plain(node.item), pieces: pieces(node.item) }
  );
}

/**
 * The revision system prompt.
 *
 * Its whole job is restraint. The failure mode is not a bad number, it is a
 * model that re-estimates the entire meal because it was asked about one
 * ingredient — so the instruction to leave untouched items byte-identical is
 * stated first, stated twice, and is the reason the reply carries the full list
 * rather than a patch (a full list that must round-trip unchanged is checkable
 * on screen; a patch is not).
 */
export const MEAL_REVISION_SYSTEM_PROMPT = [
  'You revise an already-logged meal for a longevity-focused food logger, following one',
  'plain-English correction from the user.',
  '',
  'Rules:',
  '- Return the COMPLETE revised item list, not a patch.',
  '- Change ONLY what the correction implies. Every other item must come back with the same',
  '  name, amount, unit, macros, fiber and micros it went in with — do not re-estimate the meal.',
  '- An item\'s "unit" is "ml" for anything drunk and "g" for anything eaten. Keep the unit',
  '  each item arrived with unless the correction itself changes what the item is; never',
  '  restate a millilitre amount as grams.',
  '- A correction may remove an item, add one, rename one, or change its portion. Apply what',
  '  was actually said and nothing more.',
  '- An item shown with parts indented under it is ONE composite dish. Return it as one item',
  '  with those parts in "components" and NO macros of its own, unless the correction is that',
  '  it was never a composite. A correction to one part changes that part only.',
  '- Keep "pieces" as it arrived unless the correction itself changes the count.',
  '- When a swap changes the cooking fat, carry the portion across sensibly (the same amount',
  '  of oil as there was butter) unless the user gave an amount.',
  '- Keep per-item confidence honest: an item the user has just corrected is usually more',
  '  certain, not less; one you had to infer is "low".',
  '- "micros" are for the portion stated, not per 100. An item you add or re-estimate takes them',
  "  on an estimate's terms: sodium_mg and caffeine_mg where it plausibly carries them;",
  `  ${NOTABLE_MICRO_KEYS} only where the portion`,
  `  ${NOTABLE_SOURCE_BAR}; omitted where you would be guessing.`,
  '  Any other item keeps every key it was shown, scaled if its portion moved.',
  '- Use the notes field to say what you changed, in one short sentence.',
  '',
  'Questions (optional, and USUALLY ABSENT):',
  '- Only when the correction itself left something ambiguous that would change a figure, not',
  "  just a name (the meal's energy, caffeine or sodium by ~15%), and only what the person was",
  '  there for — never what happened in a kitchen they did not stand in.',
  '  An empty list is the norm.',
  '- At most 3, biggest change first, ONE decision each ("which kind and how many?" is',
  '  two), with 2-4 short, common answers, each carrying the EFFECT of choosing it:',
  '  {"scale_item": name, "factor": n} · {"set_amount": name, "amount": n} ·',
  '  {"remove_item": name} · {"add_item": {name, amount, unit, kcal, protein_g, carbs_g, fat_g,',
  '  micros}}',
  '- Name the most likely answer first; the items you return, micros included, must already',
  '  assume it.',
  '',
  'Respond with ONLY a JSON object, no prose, matching:',
  '{"title": string, "items": [{"name": string, "amount": number|null, "unit": "g"|"ml",',
  ' "kcal": number, "protein_g": number, "carbs_g": number, "fat_g": number,',
  ' "fiber_g": number|null, "micros": {<key>: number}|null,',
  ' "confidence": "high"|"medium"|"low",',
  ' "pieces": {"name": string, "count": number}|null,',
  ' "components": [{"name": string, "amount": number|null, "unit": "g"|"ml", "kcal": number,',
  '   "protein_g": number, "carbs_g": number, "fat_g": number, "fiber_g": number|null,',
  '   "micros": {<key>: number}|null}]|null}],',
  ' "notes": string|null,',
  ' "questions": [{"id": string, "ask": string, "allow_other": boolean,',
  '   "options": [{"label": string, "effect": <one of the four above>}]}]}',
].join('\n');

/** Build the revision request: the meal as it stands, then the correction. */
export function buildMealRevisionRequest(
  meal: MealRevisionSubject,
  instruction: string,
  options: EstimatorOptions = NO_ESTIMATOR_OPTIONS,
  /** The meal's photos as base64 JPEGs, oldest first — a whole-meal
   *  reassessment's (round 4, L3). Absent on a plain correction, whose request
   *  is then byte-identical to before. */
  images: readonly string[] = []
): MealEstimationRequest {
  const line = (item: MealRevisionItem, indent: string): string[] => {
    // EVERY micro the item records, by the key the model answers in (sodium
    // and caffeine keep the words they have always been printed in). Until
    // 2026-09-23 only those two were shown, because only those two were asked
    // for; the estimator now also returns the shortlist where a portion is a
    // notable source, and the restraint rule — an untouched item comes back
    // with the micros it went in with — can only hold for what the model is
    // shown. A key left off this line would be stripped by the first
    // correction to anything else in the meal.
    const micros = parseMicros(item.micros);
    const parts = [
      // The stored unit, printed as it stands. The model is shown the meal in
      // the units it was logged in, which is the only way "leave it byte-
      // identical" can mean anything for a drink.
      item.amount === null ? null : `${Math.round(item.amount)} ${item.unit}`,
      item.kcal === null ? null : `${Math.round(item.kcal)} kcal`,
      item.protein_g === null ? null : `P ${Math.round(item.protein_g)}`,
      item.carbs_g === null ? null : `C ${Math.round(item.carbs_g)}`,
      item.fat_g === null ? null : `F ${Math.round(item.fat_g)}`,
      // Fiber to one decimal (2026-09-23): the reply schema asks for it, so an
      // item shown without it came back with the model's fresh guess, and Save
      // wrote that over the logged figure. A recorded 0 prints — "measured
      // none" is a figure to hand back — and an unrecorded one does not.
      item.fiber_g == null ? null : `fiber ${Math.round(item.fiber_g * 10) / 10} g`,
      micros.sodium_mg == null ? null : `sodium ${Math.round(micros.sodium_mg)} mg`,
      micros.caffeine_mg == null ? null : `caffeine ${Math.round(micros.caffeine_mg)} mg`,
      ...MICROS.filter((m) => m.key !== 'sodium_mg' && m.key !== 'caffeine_mg').map((m) => {
        const value = micros[m.key];
        if (value == null) return null;
        // One decimal more than the screen shows, so a 0.4 mcg B12 is not
        // printed as a 0 the model would faithfully hand back.
        const rounded = Math.round(value * 10 ** (m.decimals + 1)) / 10 ** (m.decimals + 1);
        return `${m.key} ${rounded}`;
      }),
    ].filter(Boolean);
    // A composite header carries no numbers of its own (0058): it says how many
    // parts it has, and the parts are printed beneath it. "no numbers recorded"
    // would be a lie about a dish that is fully priced by its components.
    //
    // The one COUNT the model is ever shown is a count of PIECES (0059) — a
    // header's, and since 2026-09-25 a plain item's (`2 × egg, 100 g, …`) —
    // printed through `countLabel`, the shape of the model's own `pieces` JSON.
    // The screens print the same count as `8 slices` / `2 eggs` (`piecesLabel`,
    // 2026-09-23): the owner reads those, the model reads this. A catalog
    // item's SERVING count is deliberately NOT printed — the row shows
    // `57 g, 104 kcal, …` as it always has — so `2 × 3 slices` never sits beside
    // `8 × slice` and there is no vocabulary to confuse.
    const components = item.components ?? [];
    const count = item.pieces ? countLabel(item.pieces.count, item.pieces.name) : null;
    const lead = count ? `${count}, ` : '';
    const tail =
      components.length > 0
        ? ` — ${lead}${components.length} parts`
        : parts.length > 0
          ? ` — ${lead}${parts.join(', ')}`
          : // An unpriced item says so in words. A blank tail would read as
            // zero, and the model would return zeros for it.
            ` — ${lead}no numbers recorded`;
    return [
      `${indent}- ${item.name}${tail}`,
      ...components.flatMap((part) => line(part, `${indent}  `)),
    ];
  };
  const rows = meal.items.flatMap((item) => line(item, ''));
  const text = [
    `Logged meal: ${meal.name}`,
    'Items as they stand:',
    ...rows,
    '',
    `Correction from the user: ${instruction}`,
  ].join('\n');
  return {
    system: MEAL_REVISION_SYSTEM_PROMPT,
    messages: [
      {
        role: 'user',
        content: [
          // Images before the text, as the vision docs recommend.
          ...images.map(
            (data): VisionImageBlock => ({
              type: 'image',
              source: { type: 'base64', media_type: 'image/jpeg', data },
            })
          ),
          { type: 'text', text },
        ],
      },
    ],
    ...estimatorContext(options),
  };
}

/** At most this many photos ride one reassessment: the newest, the new one last. */
export const REASSESS_MAX_PHOTOS = 4;

/**
 * The "correction" a whole-meal reassessment sends (round 4, L3; the owner:
 * "a photo or description reassesses the WHOLE meal from all its photos and
 * current items, and shows what changed before saving"). It rides the
 * revision prompt's user turn, so the prompt and its ceiling do not move.
 */
export function reassessInstruction(input: {
  description: string | null;
  photos: number;
  newPhoto: boolean;
}): string {
  const lines: string[] = [];
  if (input.photos > 0) {
    lines.push(
      input.newPhoto
        ? `${input.photos} photo${input.photos === 1 ? '' : 's'} of this meal are attached; the last one is new and shows more of what was eaten.`
        : `${input.photos} photo${input.photos === 1 ? '' : 's'} of this meal are attached.`
    );
  }
  const words = (input.description ?? '').trim();
  if (words !== '') lines.push(`Also eaten, in the user's words: ${words}`);
  lines.push(
    'Reassess the WHOLE meal from every photo and the items as they stand: add what is new, ' +
      'adjust what the new evidence changes, keep what it does not, and give a title for the ' +
      'whole meal.'
  );
  return lines.join(' ');
}

/**
 * Reassess a logged meal as a whole (round 4, L3): its photos, its items as
 * they stand, plus a new photo and/or words. One turn through the revision
 * path (`meal_revision`), so it parses, grounds and reviews exactly as a
 * correction does. NOT written: the caller shows what changed and saves on
 * his tap.
 */
export async function reassessMeal(
  meal: MealRevisionSubject,
  input: { photos: readonly string[]; newPhoto: string | null; description: string | null },
  signal?: AbortSignal
): Promise<MealEstimate> {
  const apiKey = apiKeyStore.get();
  const fetchImpl = loadStreamingFetch();
  if (!apiKey || !fetchImpl) throw new MealEstimationUnavailableError();
  const images = [
    ...input.photos.slice(-(REASSESS_MAX_PHOTOS - (input.newPhoto ? 1 : 0))),
    ...(input.newPhoto ? [input.newPhoto] : []),
  ];
  const req = buildMealRevisionRequest(
    meal,
    reassessInstruction({
      description: input.description,
      photos: images.length,
      newPhoto: input.newPhoto !== null,
    }),
    currentEstimatorOptions(),
    images
  );
  const turn = await runEstimatorTurn({ apiKey, fetchImpl }, req, 'meal_revision', signal);
  if (turn.refused) {
    throw new MealEstimateRefusedError('The model declined to reassess this meal.');
  }
  return { ...parseMealEstimate(turn.text), searches: turn.searches };
}

/**
 * Apply a plain-English correction to a logged meal — one turn through the
 * Coach's model client, no tools. Throws
 * {@link MealEstimationUnavailableError} when no key is set or the streaming
 * fetch is absent. The result is NOT written: the caller grounds it and lands
 * it in an editable review the user must confirm.
 */
export async function reviseMeal(
  meal: MealRevisionSubject,
  instruction: string,
  signal?: AbortSignal
): Promise<MealEstimate> {
  const apiKey = apiKeyStore.get();
  const fetchImpl = loadStreamingFetch();
  if (!apiKey || !fetchImpl) throw new MealEstimationUnavailableError();

  const req = buildMealRevisionRequest(meal, instruction, currentEstimatorOptions());
  const turn = await runEstimatorTurn({ apiKey, fetchImpl }, req, 'meal_revision', signal);
  if (turn.refused) {
    throw new MealEstimateRefusedError('The model declined to revise this meal.');
  }
  return { ...parseMealEstimate(turn.text), searches: turn.searches };
}

// --- Describing a CATALOG ENTRY in plain English (C2) -------------------------
//
// Owner, backlog C2: *"Describe a food in words and AI fills the catalog
// entry's macros — yes."*
//
// This is a different job from estimating a meal, and it gets its own small
// prompt rather than a branch inside the estimator's:
//
//   * a MEAL is a list of portions eaten now; a catalog ENTRY is one food,
//     priced PER 100 of its basis, kept for life and re-used at any portion;
//   * the estimator's reply shape is a list of items with per-portion macros and
//     per-item confidence — none of which a `foods` row has a column for;
//   * every word the two prompts do not share is a word the other one pays for
//     on every call. The meal prompt is the expensive one (it rides a photo);
//     this one is a few hundred tokens of text.
//
// **Nothing here writes.** The reply is rendered into app/food-new.tsx's own
// fields for review and is saved only when the owner taps Save — at which point
// the row is stamped `source: 'ai'`, so an inferred number never wears the face
// of one he typed (the 0034 rule, one screen over).

/** One catalog entry as the model proposes it — the `foods` column names, so the
 *  screen's mapping is a rename-free assignment. Every figure may be null:
 *  "not recorded" is a state this catalog already draws, and a blank field is
 *  what it looks like. */
export type FoodEntryEstimate = {
  name: string;
  brand: string | null;
  /** What the food is measured in (0047). `'g'` unless the model said `ml`. */
  basis: AmountUnit;
  serving_name: string | null;
  /** The named serving's size, in `basis`. Pair-or-none with `serving_name`. */
  serving_amount: number | null;
  kcal_100g: number | null;
  protein_g_100g: number | null;
  carbs_g_100g: number | null;
  fat_g_100g: number | null;
  fiber_g_100g: number | null;
  /**
   * Per-100-of-basis micros, or null when the model recorded none: sodium and
   * caffeine where the food plausibly carries them, and — since 2026-09-25, the
   * owner's "yes, same rule as the estimator" — the rest of the shortlist only
   * where a serving is a notable source ({@link NOTABLE_MICRO_KEYS},
   * {@link NOTABLE_SOURCE_BAR}). Through the one vocabulary filter
   * (`coerceMicros`), so an invented key never reaches the row.
   */
  micros: JsonText | null;
  /** The web searches behind this entry, for the "Searched" line; never saved. */
  searches?: WebSearchSummary[];
};

/**
 * The food-entry system prompt. Short on purpose — the model is filling one
 * row, and the three things it has to get right are stated as rules rather than
 * implied by the schema: **per 100 of the basis** (not per serving), **ml only
 * for a drink**, and **null rather than a guess**.
 *
 * The bounds are in the prompt as well as in the parser because a reply that
 * trips a CHECK is a field the user has to notice is missing; the schema limits
 * (a macro ≤ 100 g per 100, kcal ≤ 950) are cheap to state and they are the two
 * the model would otherwise break by pricing a serving instead of a hundred.
 *
 * **The shortlist, 2026-09-25.** Asked *"when you create a food by describing
 * it, should the AI also fill the other micros where the food is a notable
 * source?"*, the owner said *"yes, same rule as the estimator"*. So the micros
 * bullet reads the estimator's own two constants — the keys past sodium and
 * caffeine, and the 10% bar — rather than restating them: a key added to the
 * vocabulary is asked for here and there at once. The bar is judged per
 * SERVING (the FDA's "good source" line is per serving), while the figure
 * given is per 100, like every other figure on the row. Paid inside the 500
 * ceiling (db/coach-eval.test.mjs), which was not raised: 469 → 468.
 *
 *   +48  the shortlist and the bar
 *   −33  the sodium/caffeine bullet rewritten in the estimator's shape: its
 *        two lists become the estimator's examples plus energy drinks and
 *        canned food ("cured" and "processed" are salted, "matcha" is tea);
 *        "in milligrams … under micros" is "micros are PER 100 too", the keys
 *        naming their own units; and "and they are not the same claim" goes —
 *        the two definitions before it ARE the rule, the estimator's own trim
 *        of 2026-09-23
 *   −8   `{<key>: number}` on the schema line, the keys named once
 *   −7   the drinks list, eight examples to four (the estimator's trim of C4)
 */
export const FOOD_ENTRY_SYSTEM_PROMPT = [
  'You fill in ONE catalog entry for a longevity-focused food logger, from a plain-English',
  'description of a single food. Be calibrated, never confident beyond the evidence.',
  '',
  'Rules:',
  '- One food, never a meal. Name it the way a label would ("Rotisserie chicken thigh, skin',
  '  on"); "brand" only for a branded product, else null.',
  '- "basis" is what the food is MEASURED IN: "ml" for anything DRUNK — coffee, juice, beer,',
  '  milk, a smoothie — and "g" for everything eaten.',
  '- Give a household serving when one is natural ("1 thigh", "1 can"): "serving_name" plus',
  '  "serving_amount" in the basis. Both null when nothing natural exists.',
  '- Every macro figure is PER 100 of the basis, never per serving. A macro cannot exceed 100',
  '  and kcal cannot exceed 950 — if yours do, you have priced a serving by mistake.',
  '- "micros" are PER 100 too: sodium_mg and caffeine_mg where the food plausibly carries them',
  '  (salted, canned or restaurant-made; coffee, tea, cola, energy drinks, dark chocolate);',
  `  ${NOTABLE_MICRO_KEYS} only where a serving`,
  `  ${NOTABLE_SOURCE_BAR}. OMIT the key when you would be guessing — absent means`,
  '  "not recorded", 0 means "measured none".',
  '- Use null for any figure you cannot estimate: a blank is honest, an invented number is not.',
  '',
  'Respond with ONLY a JSON object, no prose, matching:',
  '{"name": string, "brand": string|null, "basis": "g"|"ml",',
  ' "serving_name": string|null, "serving_amount": number|null,',
  ' "kcal_100": number|null, "protein_g_100": number|null, "carbs_g_100": number|null,',
  ' "fat_g_100": number|null, "fiber_g_100": number|null,',
  ' "micros": {<key>: number}|null}',
].join('\n');

/** Build the food-entry request: the system prompt above, and the description. */
export function buildFoodEntryRequest(
  description: string,
  options: EstimatorOptions = NO_ESTIMATOR_OPTIONS
): MealEstimationRequest {
  return {
    system: FOOD_ENTRY_SYSTEM_PROMPT,
    messages: [
      { role: 'user', content: [{ type: 'text', text: `Describe this food: ${description}` }] },
    ],
    ...estimatorContext(options),
  };
}

/** A per-100 figure the schema will accept, or null. **Out of range is dropped,
 *  not clamped**: a clamp invents a number the model never gave and hides that
 *  it was wrong, while a blank is this form's own word for "not recorded" and is
 *  one tap from corrected. */
function per100(value: unknown, max: number): number | null {
  const n = num(value);
  return n !== null && n <= max ? n : null;
}

/**
 * Parse and validate the model's reply into a {@link FoodEntryEstimate}. Never
 * trusts the model's shape: unknown fields are dropped, out-of-range figures
 * become null (see {@link per100}), an unknown basis falls back to `'g'` — the
 * same permissive default `parseMealEstimate` takes, for the same reason: a food
 * nobody called a drink is a solid, and a mis-defaulted unit is visible and
 * fixable on the form the reply lands in.
 *
 * A reply with no usable NAME throws, because a nameless catalog row is not a
 * thing the user can be asked to review — it is a blank form with the typing
 * already done wrong.
 *
 * Tolerant of ```json fences and stray prose, like the meal parser.
 */
export function parseFoodEntry(replyText: string): FoodEntryEstimate {
  const start = replyText.indexOf('{');
  const end = replyText.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('Food entry reply contained no JSON object.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(replyText.slice(start, end + 1));
  } catch {
    throw new Error('Food entry reply was not valid JSON.');
  }
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('Food entry reply was not a JSON object.');
  }
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (name === '') throw new Error('Food entry reply had no usable name.');

  const brand = typeof obj.brand === 'string' && obj.brand.trim() !== '' ? obj.brand.trim() : null;
  const servingName =
    typeof obj.serving_name === 'string' && obj.serving_name.trim() !== ''
      ? obj.serving_name.trim()
      : null;
  // A serving is pair-or-none in the schema, so it is pair-or-none here: a name
  // with no size is unusable and a size with no name is meaningless, and either
  // half alone would trip the table CHECK on save. The ceiling matches the one
  // the portion editors already enforce — 5,000 of anything is not a serving.
  const rawAmount = num(obj.serving_amount);
  const servingAmount = rawAmount !== null && rawAmount > 0 && rawAmount <= 5000 ? rawAmount : null;
  const paired = servingName !== null && servingAmount !== null;

  return {
    name,
    brand,
    basis: amountUnit(obj.basis),
    serving_name: paired ? servingName : null,
    serving_amount: paired ? servingAmount : null,
    kcal_100g: per100(obj.kcal_100, 950),
    protein_g_100g: per100(obj.protein_g_100, 100),
    carbs_g_100g: per100(obj.carbs_g_100, 100),
    fat_g_100g: per100(obj.fat_g_100, 100),
    fiber_g_100g: per100(obj.fiber_g_100, 100),
    // The same vocabulary filter the meal path uses: an invented key or a
    // non-number is dropped, and a food that returned nothing usable stores NULL
    // rather than an empty object.
    micros: serializeMicros(coerceMicros(obj.micros)),
  };
}

/**
 * Describe a food in words and get one catalog entry back — one turn through
 * the Coach's model client, no tools, no image. Throws
 * {@link MealEstimationUnavailableError} when no key is set or the streaming
 * fetch is absent (pre-rebuild), which the caller renders as the honest
 * needs-a-connection state rather than a broken form.
 *
 * **Writes nothing.** The caller renders the result into its own fields and the
 * row is created only when the user saves it.
 */
export async function estimateFoodEntry(
  description: string,
  signal?: AbortSignal
): Promise<FoodEntryEstimate> {
  const apiKey = apiKeyStore.get();
  const fetchImpl = loadStreamingFetch();
  if (!apiKey || !fetchImpl) throw new MealEstimationUnavailableError();

  const req = buildFoodEntryRequest(description, currentEstimatorOptions());
  const turn = await runEstimatorTurn({ apiKey, fetchImpl }, req, 'food_estimate', signal);
  if (turn.refused) {
    throw new MealEstimateRefusedError('The model declined to describe this food.');
  }
  return { ...parseFoodEntry(turn.text), searches: turn.searches };
}

/**
 * A catalog match confident enough to re-price from. A generic single-token
 * name ("rice", "chicken", "egg") is deliberately NOT confident — the top
 * substring hit for it is alphabetical noise ("rice" → "Rice cakes"), and
 * silently swapping the model's chicken-breast macros for rice-cake macros
 * would make the estimate worse while the review screen shows the same name and
 * confidence. So we ground only on an exact name match, or a multi-token name
 * that is the food's leading phrase ("chicken breast" → "Chicken breast,
 * cooked"). Everything else keeps the model's own numbers.
 */
function isConfidentMatch(itemNorm: string, foodNorm: string): boolean {
  if (foodNorm === itemNorm) return true;
  const tokens = itemNorm.split(' ').filter(Boolean);
  if (tokens.length < 2) return false;
  return foodNorm.startsWith(`${itemNorm} `) || foodNorm.startsWith(`${itemNorm},`);
}

/**
 * Ground an estimate against the on-device catalog: for a CONFIDENT name match
 * to a food with complete macros AND THE SAME UNIT, RE-PRICE the whole item from
 * that food's per-100 values at the estimated amount (setting foodId), so a
 * "Chicken breast" estimate inherits the seeded food's real macros. Everything
 * else — an ambiguous name, no match, a unit mismatch, or a match with
 * incomplete macros — keeps the model's own numbers verbatim, so grounding never
 * produces a half-catalog, half-model item. Confidence is untouched (portion uncertainty remains); the
 * review screen is the safety net for a wrong portion. Pure over the Database
 * interface, so it's headless-testable.
 */
export function groundMealEstimate(db: Database, estimate: MealEstimate): MealEstimate {
  const priceOne = <T extends MealEstimateItem | MealEstimateComponent>(item: T): T => {
    if (item.amount == null || item.amount <= 0) return item;
    const match: FoodRow | undefined = searchFoods(db, item.name, 1)[0];
    if (!match || !isConfidentMatch(normalizeFoodName(item.name), match.name_norm)) return item;
    // The UNITS have to agree, not just the name. Re-pricing a 250 ml coffee
    // from a per-100-g food would multiply a volume by a mass's macros and show
    // the result under the same name and confidence — the exact silent-worsening
    // this function's name rule exists to prevent, one axis over. A mismatch
    // keeps the model's own numbers, which are at least self-consistent.
    if (match.basis !== item.unit) return item;
    // Only ground when the food carries every macro — a partial food would
    // leave the item's kcal contradicting its (kept-from-model) macros.
    if (
      match.kcal_100g == null ||
      match.protein_g_100g == null ||
      match.carbs_g_100g == null ||
      match.fat_g_100g == null
    ) {
      return item;
    }
    const priced = itemForPortion(match, { amount: item.amount });
    return {
      ...item,
      kcal: priced.kcal ?? item.kcal,
      protein_g: priced.protein_g ?? item.protein_g,
      carbs_g: priced.carbs_g ?? item.carbs_g,
      fat_g: priced.fat_g ?? item.fat_g,
      // Fiber may be genuinely absent on the food; keep the model's when so.
      fiber_g: priced.fiber_g ?? item.fiber_g,
      // Carry the food's per-portion micros too, so a grounded item is as
      // complete as one added by hand (servings.ts) — merged KEY BY KEY
      // (2026-09-23): every key the food records wins, and the model's own fill
      // the keys it does not. A food with no micros row therefore leaves the
      // model's sodium/caffeine standing, as before; a food that records iron
      // no longer erases the model's caffeine for it (0016 predates the
      // caffeine key; 0063 filled it on the five seed rows that carry
      // caffeine, and every other seed row is still silent on it). Macros stay
      // whole-or-nothing above — they carry arithmetic between them, micros do
      // not. See `mergeMicros`.
      micros: serializeMicros(mergeMicros(parseMicros(priced.micros), parseMicros(item.micros))),
      foodId: match.id,
    };
  };
  const items = estimate.items.map((item) => {
    // A COMPOSITE HEADER IS NEVER PRICED (0058). The seed catalog holds
    // whole-dish archetypes — 'Pizza, cheese slice', 'Cheeseburger, fast food',
    // 'Chicken burrito' — each one leading phrase away from what a model
    // actually writes, so grounding a header would re-price the dish into
    // numbers that contradict the parts drawn beneath it. The parts ARE
    // grounded: a single-token name ("cheese", "crust") fails isConfidentMatch
    // by design and keeps the model's numbers, which is the correct outcome.
    if (isCompositeEstimateItem(item)) {
      return { ...item, components: (item.components ?? []).map(priceOne) };
    }
    return priceOne(item);
  });
  return { ...estimate, items };
}
