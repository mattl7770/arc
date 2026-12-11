/**
 * The per-turn "Current state" block — a deterministic, on-device synthesis of
 * where the user is right now, injected into every Coach turn as the second
 * system block, outside the 1-hour cached prefix (model-client.ts
 * buildMessagesRequest).
 *
 * This exists so the model never starts a turn blind: readiness, status, mission
 * progress, running experiments, unit preferences, and the daily brief are all
 * already computed for the UI by pure functions — this composes them into a
 * few lines of prompt text. It PERCEIVES and GROUNDS only; it never decides.
 * What to do about a caution morning, a ready experiment, or a protein dip is
 * the model's judgment call, made with these facts plus its tools
 * (docs/coach-intelligence-review.md §4, "Where the intelligence lives").
 *
 * Pure over the {@link Database} interface — headless-tested in
 * db/turn-context.test.mjs. Every number here is arithmetic from the same
 * derivations the app renders (deriveReadiness, generateDailyBrief,
 * listMission, activeExperiments), so the Coach and the screens can never
 * disagree about the facts.
 */
import type { Database } from '@/lib/db/database';
import { shiftISODate, todayISODate } from '@/lib/db/date';
import { recentDeclines } from '@/lib/db/repositories/ai-chat';
import { countActiveMemories, listMemories } from '@/lib/db/repositories/coach-memory';
import { arrivedAtHome, currentTrip, recentTimezoneChange } from '@/lib/db/repositories/day-meta';
import { consolidatedOpenList } from '@/lib/db/repositories/grocery';
import { activeExperiments } from '@/lib/db/repositories/experiments';
import { homeTopFor } from '@/lib/db/repositories/day-plan';
import { listMission } from '@/lib/db/repositories/mission';
import { dayAlcohol } from '@/lib/db/repositories/nutrition';
import {
  openStatuses,
  scheduledStatuses,
  statusDayNumber,
  statusesIn,
} from '@/lib/db/repositories/statuses';
import { screenTimeOn } from '@/lib/db/repositories/screen-time';
import {
  getCaffeineCutoff,
  getGoalDirection,
  getOrCreateUser,
  getPreferences,
} from '@/lib/db/repositories/user';
import { pickDailyMetric } from '@/lib/db/repositories/wearables';
import type { HomeTop } from '@/lib/home/day-plan';
import { deriveReadiness } from '@/lib/home/readiness';
import { snoozedItems } from '@/lib/home/snooze-store';
import { type DayAlcohol, drinksPhrase } from '@/lib/nutrition/drinks';
import { formatHm } from '@/lib/screen-time/entry';
import { formatUtcOffset, isActionableShift, offsetShift } from '@/lib/timezone/classify';
import { awayDayNumber } from '@/lib/timezone/trips';

import { generateDailyBrief } from './insights';
import { activeUsagePolicy } from './usage-policy';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * How many open grocery lines the block will name before it gives up and points
 * at the tool. Self-limiting on purpose: this line is UNCACHED, so it is billed
 * at full rate on every request of every turn, and a 200-item shop must never
 * become a permanent tax on questions about sleep.
 */
const GROCERY_PROMPT_LIMIT = 30;

/** The weekday name of a YYYY-MM-DD, parsed componentwise (never UTC-shifted). */
function weekdayOf(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return WEEKDAYS[new Date(y, m - 1, d).getDay()] ?? '';
}

/** Whole years between a YYYY-MM-DD birth date and today; null when unset. */
export function ageOn(dateOfBirth: string | null, today: string): number | null {
  if (!dateOfBirth || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) return null;
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  let age = ty - by;
  if (tm < bm || (tm === bm && td < bd)) age -= 1;
  return age >= 0 && age < 150 ? age : null;
}

/**
 * Build the dynamic system block for one turn. Formatting is deliberately
 * plain "Label: fact" lines — stable to test, cheap in tokens, and unambiguous
 * to the model.
 */
export function buildTurnContext(
  db: Database,
  now: Date = new Date(),
  options: {
    region?: string | null;
    /** The calendar section (src/lib/calendar/context.ts `calendarBlockFor`), or null. */
    calendar?: string | null;
  } = {}
): string {
  const today = todayISODate(now);
  const lines: string[] = [`Current date: ${today} (${weekdayOf(today)})`];

  // --- Region (2026-10-21, item 91): the country from the phone's own time
  // zone and region settings (src/lib/ai/region.ts `regionLine`), so a menu
  // item, a brand or a "what's open" question is answered for where the user
  // is. Passed IN rather than read here: this module stays pure and its tests
  // stay deterministic. Absent when the caller has none (the unattended pass,
  // a phone whose settings say nothing).
  if (options.region) lines.push(options.region);

  // --- Who (profile + units) — so age/sex-dependent reasoning and every cited
  // unit are right from the first token.
  const user = getOrCreateUser(db);
  const units = getPreferences(db).units;
  const age = ageOn(user.date_of_birth, today);
  const who: string[] = [];
  if (user.biological_sex) who.push(user.biological_sex);
  if (age !== null) who.push(`${age}y`);
  // The goal direction rides this line rather than taking one of its own: it is
  // the same kind of fact (who the user is and how their numbers are to be
  // read), and a whole line for one word is a permanent uncached tax.
  //
  // Printed at its DEFAULT too, unlike Status and Timezone below. Those are
  // events — absent means nothing happened. This is a dial that always has a
  // position, and `maintain` withheld is indistinguishable from `maintain`
  // never asked about, which is exactly the blind spot the coverage manifest
  // exists to close. It is what Home's nutrition pillar grades against
  // (home/readiness.ts `kcalLevel`), so a model reasoning about a 600 kcal
  // surplus without it is guessing at whether that is the plan or the problem.
  //
  // His caffeine cut-off before training (item 72) rides here too, but only
  // when it is ON. Unlike the goal it is not a dial that always has a position:
  // it is a rule he states, so its absence is the honest default and costs
  // nothing. Without it a model asked about a pre-workout coffee could not know
  // he has a rule — which the app itself reminds him of on every food save.
  const cutoff = getCaffeineCutoff(db);
  lines.push(
    `User: ${who.length > 0 ? who.join(', ') : 'profile not filled in'} · units: ` +
      `weight ${units.weight}, volume ${units.volume}, length ${units.length}` +
      ` · goal: ${getGoalDirection(db)}` +
      (cutoff.enabled ? ` · own rule: no caffeine within ${cutoff.hours} h before training` : '')
  );

  // --- Readiness, derived HERE rather than at its own line below, because the
  // status line one paragraph down has to say how many days it excluded. Only
  // the derivation moves; the lines stay in their order.
  const readiness = deriveReadiness(db, today);

  // --- Status (0061) — printed ONLY when there is one, the Timezone line's
  // economy rather than the `Mode: Normal` the retired system printed on every
  // turn forever.
  //
  // THE FACT, AND NOTHING ELSE. There is no heroFocus here and no tone
  // guidance, because a status has neither: it says what the user told ARC, and
  // what today should become is this turn's own work. That is the whole point
  // of the retirement — `Mode: Sick — Recover: sleep, fluids, rest.` was a
  // sentence a table wrote, handed to the model as if it were an observation.
  //
  // Two clauses the model cannot infer and would otherwise get wrong ride
  // along, and both are about ARC's own arithmetic rather than about the user:
  // which skips stopped counting, and which days stopped voting on what normal
  // looks like. Without the second, a model reads a flat HRV trend across a
  // fortnight of flu and explains it with something that is not true.
  const open = openStatuses(db, today);
  if (open.length > 0) {
    const described = open.map((row) => {
      const day = statusDayNumber(row, today);
      const age = day <= 1 ? 'since today' : `day ${day}`;
      const span = row.end_date === null ? 'open-ended' : `through ${row.end_date}`;
      const by = row.source === 'user' ? 'set by you' : 'set by me';
      // Named only when it is NOT the default, so the ordinary case costs
      // nothing and the exception is the thing that stands out.
      const counts = row.excuses === 1 ? '' : ', skips still count';
      return `${row.label} — ${age}, ${span} (${by}${counts})`;
    });
    let line =
      `Status: ${described.join(' · ')}. ` +
      'Status days leave the readiness baselines; their skips are excused unless marked.';
    if (readiness.excludedStatusDays > 0) {
      line += ` Baselines exclude ${readiness.excludedStatusDays} status day${
        readiness.excludedStatusDays === 1 ? '' : 's'
      }.`;
    }
    // The escalation. Once the baselines have starved, "excluded" is no longer
    // the honest word for what happened to Recovery.
    if (readiness.recoveryPausedByStatus) line += ' No recovery verdict until it ends.';
    lines.push(line);
  }
  // THE REVERT CUE, and the reason ending a status is worth a line at all: a
  // status the Coach bounded with update_protocol leaves a protocol version
  // behind, and nothing but this sentence tells it the window has closed.
  //
  // Printed whether or not another status is still open (2026-09-23). It sat
  // in the `else` of the block above until then, so ending Sick on day 3 of a
  // trip told the Coach nothing the next morning: the cue is about the status
  // that ENDED, and another one running has no bearing on it. Its own line, so
  // the open line above still reads as the whole of what is on.
  //
  // One exclusion, by label: a status that ended yesterday and is running
  // again today (a relapse, or a second tap after the ×). "Put back what it
  // took out" would contradict the open line naming it.
  const yesterday = shiftISODate(today, -1);
  const openLabels = new Set(open.map((row) => row.label));
  const justEnded = [
    ...new Set(
      statusesIn(db, yesterday, yesterday)
        .filter((row) => row.end_date === yesterday && !openLabels.has(row.label))
        .map((row) => row.label)
    ),
  ];
  if (justEnded.length > 0) {
    lines.push(`Status: ${justEnded.join(' and ')} ended yesterday — put back what it took out.`);
  }
  // A status the Coach scheduled ahead ("I fly out Monday"). Costs nothing on
  // every other day, and without it a later session cannot see its own booking.
  const ahead = scheduledStatuses(db, today);
  if (ahead.length > 0) {
    lines.push(
      `Scheduled: ${ahead
        .map((r) => `${r.label} from ${r.start_date}${r.end_date ? ` through ${r.end_date}` : ''}`)
        .join(' · ')}.`
    );
  }

  // --- Alcohol (items 61/80, 2026-10-21) — Night out's drinks, or any item
  // that recorded ethanol, on yesterday and today. Printed only on a day that
  // has some, so it costs nothing on most turns; uncached, like everything in
  // this block, so the cached prefix and its ceilings do not move.
  //
  // THE FACT, in the status line's register: the count, the grams, the day.
  // Yesterday's is labelled "last night" because that is the reading the
  // owner asked for — what this morning's HRV and resting heart rate sit
  // beside. Nothing here says what it means for today; readiness grades
  // exactly as it would without it, and the call is the model's.
  const alcohol: string[] = [];
  const drinksOn = (fact: DayAlcohol | null, when: string, date: string): void => {
    if (fact === null) return;
    alcohol.push(
      `${drinksPhrase(fact.drinks).replace('drink', 'standard drink')} ` +
        `(${Math.round(fact.grams)} g ethanol) ${when}, ${date}`
    );
  };
  drinksOn(readiness.alcoholLastNight, 'last night', yesterday);
  drinksOn(dayAlcohol(db, today), 'today', today);
  if (alcohol.length > 0) {
    lines.push(`Alcohol: ${alcohol.join(' · ')} — logged as meals, in each day's kcal and carbs.`);
  }

  // --- Timezone (D4) — ONE line, and only when there is something to say.
  //
  // The model is handed the FACT and nothing else: no "if jet lag then
  // melatonin" ladder, no prescribed change to training load. It sees the
  // readiness pillars right beside this, and it knows what a 9-hour eastbound
  // shift does to a circadian rhythm better than anything ARC could hardcode
  // (the standing rule at the top of this file — it perceives, it never
  // decides). The one clause ARC must add is the baseline note: without it the
  // model reads a flat HRV trend across a trip and explains it with something
  // that is not true.
  //
  // Costs ~20 uncached tokens on the days it appears and zero on every other
  // day, which is most of them. It self-limits twice over: the horizon is
  // TIMEZONE_COACH_HORIZON_DAYS (jet lag's practical span is about a day per
  // hour of shift; past that it is noise on every turn forever), and the fact
  // stays in the record either way, reachable by tools.
  //
  // Two shapes, and NEVER both (0060). A SEAM day prints the shipped line
  // below. An AWAY day — a day strictly inside a derived trip — prints the trip
  // instead, and does so even inside the shipped five-day tail, because it
  // carries the seam fact itself ("left 2026-09-12, 9h east") and the tail would
  // add nothing it does not already say. The tail prints only once the trip has
  // CLOSED. `currentTrip` returns null on a seam day by construction, so the
  // precedence is the data's rather than a rule laid over it.
  //
  // Why the away line may outlast the 5-day horizon: that horizon exists because
  // a SEAM is an event whose relevance decays. An away day is a STANDING STATE —
  // the readiness pillars on this same turn are graded against home days, and a
  // model not told that reads a fortnight of `caution` as a fact about the user,
  // which is the exact misreading the seam line's baseline clause exists to
  // prevent. It also changes every day (day 4 → day 5), so it is not the same
  // sentence re-sent, and it stops the day the trip closes — at 21 days at the
  // outside (TRIP_SETTLE_DAYS), or the day after a Traveling window ends.
  const trip = currentTrip(db, today);
  const tz = trip === null ? recentTimezoneChange(db, today) : null;
  if (trip) {
    lines.push(
      `Timezone: ${formatUtcOffset(trip.offsetMin)} — day ${awayDayNumber(trip, today)} away from ` +
        `${formatUtcOffset(trip.homeOffsetMin)} (left ${trip.startedOn}, ` +
        `${offsetShift(trip.homeOffsetMin, trip.offsetMin)}); ` +
        'readiness baseline is home days only'
    );
  } else if (tz) {
    const when = tz.to_local_date === today ? 'today' : tz.to_local_date;
    // Round 4: a shift under three hours is noted only (T3), so no baseline
    // clause; a landing at a home he named is said so (T4), because no trip
    // follows it and the model should not expect one.
    const actionable = isActionableShift(tz.from_offset_min, tz.to_offset_min);
    lines.push(
      `Timezone: ${formatUtcOffset(tz.to_offset_min)} — changed ${when} from ` +
        `${formatUtcOffset(tz.from_offset_min)} (${offsetShift(tz.from_offset_min, tz.to_offset_min)})` +
        (arrivedAtHome(db, tz) ? ', arriving at home' : '') +
        (actionable && (tz.to_local_date === today || tz.from_local_date === today)
          ? "; this day's readings are excluded from baselines"
          : '')
    );
  }

  // --- Readiness — the same derivation Home renders, so the two surfaces can
  // never disagree about the morning's facts. Derived once, above, beside the
  // status line that reports how many days it excluded.
  if (readiness.hasSignal) {
    const pillars = readiness.pillars.map((p) => `${p.label.toLowerCase()} ${p.level}`).join(' · ');
    lines.push(`Readiness: ${readiness.readiness.label} — ${readiness.readiness.detail}`);
    lines.push(`Pillars: ${pillars}`);
  } else {
    lines.push('Readiness: no wearable signal yet');
  }

  // --- Today's actual wearable numbers.
  //
  // These are the single most-asked class of question ("how many steps have I
  // taken today?", "how did I sleep?"), and without them here the model had to
  // spend an ENTIRE extra round-trip on get_metric_series to read a number the
  // app already had on disk — re-sending the ~9k-token prefix to fetch one
  // integer. Measured at first live testing: ~10k tokens to answer "how many
  // steps today".
  //
  // Costs ~35 uncached tokens and removes a round-trip from the cheapest,
  // commonest turns. Only metrics with data for TODAY appear, so a quiet
  // morning adds nothing and the model still knows to reach for a tool.
  const todayFacts: string[] = [];
  const fact = (metricType: string, render: (v: number) => string): void => {
    const point = pickDailyMetric(db, metricType, today);
    if (point) todayFacts.push(render(point.value));
  };
  fact('steps', (v) => `${Math.round(v).toLocaleString('en-US')} steps`);
  fact('active_energy_kcal', (v) => `${Math.round(v)} kcal active`);
  fact(
    'sleep_duration_min',
    (v) => `slept ${Math.floor(v / 60)}h${String(Math.round(v % 60)).padStart(2, '0')}`
  );
  fact('sleep_deep_min', (v) => `${Math.round(v)} min deep`);
  fact('hrv', (v) => `HRV ${Math.round(v)} ms`);
  fact('rhr', (v) => `RHR ${Math.round(v)} bpm`);
  if (todayFacts.length > 0) {
    lines.push(`Today so far: ${todayFacts.join(' · ')}`);
  }

  // --- Screen time (2026-09-25, docs/screen-time.md) — the owner asked for it
  // as a Coach input. Its own line, not a "Today so far" fact, because the
  // number is usually filed the morning after: yesterday's total is the one
  // that exists at breakfast. Named with its date and its door, and only when
  // yesterday or today has one — about a dozen uncached tokens on those days,
  // none on the rest. What to make of it is the model's call.
  //
  // BOTH days when both exist. Today's figure is a so-far number; it must not
  // push out yesterday's finished total, which is the one worth reasoning
  // about — so a 45m typed at lunch sits beside last night's 3h 20m, not in
  // its place.
  const screenDays = [screenTimeOn(db, shiftISODate(today, -1)), screenTimeOn(db, today)].filter(
    (entry) => entry !== null
  );
  if (screenDays.length > 0) {
    lines.push(
      'Screen time: ' +
        screenDays
          .map(
            (entry) =>
              `${formatHm(entry.minutes)} on ${entry.date}` +
              (entry.date === today ? ' so far today' : '') +
              ` (${entry.via === 'shortcuts' ? 'from a Shortcut' : 'typed'})`
          )
          .join(' · ')
    );
  }

  // --- Mission progress — where the day stands and what is next.
  //
  // "next" is what Home's hero ACTUALLY shows (smart day, 2026-10-21). It used
  // to be the first `pending` row in list order, which ignored snoozes and
  // `partial` rows and so could name a different row from the one on screen;
  // with the Coach's plan on top it would also miss a Coach item entirely.
  // `homeTopFor` is the function the hero renders from, so the two cannot
  // disagree. A Coach item is said to be one: it is not a mission row and does
  // not count in the tally beside it.
  const mission = listMission(db, today);
  let top: HomeTop = null;
  try {
    top = homeTopFor(db, now, snoozedItems());
  } catch {
    top = null;
  }
  const nextPhrase =
    top === null
      ? ''
      : top.kind === 'coach'
        ? ` · next: your plan item "${top.item.title}" (${top.item.action}; not a mission row)`
        : ` · next: "${top.row.title}"${top.row.scheduledTime ? ` at ${top.row.scheduledTime}` : ''}` +
          (top.kind === 'pin' ? ' (pinned by your plan)' : '');
  if (mission.length > 0) {
    const done = mission.filter((m) => m.status === 'completed').length;
    lines.push(`Mission: ${done} of ${mission.length} done${nextPhrase}`);
  } else {
    lines.push(`Mission: not generated yet today${nextPhrase}`);
  }

  // --- Experiments — a ready readout is the improvement loop waiting on you.
  const experiments = activeExperiments(db, today);
  for (const exp of experiments) {
    // daysLeft counts days AFTER today, so 0 = the final day, still accruing
    // data — phrase it like the app does ("last day"), never "0 days left"
    // (which reads as closed and invites a premature readout).
    const remaining =
      exp.daysLeft === 0
        ? 'last day — window closes tonight'
        : `${exp.daysLeft} day${exp.daysLeft === 1 ? '' : 's'} left`;
    lines.push(
      exp.ready
        ? `Experiment "${exp.title}": window CLOSED (${exp.end_date}) — ready to read out`
        : `Experiment "${exp.title}": running, ${remaining}`
    );
  }

  // --- The deterministic brief — trends, gaps, reminders due today.
  lines.push(`Signals: ${generateDailyBrief(db, now)}`);

  // --- The standing grocery list, names only.
  //
  // Same round-trip economics as "Today so far" above, measured the same way
  // (db/measure-coach-request.mjs). "We need milk" cost the owner two tool
  // calls — get_grocery_list, then add_grocery_items — because the ONLY way to
  // honour the "never re-add an open duplicate" rail was to read the list
  // first. n tool calls means n+1 requests, and every request re-sends the
  // whole 14.6k-token prefix, so that read cost ~$0.008 to learn that milk was
  // not already listed.
  //
  // Names are all the duplicate check needs, so ids and quantities stay out
  // (a v4 UUID costs more tokens than the item it labels). Anything needing an
  // id — checking items off, changing a quantity — still reads the tool, and
  // the label says so rather than letting the model assume this is the whole
  // record.
  //
  // Past GROCERY_PROMPT_LIMIT the block reports the COUNT and sends the model
  // to the tool. A truncated list is worse than no list: the model cannot tell
  // "not shown" from "not on the list", and would confidently re-add a
  // duplicate. Honest about what it does not show, exactly like the memory
  // block below.
  const grocery = consolidatedOpenList(db);
  if (grocery.length === 0) {
    lines.push('Grocery list: empty');
  } else if (grocery.length <= GROCERY_PROMPT_LIMIT) {
    lines.push(
      `Grocery list (${grocery.length} open, names only — get_grocery_list for ids and ` +
        `quantities): ${grocery.map((line) => line.name).join(' · ')}`
    );
  } else {
    lines.push(
      `Grocery list: ${grocery.length} open items, too many to name here — ` +
        `call get_grocery_list before adding or checking off.`
    );
  }

  const sections = [
    `Current state (precomputed on-device from the user's data — trust it for ` +
      `orientation; read tools before citing specifics beyond it):\n` +
      lines.join('\n'),
  ];

  // ===== Calendar (2026-10-21, docs/decisions.md "Calendar context to the model")
  // The next 7 days of the phone's calendar events — title, times, all-day,
  // place, calendar name; never notes, attendees or URLs — when the owner has
  // the Settings › Coach switch on. Read and formatted by the CALLER (the read
  // is async and native; this module stays pure and its tests deterministic)
  // and passed in whole as its own section. Uncached like everything here, and
  // capped under ~1,000 tokens at its widest (src/lib/calendar/format.ts).
  if (options.calendar) sections.push(options.calendar);
  // ===== end Calendar

  // --- What you know about this user (0028) — the durable half of memory.
  // These outlive every context window; without them the Coach meets Matt
  // again every thread.
  // How many is the usage level's (`memoriesPerTurn`, 40 under Lean).
  const memories = listMemories(db, activeUsagePolicy().memoriesPerTurn);
  if (memories.length > 0) {
    // Say when the list is cut short. Settings shows up to 200 memories, so a
    // silent cap meant the user could read a fact on screen and watch the Coach
    // behave as though it had never been told — with nothing anywhere to
    // explain the gap. If it is truncated, the Coach is told so, and told how
    // to reach the rest.
    const total = countActiveMemories(db);
    const hidden = total - memories.length;
    sections.push(
      `What you know about this user (durable memories — say so if one is now wrong, ` +
        `and retire it with edit_record by its id):\n` +
        memories.map((m) => `- [${m.category}] ${m.content} (id: ${m.id})`).join('\n') +
        (hidden > 0
          ? `\n- (${hidden} older ${hidden === 1 ? 'memory is' : 'memories are'} not shown here — ` +
            `use search_history or get_memories if the user refers to something you cannot see)`
          : '')
    );
  }

  // --- Recently declined proposals. Without this the Coach re-proposes what
  // Matt already refused, every time the turn window rolls.
  const declined = recentDeclines(db, { now });
  if (declined.length > 0) {
    sections.push(
      `Recently declined by the user — do not re-propose these unless they bring it up:\n` +
        declined.map((d) => `- ${d}`).join('\n')
    );
  }

  return sections.join('\n\n');
}
