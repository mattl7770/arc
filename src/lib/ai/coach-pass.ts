/**
 * The coach pass — the one place the Coach speaks WITHOUT being asked.
 *
 * Everything else in the Coach runs because the user typed something. This
 * runs on its own: once per calendar day when the app opens, and again when
 * something worth a second look appears (a new watch-tone signal, an
 * experiment reaching its readout, a lab import). It is the difference between
 * a reference librarian and a coach (docs/coach-intelligence-review.md §4
 * Phase 4).
 *
 * Two design decisions make it safe to run anywhere, unattended:
 *
 *   READ-ONLY BY CONSTRUCTION. The pass is given the read tools only, so there
 *   is no write to gate and no confirmation UI to require. Nothing it decides
 *   can change the user's data behind their back. When it concludes something
 *   should change, it says so — and acting on that happens in the thread,
 *   where the confirmation gate lives and the user is present.
 *
 *   IT MAY SAY NOTHING. The directive tells the model to reply with exactly
 *   SKIP when the day doesn't warrant a word. A coach that produces a
 *   paragraph every single morning trains the user to ignore it; silence on an
 *   unremarkable day is what makes the other days land. Recognising that
 *   sentinel is {@link isPassSkip}'s job, and it is a parser rather than a
 *   prompt on purpose — the prompt is the second line of defence, because a
 *   sentinel that leaks reaches the owner as the Coach's own words.
 *
 *   IT MAY PLAN THE TOP OF HOME (0067, smart day). The directive carries one
 *   delimited block of FACTS about the day and the PLAN grammar
 *   (src/lib/home/plan-lines.ts); the reply may end with up to three PLAN
 *   lines. They are parsed and validated here against the tags this pass was
 *   shown, and handed back — pass-store.ts writes the plan after the pass
 *   returns, so the pass itself still writes nothing.
 *
 *   IT MAY PLAN A NOTIFICATION (0064). While Coach nudges are on, the directive
 *   lets the reply end with `NUDGE YYYY-MM-DD HH:MM text` lines. They are
 *   parsed out here and handed back as proposals; the caps, the rows and the
 *   OS schedule are pass-store.ts's and nudge-plan.ts's, after the pass has
 *   returned — so the pass itself still writes nothing.
 *
 *   IT SEES THE FINDINGS. The record-hygiene and medical-attention detectors
 *   (src/lib/ai/findings.ts) ride its context as a compact block after the
 *   state block — only here, never in the chat context or Home's brief. They
 *   are facts; what, if anything, to say about them is this pass's call.
 *
 *   IT MAY DRAFT A CHANGE, AND BRIEF THE DAY (2026-10-21, owner's decision).
 *   The reply may end with up to three `PROPOSE tool {json} why` lines and, on
 *   the first look of the day, three to five `BRIEF` lines. Each draft's card
 *   is drawn here by the tool's own `confirmSummary`, and nothing executes:
 *   he approves it later through the chat write path (proposals.ts). The
 *   brief keeps only lines whose numbers the pass actually read.
 *
 * The judgment itself is entirely the model's. Nothing here decides what a low
 * readiness morning, a stalled lift, or a missed week should mean — the
 * deterministic layer only decides WHEN to wake the model up.
 */
import { calendarBlockFor } from '@/lib/calendar/context';
import type { Database } from '@/lib/db/database';
import { getDayStartsAt, todayISODate } from '@/lib/db/date';
import { nudgeDirectiveFor, resolveNudgeAbouts } from '@/lib/db/repositories/coach-nudges';
import { dayPlanDirectiveFor } from '@/lib/db/repositories/day-plan';
import { parsePlanReply, resolvePlan, type PlanResolution } from '@/lib/home/plan-lines';
import { snoozedItems } from '@/lib/home/snooze-store';
import {
  EMPTY_NUDGE_REPLY,
  NUDGE_HORIZON_HOURS,
  NUDGE_MAX_CHARS,
  NUDGE_MAX_PER_DAY,
  NUDGE_MIN_LEAD_MIN,
  parseNudgeReply,
  REFUSAL_WORDS,
  type NudgeDirective,
  type NudgeReply,
} from '@/lib/notifications/nudge-plan';

import { apiKeyStore } from './api-key-store';
import { computeFindings, findingsBlock } from './findings';
import { plainLine, plainVoice } from './plain-voice';
import { parsePassLines } from './proposal-lines';
import {
  draftProposals,
  findingsCitable,
  PROPOSALS_PER_DAY,
  proposalDirectiveFor,
  vetBrief,
  writeToolSignatures,
  type DraftedProposal,
  type ProposalDirective,
  type RefusedProposal,
} from './proposals';
import { runCoachTurn, type FetchLike } from './model-client';
import { getPassState } from './pass-schedule';
import { buildCoachSystemPrompt } from './system-prompt';
import { buildTurnContext } from './turn-context';
import { vetWeeklyRead, weeklyDirective, type WeeklyPassInput } from './weekly-review';
// Explicit /index: a bare directory import resolves under Metro but not under
// Node ESM, and this module IS loaded headlessly (db/coach-pass.test.mjs).
import { passToolsFor, toolByName, toWireTools } from './tools/index';
import type { CoachToolCall } from './types';
import { activeUsagePolicy, LEAN_USAGE_POLICY, passModelFor } from './usage-policy';

/** The model replies with exactly this when the day needs nothing said. */
export const PASS_SKIP = 'SKIP';

/**
 * One line that is the sentinel and nothing else. Tolerates surrounding
 * whitespace, terminal punctuation the model adds unbidden ("SKIP."),
 * markdown emphasis, heading and quote marks ("**SKIP**", "## SKIP",
 * "> SKIP"), quotation marks ("\"SKIP\""), and a short dash-clause after it
 * ("SKIP — nothing today.") — none of which are content, and any of which
 * shipped verbatim is the same defect. The clause is bounded (40 characters,
 * no figure) so a real note that opens "Skip —" and goes on to a number is
 * still a note; a hyphen needs a space before it, so "skip-level" is a word.
 */
const SKIP_LINE = /^[\s#>*_`"'“”‘’]*skip[\s*_`"'“”‘’.!]*(?:(?:[—–]|\s-{1,2})[^\n\d]{0,40})?$/i;

/**
 * Did the pass decide to say nothing?
 *
 * **The rule: the LAST non-empty line is the sentinel, alone.** (An empty reply
 * counts too — nothing said is nothing said.)
 *
 * ## What the old rule got wrong
 *
 * It was `/^skip[.!]?$/i` against the whole trimmed reply, which requires the
 * ENTIRE response to be the sentinel. The owner's phone showed what that costs
 * (2026-08-11): the model narrated first — "I'll read the current state and
 * check for anything worth flagging." — called its tools, then said SKIP. The
 * whole-string test failed, so the pass concluded the Coach had spoken and
 * published the narration *and the sentinel* to Home's "Coach noticed" card and
 * into the thread. A sentinel is an internal token; the owner should never see
 * one, and a card whose entire content is the Coach announcing it is about to
 * look at something is worse than no card.
 *
 * ## Why the last line, and not the alternatives
 *
 * *Sentinel anywhere on its own line* is more permissive in the one direction
 * that cannot be recovered from. Silence is invisible: a genuine observation
 * wrongly swallowed is never seen, never retried, and consumes the day
 * (pass-store.ts treats silence as a judgment). A note that quotes the
 * instruction back, or lists options one per line, must not be able to silence
 * itself from the middle.
 *
 * *Stripping known preamble shapes* was rejected outright — the set of ways a
 * model can clear its throat is unbounded, so every phrasing the regexes miss
 * ships a sentinel. A rule that fails open on an unenumerated case is not a
 * parser.
 *
 * *Last line* fits the actual grammar of the failure. Whatever the model says
 * on the way there, its verdict is the last thing it writes, and a verdict of
 * SKIP is a decision about the whole reply — including any observation it
 * manufactured above it, which is precisely what the directive tells it not to
 * produce. So text above a trailing sentinel is discarded on purpose, not
 * missed.
 *
 * ## The false-positive direction
 *
 * A real note that merely contains the word must not be silenced, and cannot
 * be: "Four sessions logged this week — it is fine to skip today's" ends in a
 * line with eleven other words on it, so {@link SKIP_LINE} does not match.
 * Only a line whose entire content is the sentinel counts. The narrow residual
 * case — a genuine note whose final line is the bare word "Skip." as advice to
 * the owner — is accepted as the cost of the rule: it needs the Coach to end a
 * paragraph on one word that happens to be the sentinel, and the alternative is
 * shipping "SKIP" to the owner on every model that clears its throat.
 *
 * This is the FIRST line of defence and the one that has to hold. The directive
 * also asks for no preamble and the model client now settles a turn on its
 * post-tool text only (src/lib/ai/model-client.ts settledText), so in practice
 * this should see a bare "SKIP" — but a prompt is a request and a parser is a
 * guarantee, and only one of the two is allowed to be the guarantee.
 */
export function isPassSkip(text: string): boolean {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.trim().length === 0) continue; // trailing blank lines / whitespace
    return SKIP_LINE.test(line);
  }
  return true; // nothing but whitespace — the Coach said nothing at all
}

/**
 * Why the pass ran — shapes the directive and the dedupe key.
 *
 *   daily            the first open of the day (pass-schedule.ts).
 *   signal           a watch-tone insight or a landing that was not there last time.
 *   checkin evening  the first open after 18:00 (0064 plan, owner's Q4): the last
 *                    look before tomorrow, and so the pass that plans it.
 *   checkin morning  he TAPPED the morning check-in (the opt-in "doorbell").
 *   topic            he TAPPED a check-in reminder he asked for ("check in with me
 *                    tonight about the knee" — owner's Q5). `firstLook` when no
 *                    pass had run yet today, so this one is also the day's look.
 *
 * The last two are the WAITING kinds: he is looking at the Coach tab for an
 * answer, and the directive says so.
 */
export type PassTrigger =
  | { kind: 'daily' }
  | { kind: 'signal'; detail: string }
  | { kind: 'checkin'; part: 'morning' | 'evening' }
  | { kind: 'topic'; title: string; notes: string | null; firstLook: boolean }
  // The weekly review (weekly-review.ts): Sunday evening's look back at the
  // week, run by weekly-runner.ts with the report in `RunPassOptions.weekly`.
  | { kind: 'weekly'; rangeLabel: string }
  // New data landed while notifications it planned are pending (round 4, C4):
  // one fresh look, which may keep, rewrite or cancel them (pass-schedule.ts
  // `dueReplan` decides only WHEN, at most every 30 minutes and 6 a day).
  | { kind: 'replan'; detail: string };

/** He tapped something and is waiting on the reply. */
export function isWaitingPass(trigger: PassTrigger): boolean {
  return trigger.kind === 'topic' || (trigger.kind === 'checkin' && trigger.part === 'morning');
}

/**
 * Why a pass produced no message. The distinction matters: `silent` is a
 * JUDGMENT (the Coach looked and had nothing worth saying) and consumes the
 * day; `failed` is an ABSENCE (no key, no network, the call threw) and must
 * not — otherwise one aeroplane-mode morning silently cancels that day's pass
 * and the user is told nothing, by a system that never actually looked.
 */
export type CoachPassStatus = 'spoke' | 'silent' | 'failed';

export type CoachPassResult = {
  /** What the Coach decided to say, or null when it chose silence. */
  message: string | null;
  status: CoachPassStatus;
  toolCalls: CoachToolCall[];
  /**
   * The reply's NUDGE lines, parsed — proposals only. Nothing here has been
   * capped or written: the pass stays read-only by construction, and
   * pass-store.ts applies the rules and writes the rows after it returns.
   * Empty when nudges are off.
   */
  nudges: NudgeReply;
  /**
   * The finding ids the pass's Findings block spelled out — what markPassRan
   * records as seen, so the next pass counts them instead of re-listing them.
   */
  findingsShown: string[];
  /**
   * The reply's PROPOSE lines, each with its card already drawn by the tool's
   * own `confirmSummary` — and nothing executed. The cap and the store are
   * proposals.ts's (`recordProposals`), applied by pass-store.ts after the
   * pass returns, as the nudge rules are.
   */
  proposals: { drafted: DraftedProposal[]; refused: RefusedProposal[] };
  /**
   * The model-voiced brief, lines whose numbers all trace to what the pass
   * read — or null (not asked for, not written, or nothing survived the check).
   */
  brief: string[] | null;
  /**
   * The reply's PLAN lines, validated against this pass's tags — a proposal,
   * not a write (pass-store.ts applies it). Null when the block was not offered.
   */
  plan: PlanResolution | null;
  /**
   * The weekly review's read, line by line, every number traced to the report,
   * the state block or a tool result (weekly-review.ts `vetWeeklyRead`) — or
   * null: not a weekly pass, a SKIP, or nothing survived. Absent on a FAILED.
   */
  weeklyRead?: string[] | null;
};

/** The opening line: why this pass is running, in the model's terms. */
function passOpening(trigger: PassTrigger, today: string): string {
  switch (trigger.kind) {
    case 'daily':
      return `This is your own once-a-day look at ${today}. The user did not ask for it and is not waiting on a reply.`;
    case 'signal':
      return `Something changed worth a second look (${trigger.detail}). The user did not ask for this.`;
    case 'checkin':
      return trigger.part === 'morning'
        ? `This is the user's morning check-in for ${today}: they tapped it and opened ARC expecting a word from you.`
        : `This is your evening look at ${today}, on the first open after 18:00. Compare what the day planned against what actually happened. The user did not ask for it.`;
    case 'topic':
      return [
        `The user asked you to check in with them about "${trigger.title}"` +
          (trigger.notes ? ` (${trigger.notes})` : '') +
          ', and has just tapped that check-in. They are waiting on you.',
        ...(trigger.firstLook
          ? [
              `It is also your first look at ${today}, so anything else worth a word belongs in the same reply.`,
            ]
          : []),
      ].join(' ');
    case 'replan':
      return `New since your last look: ${trigger.detail}. Notifications you planned are still pending, so look again: keep them, rewrite them or cancel them. The user did not ask for this.`;
    case 'weekly':
      // Only for completeness: passDirective hands a weekly pass to its own
      // directive (weekly-review.ts) before this is reached.
      return `This is your weekly review of ${trigger.rangeLabel}. The user did not ask for it.`;
  }
}

/**
 * The nudge instructions — present only when nudges are on (the plan: the off
 * switch "removes the nudge instructions from the directive").
 *
 * They live HERE, in the pass's user message, and nowhere in the system prompt
 * or the tool schemas: this message is outside both chat ceilings in
 * db/coach-eval.test.mjs §6 and outside the cached prefix, so the whole
 * feature costs the chat Coach nothing. Each pass pays for these lines
 * uncached on each of its round trips — a fraction of a cent.
 *
 * The rules restated here (two a day, quiet hours, no digits, the length) are
 * ALSO enforced by code (src/lib/notifications/nudge-plan.ts). They are told
 * to the model so it does not waste a line on one code will drop — not
 * because the prompt is the guarantee.
 */
function nudgeInstructions(trigger: PassTrigger, nudges: NudgeDirective): string[] {
  const list = (items: { day?: string; time: string; body: string; aboutLabel?: string }[]) =>
    items.length === 0
      ? ['  none']
      : items.map(
          (item) =>
            `  ${item.day ? `${item.day} ` : ''}${item.time} ${item.body}` +
            (item.aboutLabel ? ` (about: ${item.aboutLabel})` : '')
        );
  return [
    '',
    `Phone notifications. It is now ${nudges.clock} on ${nudges.today}. You may also plan notifications`,
    `for ${nudges.today} or ${nudges.tomorrow}, at most ${NUDGE_MAX_PER_DAY} a day counting any already sent.`,
    'Plan one only when a word at that moment would help more than the thread does; most days need none.',
    ...(trigger.kind === 'checkin' && trigger.part === 'evening'
      ? [
          'This is the last look before tomorrow, so it is the pass that can plan for tomorrow morning:',
          'a line about something already known is a fair use of one.',
        ]
      : []),
    'End your reply with one line per notification, exactly:',
    'NUDGE YYYY-MM-DD HH:MM [ABOUT target] text',
    '- ABOUT names what it is about, so it is cancelled once that is done: workout, meal, weight or',
    '  water (settled by any of that kind logged that day after you plan it), or a tag from Top of',
    '  Home: an m tag (that row ticked or skipped; on tomorrow, the same protocol item tomorrow), a w',
    '  tag (a session of that saved workout that day), an r tag (that reminder done). Name one',
    '  whenever the notification is about something they can do; a tag you were not shown is dropped.',
    `- The date is the day it belongs to; the time is 24-hour, at least ${NUDGE_MIN_LEAD_MIN} minutes after`,
    `  ${nudges.clock} and within the next ${NUDGE_HORIZON_HOURS} hours.`,
    `- Quiet hours are ${nudges.quietStart}–${nudges.quietEnd}. A notification timed inside them is dropped, not moved.`,
    `- It shows on the lock screen: one plain sentence, at most ${NUDGE_MAX_CHARS} characters, no numbers`,
    '  (a name with a digit in it, like B12, is fine), nothing they would mind being read over',
    '  their shoulder.',
    '- Write it so it still holds if they have already done the thing.',
    '- NUDGE lines replace everything still pending, so repeat any you want to keep (a repeat keeps',
    '  what it was about unless you name another). Write no',
    '  NUDGE line to leave the pending set as it is, or NUDGE NONE to cancel all of it.',
    '- NUDGE lines are never shown in the thread and may follow SKIP. Write them bare, one per',
    '  line, with no heading, list or code block. Do not mention them in your note: the app lists them.',
    'Pending:',
    ...list(nudges.pending),
    'Already sent today:',
    ...list(nudges.sentToday.map(({ time, body }) => ({ time, body }))),
    // Only when there is something to say: a refusal is otherwise silent, and
    // the model would write the same line again.
    ...(nudges.refused.length > 0
      ? [
          'Not planned from your last pass:',
          ...nudges.refused.map(({ line, reason }) => `  ${line} (${REFUSAL_WORDS[reason]})`),
        ]
      : []),
  ];
}

// ── Coach proposals and the morning brief (2026-10-21, claude/cos-proposals) ──
//
// ONE delimited block, so the sibling branches that also grow the directive
// merge beside it rather than through it. Like the nudge lines it rides the
// pass's own user message — outside both chat ceilings in
// db/coach-eval.test.mjs §6 and outside the cached prefix — and is measured in
// db/coach-proposals.test.mjs. The rules it states (three a day, the card
// drawn by code, the provenance of the brief's numbers) are ENFORCED by
// proposals.ts; they are told to the model so it does not waste a line.

/** What the pass is told beyond the nudges: its drafts, and whether to brief. */
export type PassExtras = {
  proposals: ProposalDirective;
  /** The first look of the day writes Home's brief. */
  brief: boolean;
  /** The weekly review's report and allowance — set only on a weekly pass. */
  weekly?: WeeklyPassInput | null;
};

function briefInstructions(today: string): string[] {
  return [
    '',
    `Brief. This is your first look at ${today}, so also write the brief that opens Home today:`,
    '3 to 5 lines, each beginning BRIEF: what matters today and why, citing their own numbers from',
    'what you read in this pass. A line with a number you did not read is dropped. Write the brief',
    'even when you SKIP the note, and do not repeat the one in the other.',
  ];
}

function proposalInstructions(p: ProposalDirective): string[] {
  const waiting = [
    'Waiting on them:',
    ...(p.pending.length === 0 ? ['  none'] : p.pending.map((line) => `  ${line}`)),
    ...(p.refused.length > 0
      ? [
          'Not drafted from your last pass:',
          ...p.refused.map(({ line, reason }) => `  ${line} (${reason})`),
        ]
      : []),
  ];
  const head = [
    '',
    'Drafts. You cannot change anything here, but you may draft a change for them to approve with',
    'one tap, on Home and in the thread.',
  ];
  if (p.remaining === 0) {
    return [
      ...head,
      `Today's ${PROPOSALS_PER_DAY} drafts are used: write no PROPOSE line.`,
      ...waiting,
    ];
  }
  return [
    ...head,
    `You may draft ${p.remaining} more today (${PROPOSALS_PER_DAY} a day). Draft only a change clearly`,
    'worth their tap; most passes need none, and never one they recently declined. One line each:',
    'PROPOSE tool_name {"its":"input as JSON, on one line"} one short sentence of why, citing their data',
    '- Add "until HH:MM" after PROPOSE when it only makes sense before then; every draft ends with the day.',
    ...(findingsCitable()
      ? [
          '- Add "finding <id>" after PROPOSE when the draft fixes a finding; it is dropped once that is resolved.',
        ]
      : []),
    '- Code draws the card from the tool, exactly as in chat, and drops a draft it cannot draw. Do not',
    '  mention drafts in your note: the app shows them.',
    'The tools and their inputs, as in chat (? optional, n number, [..] a list of objects):',
    ...writeToolSignatures().map((signature) => `  ${signature}`),
    ...waiting,
  ];
}

/** The whole block, in the order the directive prints it. */
function extraInstructions(extras: PassExtras, today: string): string[] {
  return [
    ...(extras.brief ? briefInstructions(today) : []),
    ...proposalInstructions(extras.proposals),
    'Write BRIEF and PROPOSE lines bare, one per line, after your note (or SKIP), with no heading,',
    'list or code block.',
  ];
}
// ── end Coach proposals ───────────────────────────────────────────────────────

/**
 * The instruction the pass runs under. Deliberately open — no scenario named.
 * `nudges` is null when nudges are off; with `extras` null too, the directive
 * is word for word what it was before 0064.
 */
export function passDirective(
  trigger: PassTrigger,
  today: string,
  nudges: NudgeDirective | null = null,
  extras: PassExtras | null = null,
  /** The smart-day block (src/lib/home/plan-lines.ts `planInstructions`), or null. */
  dayPlan: readonly string[] | null = null
): string {
  // ===== Weekly review (2026-10-21, claude/cos-weekly) — its own directive.
  if (trigger.kind === 'weekly' && extras?.weekly) return weeklyDirective(extras.weekly, PASS_SKIP);
  // ===== end Weekly review
  const exceptions = [
    extras?.brief ? 'BRIEF' : null,
    extras ? 'PROPOSE' : null,
    nudges ? 'NUDGE' : null,
    dayPlan ? 'PLAN' : null,
  ].filter((name): name is string => name !== null);
  const waiting = isWaitingPass(trigger);
  const verdict = waiting
    ? [
        'Then answer them, as their coach. They asked, so say something even if it is that nothing',
        'needs changing: two or three sentences at most. Lead with the thing itself, numbers attached.',
        'Say plainly what you would change and why — you cannot change anything in this pass, so make',
        'it something they can act on or reply to.',
        '',
        `Reply with exactly ${PASS_SKIP} only if there is truly nothing useful to say.`,
      ]
    : [
        'If it does: two or three sentences at most. Lead with the thing itself, numbers attached.',
        'Say plainly what you would change and why — you cannot change anything in this pass, so make',
        'it something they can act on or reply to.',
        '',
        `If the day is unremarkable, reply with exactly ${PASS_SKIP} and nothing else — bare, on its own,`,
        `with no sentence before or after it${
          exceptions.length === 0
            ? ''
            : exceptions.length === 1
              ? ` (${exceptions[0]} lines are the one exception)`
              : ` (${exceptions.slice(0, -1).join(', ')} and ${exceptions[exceptions.length - 1]} lines are the exceptions)`
        }. Silence on a quiet day is what makes the other days`,
        'matter, so do not manufacture an observation to avoid saying it.',
      ];

  return [
    `[Automatic ${trigger.kind} pass — the user did not type this.]`,
    passOpening(trigger, today),
    '',
    'Read what you need — the state block above, get_insights, the snapshot, and anything they point to.',
    ...(waiting
      ? []
      : ['Then decide, as their coach, whether anything genuinely warrants a word right now.']),
    '',
    'Do not narrate. Call the tools you need without announcing them first — no "let me look at",',
    'no "I will check". Nothing you write before you have the results is shown to anyone, so write',
    'nothing until you have them. Your reply is one thing only: the observation, or the sentinel.',
    '',
    ...verdict,
    ...(extras ? extraInstructions(extras, today) : []),
    ...(nudges ? nudgeInstructions(trigger, nudges) : []),
    ...(dayPlan ?? []),
  ].join('\n');
}

export type RunPassOptions = {
  trigger: PassTrigger;
  now?: Date;
  /** Injected in tests; expo/fetch on device. */
  fetchImpl?: FetchLike;
  /**
   * Override the model. Otherwise the usage level decides: under Lean the pass
   * runs unattended on the cheapest capable model ({@link PASS_MODEL}) rather
   * than the chat pick; under Standard and Generous it runs on the chat model,
   * with the chat's read access (the owner's call, 2026-10-21).
   */
  model?: string;
  /**
   * Ask for the model-voiced brief: the first look of the logical day
   * (pass-store.ts decides). Lines it writes without being asked are stripped
   * and ignored.
   */
  brief?: boolean;
  /**
   * The weekly review (weekly-runner.ts): the report, as the model reads it,
   * and the week's allowance. With it the pass runs the weekly directive,
   * plans no notifications, writes no brief, and vets its note as the read.
   */
  weekly?: WeeklyPassInput;
};

/** A pass that never reached the model: nothing said, nothing proposed. */
const FAILED: CoachPassResult = {
  message: null,
  status: 'failed',
  toolCalls: [],
  nudges: EMPTY_NUDGE_REPLY,
  findingsShown: [],
  proposals: { drafted: [], refused: [] },
  brief: null,
  plan: null,
};

/**
 * The model the pass uses UNDER LEAN unless overridden — cheap, fast, good
 * enough to triage. Under Standard and Generous the usage policy puts the pass
 * on the chat model instead (usage-policy.ts `passModel: 'chat'`).
 */
export const PASS_MODEL = LEAN_USAGE_POLICY.passModel;

/**
 * expo/fetch, resolved LAZILY through a guarded require (the api-key-store /
 * reminders pattern). A module-level import would make this file unloadable
 * off-device, and the pass is exactly the logic most worth testing headlessly.
 */
function defaultFetch(): FetchLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return (require('expo/fetch') as { fetch: FetchLike }).fetch;
  } catch {
    return null;
  }
}

/**
 * Run one pass. Never throws and never surfaces an error to a user who did not
 * ask for anything — but it does report WHY it was quiet, so the scheduler can
 * tell a considered silence from a failure to look at all.
 */
export async function runCoachPass(
  db: Database,
  options: RunPassOptions
): Promise<CoachPassResult> {
  const apiKey = apiKeyStore.get();
  if (!apiKey) return FAILED;
  const fetchImpl = options.fetchImpl ?? defaultFetch();
  if (!fetchImpl) return FAILED;

  const now = options.now ?? new Date();
  const dayStartsAt = getDayStartsAt();
  const today = todayISODate(now, dayStartsAt);
  // Null when nudges are off: then the directive says nothing about them and
  // any NUDGE line the model writes anyway is stripped and ignored.
  // The weekly review plans none: the evening pass beside it does.
  const nudges = options.weekly ? null : nudgeDirectiveFor(db, now, dayStartsAt);
  // The Top of Home block (0067). Facts only, gathered by code; if gathering
  // them fails the pass runs without the block rather than not at all. The
  // weekly review plans no day either.
  let dayPlan: ReturnType<typeof dayPlanDirectiveFor> | null = null;
  if (!options.weekly) {
    try {
      dayPlan = dayPlanDirectiveFor(db, now, dayStartsAt, snoozedItems());
    } catch {
      dayPlan = null;
    }
  }

  try {
    // The record-hygiene and medical-attention findings (src/lib/ai/findings.ts),
    // AFTER the state block and only in the pass: facts for the unattended look,
    // with nothing in the chat Coach's context, the cached prefix or Home's brief.
    // Empty when there are none, so the context is then exactly what it was.
    const findings = findingsBlock(
      computeFindings(db, now),
      new Set(getPassState(db).seenFindings)
    );
    // ===== Calendar (2026-10-21): the next 7 days of events, so the pass can
    // plan around travel and busy days before they happen. Null unless the
    // owner turned the switch on; the same section the chat turn carries.
    const calendar = await calendarBlockFor(db, now, { dayStartsAt });
    // ===== end Calendar
    // Inside the try, as the state block always was: a read that throws is a
    // pass that failed to look, never an exception out of a pass.
    const extras: PassExtras = options.weekly
      ? { proposals: options.weekly.proposals, brief: false, weekly: options.weekly }
      : { proposals: proposalDirectiveFor(db, now), brief: options.brief === true };
    const turnContext = buildTurnContext(db, now, { calendar });
    // Held, because it is also the haystack the brief's numbers must come from.
    const systemContext = findings.text ? `${turnContext}\n\n${findings.text}` : turnContext;
    // The usage level decides the pass's model, tools and search (usage-policy.ts).
    // Lean: Haiku 4.5 and the curated reads, no search — exactly as before.
    // Standard / Generous: the chat model, every READ tool (query_records
    // included) and the provider's search. Writes never: see passToolsFor.
    const policy = activeUsagePolicy();
    const passTools = passToolsFor(policy);
    const allowed = new Set(passTools.map((tool) => tool.name));
    const model = options.model ?? passModelFor(policy, apiKeyStore.getChatModel());
    const result = await runCoachTurn(
      {
        apiKey,
        model,
        fetchImpl,
        callType: 'pass',
      },
      {
        system: buildCoachSystemPrompt(),
        systemContext,
        messages: [
          {
            role: 'user',
            content: passDirective(options.trigger, today, nudges, extras, dayPlan?.block ?? null),
          },
        ],
        // READ tools only: with no write in the registry there is nothing to
        // gate, so an unattended pass cannot change anything. Under Lean the
        // generic `query_records` is held back too, for the reasons at
        // PASS_EXCLUDED_TOOLS (a discovery call would spend one of eight round
        // trips and re-bill the uncached state block, for a selection
        // behaviour nobody has measured on Haiku).
        tools: toWireTools(passTools),
        // The provider's search, only where the level gives the pass one and
        // the switch is on; the client drops it for a model with no version.
        webSearch:
          policy.passWebSearch && apiKeyStore.isWebSearchUsable()
            ? { maxUses: policy.coachWebSearchesPerTurn }
            : null,
      },
      {
        onToken: () => {},
        onWebSearchUnavailable: () => apiKeyStore.markWebSearchUnavailable(),
        executeTool: async (name, input) => {
          const tool = toolByName(name);
          if (!tool || !tool.readOnly || !allowed.has(name)) {
            // Defence in depth: even if a write tool somehow reaches here, the
            // pass refuses it rather than running it unattended.
            return {
              content: `${name} is not available in an automatic pass. Say what you would do instead.`,
              isError: true,
            };
          }
          try {
            return {
              content: await tool.execute(db, input as Record<string, unknown>, { now }),
            };
          } catch (error) {
            return {
              content: error instanceof Error ? error.message : 'Tool execution failed.',
              isError: true,
            };
          }
        },
      }
    );

    // The NUDGE lines come out FIRST, every one of them, parsed or not, with
    // any fence, rule or label wrapped round them: they are instructions to
    // code, and one that reached the thread would be the Coach's sentinel
    // shipped as its own words — the isPassSkip lesson. What is left is the
    // note, and the note alone decides spoke vs silent, so a pass can say SKIP
    // and still plan a nudge.
    //
    // PLAN lines (smart day) come out first, then the PROPOSE and BRIEF lines
    // (proposal-lines.ts), then the NUDGE lines: each is an instruction to code,
    // removed by the same rule, and each leaves a lead of its own.
    const planned = parsePlanReply(result.text);
    const passLines = parsePassLines(planned.text);
    // ABOUT tags resolve against the tags this pass was shown (Top of Home);
    // with no block, a tag names nothing and its line is refused.
    const reply = resolveNudgeAbouts(db, parseNudgeReply(passLines.text), dayPlan?.tags ?? []);
    const text = reply.text.trim();
    // A SKIP means silence, however the model punctuates it and whatever it
    // wrote above it — see isPassSkip for the rule and why it is that rule.
    //
    // With NUDGE lines in the reply the note ENDS where they begin (the
    // directive puts them last), so the verdict is also read there: SKIP, the
    // nudge lines, then a remark about them is a silent pass, not a note that
    // opens "SKIP". An empty lead (nudge lines first) decides nothing — the
    // text after them is then the whole note.
    const lead = reply.lead?.trim() ?? '';
    const ownLead = passLines.lead?.trim() ?? '';
    // The text before the first PLAN line is read the same way, its own
    // PROPOSE/BRIEF and NUDGE lines out first.
    const planLead =
      planned.lead === null ? '' : parseNudgeReply(parsePassLines(planned.lead).text).text.trim();
    const skipped =
      isPassSkip(text) ||
      (lead.length > 0 && isPassSkip(lead)) ||
      (ownLead.length > 0 && isPassSkip(ownLead)) ||
      (planLead.length > 0 && isPassSkip(planLead));
    // Drafts get their cards NOW, at pass time, from the tools themselves —
    // and nothing runs. A brief keeps only the lines whose numbers trace to
    // the state block or a tool result this pass actually read.
    const proposals = draftProposals(db, passLines.proposals, passLines.malformed, now);
    const vetted = extras.brief
      ? vetBrief(passLines.brief, [systemContext, ...result.toolCalls.map((call) => call.result)])
          .kept
      : [];
    // ===== Weekly review: the note IS the read, kept line by line only where
    // every number traces to the report, the state block or a tool result.
    const weeklyRead =
      options.weekly && !skipped
        ? vetWeeklyRead(text, [
            systemContext,
            options.weekly.reportJson,
            ...result.toolCalls.map((call) => call.result),
          ]).kept
        : [];
    // ===== end Weekly review
    // Plain voice (round 4, C8): the note is shown on Home and kept in the
    // thread, so it is filtered before either sees it.
    return {
      message: skipped ? null : plainVoice(text),
      status: skipped ? 'silent' : 'spoke',
      toolCalls: result.toolCalls,
      nudges: nudges ? reply : EMPTY_NUDGE_REPLY,
      findingsShown: findings.shown,
      proposals,
      brief: vetted.length > 0 ? vetted.map(plainLine) : null,
      plan: dayPlan
        ? resolvePlan(planned, { now, today: dayPlan.today, dayStartsAt, tags: dayPlan.tags })
        : null,
      ...(options.weekly
        ? { weeklyRead: weeklyRead.length > 0 ? weeklyRead.map(plainLine) : null }
        : {}),
    };
  } catch {
    // Offline, no network, a bad key, a refusal — the user never sees this. But
    // it is NOT a judgment that today was unremarkable, so it reports 'failed'
    // and the day stays open for a real look later.
    return FAILED;
  }
}
