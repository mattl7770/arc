# Home Screen Information Architecture

**Status:** Target design — Foundation phase  
**Principle:** The home screen exists to answer one question extremely well:

> “What should I do right now, and what are the non-negotiables for today?”

Full data and exploration live in other tabs. The home screen must stay directive, calm, and fast.

---

## Layout (Top → Bottom)

### 1. Top Status Bar (persistent)
- Current recovery / readiness signal (color + short label)
- Optional: Biological age or aging velocity (small)
- Optional: Multi-pillar mini status (Sleep • Recovery • Nutrition • Strain)
- Date / day context

### 2. Hero Card — “Do This Next”
- Single highest-priority action right now
- Clear title + estimated time
- One-tap “Done” / “Snooze” / “Skip”
- Very short reason why (“Recovery is low — prioritize this”)

### 3. Today’s Mission
Ordered, dynamic checklist of the day’s non-negotiables.

**One chronological list — not category groups** (owner call, 2026-07-24). The day is sorted by scheduled time, top to bottom, so the order you read is the order you act. Grouping by category (Morning, Nutrition, Training…) was tried first and cut: it let a 21:45 supplement sit above an 08:00 breakfast, so the list order stopped matching the day, and the hero ("do this next") could point somewhere other than the top of the list. Category is now a **label on each row**, doing the identification work the section heading used to.

**Auto-collapse, not collapsible.** The one concession to a long day: the run of already-settled items at the very top folds into a single "N earlier today" line, so the list always opens at *now*. Tapping it expands them. This is the sanctioned reading of the PDF's "progressive disclosure", bounded by a hard rule — **disclosure may hide history, never work.** Anything still pending is always visible, *including things you're late for*; an item settled out of order also stays in place rather than folding, because hiding it would misrepresent where you are in the day. (This is the specific, bounded form of the "collapsible if needed" idea the earlier draft rejected outright — the rejection was of hiding pending work, which this doesn't do.)

Each item shows:
- Checkbox / completion state
- Scheduled time (mono), which is also the sort key
- Category label (Nutrition, Training, Supplements…)
- Short context or “Why” line (shown on the active item)
- Source protocol (if any)
- One **mark** in the label voice when the row has something to say about itself: `2 DAYS LATE` (a carried debt), `2 MISSED` (today's own occurrence, with earlier days outstanding behind it), or `DONE 2 DAYS EARLY` / `TICKED 1 DAY LATER` (the tick did not land on this day — see *The two links* below). One mark at a time, in that precedence; never a signal colour, because adherence is behaviour and the signal palette marks biology.

**A row opens.** Its tap is the toggle; the trailing chevron (and a named VoiceOver action) pushes the item sheet, `app/mission-item.tsx`. Since 2026-09-25 the sheet holds **today's actions only** — *Skip today*, *Move today …*, *Remove from today*, *Unsnooze*, *Put back*, *Mark not done* — plus two doors: **Edit this item**, which opens the one protocol editor (`/protocol-edit?id=…&item=…`) with that item expanded and scrolled into view, and *Open ‹protocol›*. *Move today …* was *Move to …* until then; it moves this row on this day, and its name now says so, because the item's own time is set in the editor (docs/spikes/protocol-menus-compact.md, option A, the owner's choice).

**Completing a carried row settles every miss it stands for** (the owner, 2026-09-25: *"An item missed on two days shows up once, carried. When you do it: it settles both missed days (both marked late)."*). One carried row stands for every outstanding miss of its item; ticking it marks each of those days *done late* (`late_on`, plus `late_via` so the undo can find them), exactly as a skip of the same row already settled each of them as skipped. Un-ticking re-opens them all. No day's rate moves: a late completion earns no credit, as before.

**The two links under the mission — `PROTOCOLS ›` and `PLAN ›`** (2026-08-25, joined 2026-09-19). One `flex-row` of label-voice links, 44pt, neutral ink, no accent: Home's accent budget is the hero and the completion stamps, and a filled control under the list would compete with the one thing the screen exists to make you do.

- `PROTOCOLS ›` → `/protocols`, the thing that BUILT the day.
- `PLAN ›` → `app/mission-day.tsx`, the same mission asked of **another day** — six days forward (the reminder scheduler's own horizon) and back to the day the execution record begins.

**The row renders under an empty day too.** It sits outside the `planned` branch deliberately: an every-3-days stack has empty days by design, and those are exactly the days worth checking tomorrow on. Drawn only when the day had a plan, the one day that most needed them had neither.

**Home itself does not move.** The picker is on a pushed screen and not here, for two reasons that are the same reason from two sides: every section of Home answers *now* (§5 of CLAUDE.md), and the mission's day is a forward-clamped write target that must not move (`use-today-mission.ts`). The folio line still prints today.

### 4. AI Coach Daily Brief
- 3–6 sentence personalized summary
- Generated from last night’s data + today’s plan + longer trends
- Tone: calm, precise, slightly direct
- Tappable to open full chat

### 5. Minimal Live Metrics Strip
Only the highest-signal current numbers:
- Sleep last night (score + key stages)
- Current recovery / HRV context
- Steps or strain progress
- Next meal / hydration status (optional)

**A blank is one tap from a sync (2026-09-23).** A cell with no reading today becomes the Apple
Health sync in place of its em-dash. If the sync cannot run, the cell becomes a door to Settings
› Apple Health (sync switched off) or stays a plain blank (no HealthKit in the build). If Apple
Health sent none of that metric on the last pass, the cell says so, naming the cause when it is
known ("Garmin never sends this to Apple Health"), and the verb becomes "Sync again". It takes no
accent, and nothing is added around the grid. The full table is in `docs/wearables-subapp.md` §22.

### 6. Quick Actions Dock — ~~cut 2026-07-24~~
Originally: log something, chat with Coach, override modes, jump to Dashboard. *(Modes themselves were retired on 2026-09-19 — see Status above.)*

**Removed** (owner call). Three of its four buttons — Log, Coach, Data — were the tab bar sitting two inches above itself, and the fourth (Mode) was inert. The home screen ends at the metrics strip. Mode override needs a real home when the override model exists; it is not a dock button.

---

## Behavioral Rules

- The checklist must be achievable. Ruthlessly prioritize.
- Incomplete items from earlier in the day should surface intelligently.
- Support “imperfect days” gracefully (partial credit, a status you declare).
- Everything on this screen should be completable or actionable in ≤ 2 taps when possible.
- Never turn this screen into a dashboard.

---

## States to Design For

- Perfect execution day
- Low recovery day
- Travel day
- Sick / deload day
- Data-gappy day (missing wearables or labs)
- First-time / onboarding day

---

## Implementation Notes (v1)

- Start with static + rule-based generation of the checklist
- Move to AI-generated / AI-adjusted “Today’s Mission” once core data flows exist
- Mock data is fine for the first visual version
- Measure time-to-clarity: user should understand what to do within 3 seconds of opening the app

---

## Implementation Status

**Shipped:** `app/(tabs)/index.tsx` renders five sections, and **every one of them is now real** — nothing on this screen is mock.

- **Mission** — reads from and writes to on-device SQLite (`src/hooks/use-today-mission.ts` → repositories in `src/lib/db/`), generated from the user's own active protocols (`mission-generate.ts`).
- **Readiness + pillars + metrics** — derived from `wearable_data` (`useReadiness` → `src/lib/home/readiness.ts`: 30-day baselines, a ≥5-day evidence gate, documented thresholds, and an honest "No recovery signal yet" when the data isn't there). Two of the four pillars read something other than a wearable: **Strain** grades ARC's own logged sets, and **Nutrition** grades the day's meals against the user's versioned targets (below).
- **Coach brief** — the deterministic insights engine (`useDailyBrief` → `generateDailyBrief`), so it is real even offline.

Components live in `src/components/home/`; the pure mission derivation (sort + fold + hero) is in `src/lib/home/derive-mission.ts`.

> **`src/lib/home/mock-day.ts` was deleted (2026-08-07).** It was the last mock on this screen, surviving as the "no protocols yet" seed — and it was actively harmful: it planted six invented protocol names into the user's real `log_entries`, **two of them pre-marked completed**, so a fresh install opened on work that had never happened and `get_today_snapshot` reported that invented work to the Coach as genuinely done. The day is now only ever the user's own protocols and their own entries — and, since 2026-09-19, not even a status changes that: nothing in the deterministic layer adds or removes a mission item any more. Devices that already ran the old build still hold the planted rows; purging them is an owner call.

**Section order revised (2026-07-24, owner decision — supersedes the Layout order above for v1):** only the **date eyebrow** sits above the hero, so the first real element on screen is the action. The readiness block (verdict + pillar **segment bar**, option D from the mock-up round) moved **below** the hero as supporting evidence. Reviewed on a real device via the dev build.

**Shipped order:** date → hero → readiness → mission → Coach brief → metrics. Six sections became five when the quick actions dock was cut.

**No horizontal rules between sections (2026-07-24, owner call, after device review).** The first build separated the date and the metrics strip with hairlines. On a real screen a rule above and below one short block closes a box around it, and the owner read all three as "weird little boxes". Sections are now separated by whitespace only. Hairlines remain correct for **card edges** and **row separators inside a list** (mission rows) — the distinction is that those enclose something that genuinely is one object, whereas a page-slicing rule just adds furniture.

Key design decisions:

- **The hero card is derived, not authored.** "Do this next" is the first pending mission item in time order, so completing it advances the screen automatically — the checklist and the hero can never disagree. This is what makes the screen directive rather than a static mockup. *(Since 2026-10-21 the Coach's pass may put its own plan on top — see **Smart day** below. With no live plan, this rule is exactly what runs.)*
- **The accent colour is reserved for the hero.** Everything else is neutral ink. Restraint is what keeps this from becoming a dashboard.
- **Pillars render as a segment bar** (`readiness-strip.tsx`): four slim signal-coloured segments with labels beneath — more scannable than dots, still not a chart.
- **Chronological, with history that auto-collapses.** The mission is one time-sorted list (see §3); the only thing that ever folds is the run of already-finished items at the top, so the screen opens at *now*. Pending work is never hidden. `deriveMissionView` owns the sort and the fold; the list is dumb.
- **An empty day is stated, not disguised.** When the mission has no items, the hero slot renders `src/components/home/mission-empty.tsx` and the Mission section is omitted entirely — rather than the hero's "Today is handled" (a lie on a fresh install) or a "0 of 0" progress bar over nothing. Two variants: *no active protocols* → "Today has no plan yet" → **Build your first protocol**, which opens the Protocols hub (`/protocols`) — this doc said `/protocol-edit` until 2026-09-25, while the code had opened the hub since the first-run fix of 2026-08-08; *protocols exist but expand to nothing today* → "Your protocols put nothing on today" → **Open your protocols**. It takes over the hero's pine slot, so the screen's one-pine budget is unchanged.

**Status — BUILT 2026-09-19, revised 2026-09-23** (migration `0061`, replacing the mode control that stood here from 2026-08-01; the full record is `docs/information-architecture.md` §Status). Home carries **one** thing. It carried two — the owner's Q5(c) answered as *both* — until his note from the device on 2026-09-23: *"the message is there, but i think it would be better if the status button just changed to say 'Sick' or whatever the currently active status is."*

1. **One small target beside the date — the status door** — in the label voice, opening the five chips in a sheet (`src/components/status/status-control.tsx` → `src/components/status/status-rail.tsx`). It reads `STATUS` when nothing is on and the status itself when something is — `SICK`, `TRAVELING`, or `SICK +1` for several, the count in mono. Filled = on, outlined = off, the vocabulary the mode chip established; the word now says WHICH. That is what keeps a running status visible without opening anything. Five chips inlined on the folio row would be five controls competing with the one action this screen exists for; a door is one. **It is also the Coach tab's door** (since 2026-09-21, owner feedback from the device: *"buttons for the status thing on the coach tab need to be moved and put behind another button"*) — the same component, the same sheet, and since 2026-09-23 the same face: nothing is drawn beside it on either screen.
2. **The mono line above the hero is gone** (2026-09-19 → 2026-09-23). It read `Traveling since Sep 12 — skips excused · readiness baselines exclude 4 status days`, and once the door named the status it was the same fact twice, which CLAUDE.md §5 forbids. What only it said — the age, the excusal, the excluded baseline days, and the escalation to *"no recovery verdict until it ends"* once the exclusion is what stopped Recovery grading — is now the **header of the sheet the door opens**, in mono and in the same words. Tapping the line carried the re-ask to the Coach; that is now the door, then the on-chip. Neither the line nor the mode banner before it ever printed a DIRECTIVE ("Recover: sleep, fluids, rest.") — that hardcoded clinical layer is exactly what the retirement removed.

Home never sends a turn. A tap writes the `day_statuses` row FIRST and then carries the canned prompt to the Coach tab as a seeded `prompt` param — a status Home wrote that no prompt followed would be the old Modes failure under a new name. The write broadcasts (`src/lib/status/store.ts`), so the door re-reads: a sheet presented over Home never costs Home its focus. (The readiness view stopped listening on 2026-09-23 — nothing it draws moves when a status starts or ends today, and the sheet derives its own count when it opens.)

**An open workout — BUILT 2026-09-23** (no migration; `docs/exercise-subapp.md` §14). Leaving the live logger stopped discarding the session (owner: *"confirm in progress workouts not getting cleared, should be same for going to rest of the app"*), so a session can now be left open on purpose as well as by an iOS kill — and Home is where the app lands after one. When the live draft slot holds a session — from its first exercise, typed into or not — **one row sits under the status line**: `Workout in progress · 3 sets done · started 14:02` (no count until a set is stamped), mono and muted, with `RESUME ›` in the label voice. It takes the status line's register and not a device, for the reason that line does: an open session is a fact about now, and CLAUDE.md §5 allows Home one hero. It states the start as a clock time rather than an elapsed count because Home does not tick; a session from an earlier day says `started 2 days ago` instead. 44pt, because it is a door; no accent. Zero height on every day without one. The Train hub's **Session in progress** card stays the full surface (both loggers, resume or discard); the free-form logger's draft is deliberately not on Home — a past session being typed up is not a fact about now.

**First-run state — BUILT 2026-08-07** (`mission-empty.tsx`, above). `useTodayMission` also gained `useFocusEffect(refresh)`, so creating a first protocol and coming back to Home fills the day immediately instead of waiting for a background/foreground cycle. ⚠️ **Verified by typecheck, lint and headless tests only — it has never been rendered on a device.** Per the project's standing rule (verify on device, not web), check it on hardware before calling it done.

**The Plan screen — BUILT 2026-09-19** (`app/mission-day.tsx`, no migration; `docs/spikes/mission-day-picker-and-future-checkoff.md`). The mission on a day other than today, pushed from `PLAN ›`. Three kinds of day and they behave differently:

- **Today** is the committed rows, opened through `arriveDay` — the picker is itself a way to open a day, so a day that was committed ahead and has since arrived is converted here as well as on Home.
- **A day ahead** (up to `MISSION_HORIZON_DAYS = 6`) is **computed on view, and looking writes nothing** — no `daily_logs` row, no entry. The first tick commits the whole day and ticks that row in one transaction; un-ticking the last tick un-commits it. It is **tick-only**: a skip ahead would be a permanent suppression, and a remove ahead a tombstone on a plan that may still change. A tick ahead stamps `value.done_on` with the day of the tap, so under `checkoff_mode = 'adjusting'` the every-N-days clock re-bases on the day the item was actually done.
- **A past day** renders what it holds, and inside the carry window (seven days) a row can be **backfilled** — ticked on its own day, stamped with the day of the tap, shown as *ticked N days later*. Three guards ship with the gesture: a **carried copy** is refused (the debt is live on today's mission, where the gesture belongs), a row a copy has **already settled** is refused (it would count the item done twice and silently drop the *done late* annotation), and **beyond seven days** the day is the record. Each refusal says so in one serif line — never a checkbox that quietly does nothing.

**A day committed ahead never goes stale.** Every seam that changes what a day should hold now calls `rederiveMissionFromToday`, and every status write calls `rederiveDaysAhead` behind a one-query gate. A committed-ahead day that passes **unopened** enters no adherence rate and creates no debt (`NOT_UNSEEN_SQL`), which is 0050's invariant held: using a feature can never make a rate look worse.

**Travel / sick / deload** are handled by **Modes**, not by bespoke Home states — see the mode control above.

**Travel / sick / injured** are handled by **Status**, not by bespoke Home states — see above. A **deload** is handled by neither: it is a change to the training plan, made with `update_protocol`, and never a status.

**Not yet built:** the **data-gappy** state. The Home brief IS status-aware as of 2026-09-19 — an excusing status short-circuits its cadence-nagging branch, because the brief is the one surface that would otherwise spend a sick day contradicting what the user just said. A NON-excusing status does not silence it: it excused nothing.

---

## Smart day — the Coach plans the top of the day (0067, 2026-10-21)

**BUILT 2026-10-21, headless only** (items 77/78; plan of record `docs/spikes/smart-day.md`, whose rule-made prompts the owner struck). His correction, verbatim: *"none of this should be hard-coded. a 'weigh-in' reminder is not what we want. we want an intelligent assistant/coach who reminds you to weigh in when it thinks you need that reminder."* So no rule puts anything at the top of Home. The split is:

- **Code gathers facts** (`src/lib/home/day-facts.ts`, pure): the open mission rows with their times, the last weigh-in and how often he weighs in, the last meal and today's intake, the wake time from last night's sleep, workouts finished and the live session, saved workouts, and the open loops (reminders past their floor, appointments within 7 days, screenings due, experiments ready). No fact implies an action, and a test fails if a line reads like an instruction. It **never reads a status.**
- **The Coach decides.** The coach pass (daily, evening, check-ins, signals) gets those facts as one delimited block in its own user message (`=== Top of Home ===`, `src/lib/home/plan-lines.ts`), plus a 14-day count of what became of its earlier items, and may end its reply with up to **three** strict lines: `PLAN PIN <m-tag> [UNTIL HH:MM] | reason` to put an existing row first, or `PLAN DO <action> [tag] [UNTIL HH:MM] | title | reason` to author a **Coach item** that opens one of ten fixed destinations (log weight, log a meal, water, start a saved workout, resume the session, Train, a reminder, an experiment, screenings, the Coach thread). Code validates every line against the tags that pass was shown and drops junk (unknown action, unknown or wrong-kind tag, stale `UNTIL`, a title over 40 or a reason over 90 characters, a fourth item) — dropped, never repaired. The block costs the pass about 370 tokens of fixed instructions plus the day's facts (~500 tokens on a three-row day); it is outside the chat system prompt, the tool schemas and both §6 ceilings.
- **Home shows it** (`useDayPlan`, `src/hooks/use-day-plan.ts`). The hero is the first LIVE plan item: a Coach item draws as `CoachItemHero` (`COACH · DO THIS NEXT`, `NOT COUNTED`, the destination as the primary button, `Dismiss`); a pinned row is the ordinary hero with Done/Snooze/Skip, tagged `· COACH`, its italic line replaced by the Coach's reason. Every reason is marked as the Coach's (a `COACH` label in front, spoken "The Coach: …"). The checklist draws each Coach item as an **uncounted row** (`coach-item-row.tsx`) at the head of the open rows, with an arrow where the checkbox would be, `COACH · NOT COUNTED` in the category slot, and a ×.
- **A Coach item is never a mission row.** It is not in `log_entries`, never in "N of M", never in the tick strip, and the adherence ledger cannot see it (a test holds `listMission`, `missionDailySeries`, `missionAdherence` and `protocolAdherence` byte-identical with a plan and its history on disk). It **clears** when its data arrives (a weight, a meal, water, a session started or saved, the reminder done — data from before the plan does not count), when tapped (the `open_*` doors with no data of their own), when dismissed, when its `UNTIL` passes or its day ends, or when the next plan replaces it. A pinned row clears when it is ticked or skipped. Those two — data arriving, a pinned row's tick — are re-read from the record every time, so an Undo puts the item back; they are recorded as `done` only when the plan closes (its day settles, judged against that day's own record, or the next pass replaces it). `docs/spikes/smart-day.md` › *Review fixes* has the reasoning.
- **Without a live plan Home is exactly today's behaviour** — offline, no key, no pass yet, every item cleared. `homeTop` then returns `deriveMissionView().next`, and the render suite (§41) compares a no-plan Home and a plan-cleared Home as whole strings.
- **One definition of the top.** `homeTop` (`src/lib/home/day-plan.ts`) is what the hero renders, what the checklist marks, and what the Coach's state block names (`turn-context.ts`'s `Mission: … · next:` — which until now named the first `pending` row and so ignored snoozes and `partial` rows).

**Learning (0067 `day_plan_events`).** One row per thing that happened to one plan item — `shown`, `started` (tapped), `dismissed`, `done`, `expired`, `replaced` — with the plan that produced it, written `INSERT OR IGNORE` against a (plan, item, event) unique index. The pass is told the last 14 days as counts (*"4 shown, 2 acted on (2 done), 1 dismissed … By kind (shown/acted on): log_weight 2/2 · log_meal 1/0"*). Nothing in code reads them to change anything: no item kind switches itself off, nothing is re-ranked. What a run of dismissals means is the Coach's call.

**What only a phone can settle:** whether the hero changing under his thumb when data lands reads as responsive or as churn; whether the Coach (Haiku) writes plans worth following or just restates time order; whether `NOT COUNTED` and the arrow read as "not a checkbox" at 375 pt; and whether a dismissed item coming back on the next pass reads as nagging.

---

## The Nutrition pillar — direction-aware bands on a pace curve (C7, 2026-09-14)

The third cell of the readiness strip was the one the owner said had stopped earning its place: *"It provides almost no value right now; it only triggers late in the day and doesn't take in account my full goal (currently, exceeding my calorie goal is a good thing)."* Two complaints, both true of the code — before 20:00 exactly two things could produce a grade (a >10% overshoot, or a protein target already met), and the calorie band was `Math.abs`, so a bulking day at 2,800 on a 2,400 target read as a fault.

The design round is `docs/spikes/nutrition-verdict.md` (Model A, approved); the Eat-tab side of it — where the goal direction is set — is `docs/nutrition-subapp.md` §12f. **No migration**, no model call: this pillar stays deterministic, so Home renders it on a plane with no key.

### The two constants, which are the specification

**The bands.** Gaining: **+20% optimal · +35% good · +50% caution · beyond that poor**, and the mirror image for cutting (under target is the point, over it is the fault). Maintaining is symmetric and is *exactly* the band this pillar graded with before C7 — which is what makes `maintain` the no-change default for a profile that never opens the setting. The loose side is deliberately not unbounded: a 3,700-kcal day on a 2,400 target is a binge whatever the goal, and a pillar that says `optimal` to anything above target has stopped being an instrument.

**The pace curve.** How much of the day's target a normal day has taken by each hour: **~15% by 10:00 · 40% by 13:00 · 85% by 19:00**, with the day closed at 21:00, linearly interpolated and nowhere else. The pillar therefore **transmits from mid-morning** instead of from dinner — the first complaint, answered as a number: 500 kcal of 2,400 at 11:00 used to read `unknown / day in progress` and now reads a grade.

Both tables live in `src/lib/home/readiness.ts` (`KCAL_BANDS`, `PACE_ANCHORS`) and are pinned row by row in `db/readiness.test.mjs` §10. Retuning either means editing the table and saying so — the discipline `strainLevel`'s ladder already sets.

### What it grades, and why not the obvious thing

The number both halves are graded on is the **projected end-of-day ratio if the rest of the day goes to plan** — `(eaten + the share still expected) ÷ target` — and *not* `eaten ÷ expected-by-now`. The naive ratio has a tiny denominator in the morning and explodes: a 700-kcal breakfast at 10:00 is 1.94× the 360 kcal expected by then, which lands in `poor` in every direction. A 700-kcal breakfast is not a bad day; it is a breakfast. Measuring the gap as a share of the day's whole budget keeps one constant denominator all day, and at the close the expression collapses to plain `eaten ÷ target`, so the band table means exactly what it says about a finished day.

**Protein weighs alongside calories**, and the rule is one sentence in each direction: a **hit** protein target lifts a borderline calorie reading one step (`good` → `optimal`, `caution` → `good`) and cannot rescue a `poor` one; a **missed** one caps the pillar at protein's own level, via the same `worse()` every other pillar uses. Carbs, fat and fiber are not graded — a four-way `worse()` reads amber on nearly every real day, and composition belongs on the Eat tab's bars where it can be seen without being judged.

### The pillar says what it graded against

The note is a measuring sentence, not encouragement, and it always names the pace it judged: *"On pace — 1,140 of ~1,250 expected by 13:00"*. The `~` is not decoration — the expected figure is a point on an assumed curve, and once the day closes there is nothing approximate left, so the clause switches to the flat day figure. The direction is named **only when it changed the reading** (`strainNote`'s discipline): *"Over target — 2,800 of 2,400 kcal for the day · ahead of target, which is the point while gaining"*. So is protein, and only when it lifted or capped.

### The four states that are not a grade

- **Timezone changed today** → `unknown`, *"timezone changed today — not graded"*. A 31-hour day cannot be judged against a 24-hour target (`docs/spikes/timezone-days.md` §7 Q2(b): better quiet than clever). The marker itself is D4's (`0053`, another branch); the seam here is one predicate, `isTimezoneChangedDay(db, date)`, honestly false until it lands.
- **No targets set** → `unknown`, and it names the fix. Never an invented denominator.
- **Nothing logged** → `unknown`, reading differently once the day has closed.
- **Before 10:00** → `unknown`, *"nothing expected yet — the pace clock starts at 10:00"*. The denominator would be zero and a verdict built on it would be manufactured.

Every "now" here is the **local** clock measured against the **logical** day (`src/lib/db/date.ts`), so with a 04:00 boundary a 02:00 instant is the end of that day and not the small hours of the next.

**The design firewall is unchanged.** These are signal colours on a biological reading; the pillar takes `signal-*` exactly as it did, and the Eat tab's own bars (C6) take the accent. Nothing in this change touches the strip's drawing.

**Device-only:** the note is now up to three clauses and can run to two wrapped lines at 11px serif under a four-cell strip — the one thing typecheck and the headless tests cannot judge.

## The Coach card, round 4 (C3, C5, 2026-12-11)

The Coach block is **one line plus what waits on him**. The line is the pass's note when there is one, else the first line of the model's brief. Pending drafts show under it with Approve/Decline (today's under "For your approval", the weekly review's under "Decisions for the week ahead") and are never folded. The rest of the brief and "Your week" fold behind **More** (open from the start only when there is no line to lead with). An answered draft leaves Home at once; its one-line record stays in the thread.

The **rule-made fallback brief is gone from Home** (`coach-brief.tsx` and `use-daily-brief.ts` deleted). `generateDailyBrief` stays: the Coach's turn context and `get_today_snapshot` read it. On a day the pass said nothing, Home says nothing from the Coach.
