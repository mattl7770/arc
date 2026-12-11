# The Coach domain registry

**Built 2026-09-19.** Implements Phases 0–2 of `docs/spikes/coach-whole-app-access.md`.
**Deletion widened 2026-09-23** to follow the screens (§10a; ADR in `docs/decisions.md`).
**Parity answers 2026-09-25** (§10b): memories, knowledge and the Log tab's captures deletable; a
catalog food deletable on its screen too; a load basis correctable; meals combinable.
**Notification controls 2026-09-25** (§10c): Settings › Coach's nudges switch, quiet hours and
morning check-in are settings fields; a planned nudge is cancellable, as on the Coach tab. The
check-in's follow-quiet-hours rule (2026-09-26) is a fifth field.
**Captures editable 2026-09-26** (§10d): a Log-tab capture is corrected on the Log tab and through
`edit_record`, by one function; the last CANNOT line about logged rows is gone.
Spec of record for `src/lib/ai/domains/*` and `src/lib/ai/tools/record-tools.ts`.
Read this before adding a domain, a field, or a removal policy.

---

## 1. What it is, and why it is not sixty-eight tools

The owner's direction was *"basically the entire app should be accessible for reading and writing
for the coach"* (`docs/backlog-2026-09.md:66`). The audit found ~68 gaps: repository functions the
screens call that no tool could reach.

A bespoke tool per gap prices at **~14,000 tokens** of cached prefix at the registry's mean of 210 —
more than the entire existing toolbox, against a ceiling of 9,250 with 17 tokens of headroom. It is
not affordable, and it was never the right shape: sixty-eight descriptions restating one rule is the
duplication `db/coach-eval.test.mjs` §6 exists to punish.

So the app is described **once, in TypeScript**, as a list of DOMAINS, and three generic tools read
that description. What varies per domain — its fields, how each is validated, what the confirmation
card says, whether a row may be removed at all — costs nothing on the wire and is headless-testable
against real SQLite (`db/coach-domains.test.mjs`).

## 2. The principle

> **Parity with the screens, through the repositories, never past them.**
> A domain the user can read on a screen is readable; a change the user can make on a screen is
> proposable; a deletion the user can make on a screen is proposable too, behind a card that names
> what goes.

The last clause read *"…is the Coach's only where it is undo, not history"* until 2026-09-23, when
the owner reversed it (§10a). Deletion now obeys the same rule as every other act.

Every `read`, `edit`, `create` and `remove` in the registry calls the same repository function the
matching screen calls. **No entry writes SQL**, and there is no `run_query` tool — the audit rejected
one outright, because a card cannot say what arbitrary SQL will do. That is what makes the day
boundary (`src/lib/db/date.ts`), unit conversion, tombstones, provenance columns and every `CHECK`
*inherited* rather than re-implemented. Whatever the repository refuses, the tool refuses.

Parity covers what the screen does **after** the repository call, too. The protocol Settings sheet
saved through `reviseProtocol` and then re-derived today; the `protocols` domain's `edit` did only
the first half until 2026-09-23, so a pause or a carry-over change made through the Coach reached
today's mission the next morning. It now calls `rederiveMissionFromToday` after the write, exactly
as the sheet does: a pause takes the protocol's untouched rows off today, and anything already done
or skipped stays. That added no schema or description, so no tokens (`db/coach-levers.test.mjs` R7).

Since 2026-09-25 the sheet is gone (`docs/spikes/protocol-menus-compact.md`, option A): every
protocol fact is edited in one form, and pausing is a row on the protocol page. The domain follows
both:

- A change to `is_active` calls that row's own function, `setProtocolRunning`
  (`src/lib/protocols/pause.ts`: `setActive`, re-derive today, re-sync reminders).
- Every other field goes through the form's own save, `saveProtocolEdit`, with the live document as
  both base and content, so no version is minted. It writes only the columns the patch changed, and
  never `is_active`, so a rename can never flip the flag. A never-anchored phase clock is anchored
  by the re-derive that follows, to the turn's day, as the form's save does.

`reviseProtocol`, the second writer the domain used to call, had no screen caller left and is
deleted (`db/coach-levers.test.mjs` R7b, `db/protocols.test.mjs` §12). Still no tokens.

## 3. The shape of a domain

`src/lib/ai/domains/types.ts` is the contract. A `CoachDomainEntry` carries:

| Field | What it is |
| --- | --- |
| `key` | the enum value the model writes (`reminders`, `experiments`, …) |
| `label` | what the user calls it — the noun in every error and card |
| `resolve(db, id, ctx)` | id → a `DomainRow`, **throwing** when unknown, with a message naming the read that hands ids out. A bare id must never reach the user |
| `fields` | name → `{ parse, editable, requiredOnCreate?, note }` |
| `read` | `{ kind: 'bespoke', via }`, `{ kind: 'list', run }` or `{ kind: 'compute', needs, run }` |
| `edit?` | apply a validated patch — **read-modify-write, always** |
| `create?` / `createVia?` | a create path, or the bespoke tool that owns it |
| `summarize(args)` | the one human line the confirmation card shows |
| `selfEvident?(args)` | short card vs long. **Absent means long** |
| `remove?` | `hard` (with `gone`, the card's date-and-figures line, and `run`, the screen's own delete) \| `refuse` (with `because`, naming where the row lives). Every domain that holds rows declares one |
| `retires?` | the `UNCOVERED_DOMAINS` lines this entry makes false |

A `DomainRow` is `{ id, name, values, raw }`. `values` is load-bearing twice over: it is the "was X"
half of the card, and it is what the staleness guard re-reads.

### Three enums, three different subsets

- **`query_records`** takes domains with **no bespoke read**. A domain a registered tool already
  reads is *absent from the enum*, so the schema itself steers the model to `get_protocols` rather
  than leaving two paths to one answer and a rule in the prompt about which to prefer.
- **`edit_record`** takes domains that can be patched or created.
- **`delete_record`** takes the `hard` set — the domains whose screen offers a delete — so the
  schema refuses the rest at zero round trips. Deletion is a separate tool on purpose: **a removal
  must never be a *value* the model can set in passing.**

## 4. The rails a generic write passes through

1. **`readOnly: false`** — every call suspends the agentic loop until `confirmWrite` resolves. With
   no gate present, every write is declined. **The generic tools never save at once:** `edit_record`
   and `delete_record` declare no `autoApprove`, so the 2026-10-21 exception (simple logs a user
   states in chat save with an Undo — `docs/decisions.md`, "Simple logs save at once, with Undo")
   reaches only five bespoke log tools, and every edit or removal here keeps its card.
2. **The card is built from validated input, with every id resolved to what it names**, and it
   throws at card time for any knowable failure. The recurring-reminder refusal moved here from
   `complete_reminder`'s `execute` — one Approve tap earlier than the old tool refused it.
3. **Read-modify-write, always.** A field the patch omits is preserved, never cleared.
   `replaceWorkout` deletes every set and re-inserts its argument, so a literal patch omitting
   `sets` would wipe a session behind a card that did not say so. `content` is excluded from the
   protocol domain's edit for the same reason.
4. **The staleness re-read.** The card is drawn *before* `await confirmWrite`, and the row can move
   inside that window — a Health sync, the pending-estimate drain, a carry-over re-derive, or the
   user editing the same row on its own screen. `edit_record` records the values the card printed
   (`CoachToolContext.card`) and re-reads them past the gate; a mismatch **throws**:

   > `status changed while the card was open (was active, now completed). Nothing written. Read it again and propose once more.`

   A throw means no receipt is minted (receipts live past `execute`), the thread shows the chip with
   no receipt, and the model re-proposes once against a fresh card.

   `delete_record` re-reads the same values **and the whole line the card printed**, because a
   removal card prints figures that are not fields — a meal's kcal, a session's sets, a protocol's
   version count. A line that no longer matches refuses, quoting both:

   > `That meal changed while the card was open (the card said "Delete meal "Pasta" — 2026-09-23 20:00 · 700 kcal", it now reads "… 640 kcal"). Nothing deleted. Read it again and propose once more.`

   A row deleted on its own screen while the card was open refuses too (`No meal with id …`), so the
   Coach never mints a receipt for a removal the user made by hand.

   **`edit_record` re-reads the printed line as well, since 2026-09-25** — after the values, so a
   value's own message still wins wherever there is one. The combine (§10b) needed it: its card
   prints every meal it folds in, and the other meals are not values of the row being edited, so a
   re-portioned soup could otherwise ride through the gate unseen:

   > `That meal changed while the card was open (the card said "Combine 2 meals on … 12:45 Soup, 150 kcal …", it now reads "… 12:45 Soup, 210 kcal …"). Nothing written. Read it again and propose once more.`
5. **The receipt** is the card line the user approved, recorded in `ai_messages.tool_calls`. It is
   unforgeable by prose, and it survives a tool being retired.
6. **The Undo of a simple log runs `delete_record`'s path (2026-10-21).** A log that saved at once
   declares the domain that removes it (`undoDomain`: `captures`, or `meals`), and its Undo is that
   domain's `remove.run` — the Log tab's × and the meal screen's Delete — through `runGatedTool`
   with `delete_record` itself. The staleness reference is the **removal card drawn at the save**:
   the Undo redraws it and refuses unless it is the same line, then the delete's own re-read runs
   past the gate as for any removal. So an Undo is parity, not a new delete: whatever the screen
   refuses, it refuses, and a row edited since it saved stays.

## 5. `fields` is the registry's first open schema

Every other `inputSchema` in `src/lib/ai/tools/` ends `additionalProperties: false`. The outer
object of `edit_record` keeps it; **`fields` alone** is a bare `{ type: 'object' }`.

The alternative is 26 domains × ~25 tokens of field vocabulary in a cached prefix with single-digit
headroom. The model learns the vocabulary three cheaper ways, all of them warm: the tool's own
description (one field and its values per domain), `query_records` called with no filter (which
returns each domain's `fields`), and the unknown-field error, which **names the set** it should have
chosen from.

## 6. Prefer the specific tool — enforced in the parser

A domain whose act has a bespoke tool registers no generic path for that act. Every Phase-1 domain
declares `createVia`, and `edit_record` without an `id` refuses naming that tool. The doctrine
bullet in the system prompt is the model's copy of the rule; **the parser is the rule.**

What stays bespoke, permanently: every tool whose input is not a flat patch — the versioned
documents (`update_protocol`, `set_nutrition_targets`), the batches (`adjust_today`,
`complete_grocery_items`), the composites, `set_reminder`'s pinned day, `log_screening_done`'s
roll-forward, and `save_knowledge_entry`, whose `id` rewrites an entry *whole* rather than patching
it.

## 7. Off-limits, permanently

Not registrable, asserted absent by a predicate test (`db/coach-domains.test.mjs` §4): the API key
and model choice; backups; the app lock; the Health sync toggle; **device-ingested rows**
(`wearable_data WHERE source_raw_id IS NOT NULL`, and the `body_metrics` rows the Health upsert
owns) — not the tables, which `log_metric` already writes; **the shipped reference pack**, which is
not a row this registry can address at all, because it lives in `knowledge_chunks WHERE source =
'arc-longevity-v1' AND entry_id IS NULL` and the knowledge domain reads `knowledge_entries`, so a
pack chunk's id is simply an unknown id; workout drafts, the pending-estimate queue, the timezone
observer's rows, the conversation store; and any URL fetch.

**Hard deletion of memories and knowledge left this list on 2026-09-25** (§10b). It survived the
2026-09-23 widening on the ground that the archive is the Coach's "forget that" and a hard delete
would be a second tool for it; the owner's answer was *"Open memories and knowledge only."* The
archive stays the ordinary, restorable answer. The delete is for a row the user wants gone, through
the function each screen calls.

**Day modes are not a domain.** They were retired in 0061 and their repository is a read-only shim
over frozen history. Mission rows are not a domain either — they are `adjust_today`'s.

## 8. The fold (Commit A, 2026-09-19)

Six tools retired into `edit_record`, because each executed one `UPDATE … SET status`:

| Retired tool | Now | Card, verbatim |
| --- | --- | --- |
| `complete_reminder` | `reminders` `status: done` | `Mark reminder "X" done` |
| `dismiss_reminder` | `reminders` `status: dismissed` | `Dismiss reminder "X"` |
| `complete_experiment` | `experiments` `status: concluded` + `conclusion` | `Conclude experiment "X"` |
| `abandon_experiment` | `experiments` `status: abandoned` + `reason` | `Abandon experiment "X" — <reason>` |
| `forget` | `memories` `status: archived` | `Forget: "…"` |
| `retire_knowledge_entry` | `knowledge` `status: archived` | `Retire entry "X"` |

**970 tokens out, 216 in.** This is what funds the registry: no ceiling was raised, and the prefix
*shrinks*.

### What it costs, plainly

- **The chip row loses six verbs.** `humanizeToolName` runs on the tool name, so all six read "edit
  record" under a reply. The **receipt** survives for every write since receipts existed, so the
  audit trail still says "Dismiss reminder …".
- **`RETIRED_WRITE_NAMES` is required.** `isWriteTool` answers via `toolByName`, so a persisted row
  naming a retired tool would be classified as a *read* and drop out of the "these changes landed"
  line — in a thread where that line is the only record the change happened. The set is in
  `src/lib/ai/tools/index.ts` and the suite asserts every name in it still answers true.
- **Two behavioural rails left their descriptions.** `complete_reminder`'s recurring rule and
  `abandon_experiment`'s abandon-not-conclude rule existed *only* there. They now ride the read
  payloads that hand out the ids — `list_reminders` and `get_experiments`, each emitted **only when
  it is true of this device** — behind card-time refusals. Result fields are not in the ceiling
  budget; descriptions are. What is lost: the rail is read on the turn it applies rather than held
  in the prefix, and a model that skips the read meets the throw and spends one round trip.
- **It reverses C14's separate-tool call for `retire_knowledge_entry`**, and narrowly. C14's *card*
  argument the fold keeps exactly. C14's *schema* argument was that a `retire: true` flag on
  `save_knowledge_entry` would force `title` and `body` optional, so a create could arrive bodiless.
  `edit_record` is not that flag: it has no create path into the knowledge domain at all.

## 9. `query_records` (Commit B, 2026-09-19) — fifteen domains

| Domain | Read | What it closed |
| --- | --- | --- |
| `meals` | list, by day, items on a single-id call | `get_nutrition_summary` gave totals and the snapshot gave today. "What was in yesterday's lunch" had no answer |
| `food_catalog` | list, `query` searches | a CANNOT line |
| `meal_templates` | list | the same CANNOT line |
| `micronutrients` | **compute**, `id` = a day | the same CANNOT line |
| `water` | list, by day, one row per tap | `get_metric_series water` gave totals only; an entry had no id |
| `captures` | list, by day (`listEntriesOn`, new beside `listTodayEntries`) | the log tools always backdated and nothing could read a past day back |
| `protocol_adherence` | **compute**, `id` = protocol slug, from/to | the Protocols screen's own computation |
| `exercise_stats` | **compute**, `id` = exercise id or name | personal records, e1RM series, recent top sets |
| `exercise_catalog` | list, `query` searches | names resolved inside `log_workout` and nowhere else |
| `saved_workouts` | list, exercises on a single-id call | a CANNOT line; the parked Modes revamp assumes this |
| `protocol_versions` | list, `id` = protocol slug | `get_protocols` returns the LIVE version only |
| `lab_reports` | list | narrowed a CANNOT line to the PDF and the files |
| `knowledge` | list, `query` searches | browse — `search_history` finds, nothing listed |
| `progress_photos` | list, metadata + reading summaries | a CANNOT line (Q4a). **No pixels** |
| `reports` | list | a CANNOT line (Q4a). The list only; generation stays on its screen |

Four coverage lines left `UNCOVERED_DOMAINS` and one narrowed, which is **−40 prompt tokens**, and
one label was added for all fifteen (+12): the keys are already on the wire, in the enum.

**The discovery call.** `query_records { domain }` with no filter returns that domain's `fields`,
whether it is `editable`, which tool creates there, and whether it is `removable`. This is where
the field vocabulary lives instead of the cached prompt: the alternative is 26 domains × ~25 tokens
in a prefix with single-digit headroom.

**The unattended pass does not get it** (`PASS_EXCLUDED_TOOLS`). Haiku's selection over a
fifteen-key enum is unmeasured, a discovery call would spend one of the pass's eight round trips and
re-bill the ~1.4k uncached state block, and the pass is triage over curated reads. The pass prefix is
therefore carries the same eighteen read tools it always did (3,376 tokens of schema). The prefix
itself moves only with the system prompt, which SHRANK: 7,076 on main → 7,027 here, still ~2,900
clear of Haiku's 4,096-token cache floor, which the pass's whole economics depend on.

## 10. The writes (Commit C, 2026-09-19) — twenty-six domains

`edit_record` reaches **19** (18 until 2026-09-25, when `nudges` joined it — §10c); `delete_record`
reaches **15** (11 until 2026-09-23, when `protocols` joined it; 12 until 2026-09-25, when memories,
knowledge and captures did — §10b). The registry holds **27** domains since `nudges`. The two sets
are different on purpose.

| Domain | Editable | Removable | Why |
| --- | --- | --- | --- |
| `meals` | name, date, time, notes · **`combine_with`** (2026-09-25) | hard (was **own**) | macros are read-only: an itemized total is the sum of its items and must not disagree with them. A combine is the Eat tab's `combineMeals` (§10b) |
| `workouts` | kind, date, duration, notes, `away` | hard (was **own**) | `sets` is not a field — `replaceWorkout` deletes and re-inserts them |
| `water` | ml | hard | manual rows only; a device row refuses at resolve |
| `food_catalog` | name, brand, per-100 macros, basis, favourite | hard | `meal_items.food_id` is SET NULL and every item carries its own snapshot. **Parity with a screen since 2026-10-21:** Add food's pencil and the scanner's *Edit this food* open `food-new.tsx?id=`, which saves through the same `updateFood`. An Open Food Facts row whose contents an edit changes becomes `user` inside `updateFood` — from either side — so a background re-fetch (`refreshOffFood`) never overwrites the correction |
| `meal_templates` | name, notes | hard | a stamp, never a record of a day |
| `saved_workouts` | name | hard | `workouts.routine_id` is SET NULL |
| `exercise_catalog` | `status: archived` · **`loadBasis`** (2026-09-25) | refuse | `routine_exercises` CASCADES, so archive is the only safe retirement. The basis is the chooser's `setExerciseLoadBasis` (§10b) |
| `recipes` | title, servings, notes, favourite | hard | `meals.recipe_id` and `grocery_items.recipe_id` are SET NULL |
| `grocery` | name, qty, `status` (incl. **uncheck**), staple | hard | a working list |
| `screenings` | name, category, notes, next_due · **create** | hard (= untrack) | `interval_months` stays off the Coach — a clinical decision |
| `appointments` | title, provider, when, location, notes, status · **create** | hard | a booking that never happened is not a day |
| `muscle_anchors` | freshness | hard (= clear) | an override of a derived figure |
| `protocols` | name, type, description, active, carry-over, check-off mode, start date | hard (was **refuse**) | `content` is not a field: `update_protocol` takes the complete set |
| `settings` | date of birth, sex, five units, day boundary, goal direction, water target · **`nudges_enabled`, `quiet_start`, `quiet_end`, `checkin_time`** (2026-09-25) · **`checkin_follows_quiet`** (2026-09-26) | — | Q3(a). The API key, app lock, Health sync and backups are **not here**. The notification controls are Settings › Coach's `saveNudgeSettings` (§10c) |
| reminders · experiments | `status` | refuse | the Commit A fold; the status IS the removal |
| `nudges` | `status: cancelled` (2026-09-25) | refuse | the Coach tab's Cancel, `cancelNudge`; the row stays, marked cancelled (§10c) |
| memories · knowledge | `status` | hard (was **refuse**, 2026-09-25) | the archive is still the restorable answer; the delete is each screen's own (§10b) |
| `captures` | **`text`, `value`, `severity`** (2026-09-26) | hard (was **refuse**, 2026-09-25) | the Log tab's × and its editor — record and Apple Health copy, one function each (§10b, §10d) |

**`own` WAS the undo, and it is gone** (2026-09-23, §10a). It derived "did this thread's Coach write
it?" from `ai_messages.tool_calls` (`idsWrittenInConversation`, with `conversationId` threaded into
every tool's context for it). Both are deleted rather than left dormant: nothing reads them, and a
revert of the 2026-09-23 commit restores them whole.

**Q2(b) superseded a shipped rule**, and its ADR in `docs/decisions.md` records how far: correction
is not rewriting. Its other half — *deletion is undo* — is itself superseded by the 2026-09-23 ADR.
Mission rows are still `adjust_today`'s alone. A logged metric or capture was untouchable by
*parity* until 2026-09-25, when the Log tab gained a delete (§10b); it still has no edit, on the
screen or here — a wrong reading is deleted and logged again.

## 10a. Deletion by parity (2026-09-23)

The owner, on a device check that asked the Coach to delete something it had just written and then
something he had logged himself (*the first should work, the second must be refused*):

> *"coach should actually be able to delete both. guardrails of needing approval should be in place
> but the coach should just be intelligent enough to only delete the right things when it is
> supposed to"*

So deletion follows the principle every other act follows: **what a screen can delete, the Coach may
delete, through the function that screen calls, behind the card.** There is no rule about which
rows or when — that is the model's judgment, and the user's Approve. The card is the whole
guardrail, so it is held to four things, each asserted in `db/coach-domains.test.mjs` §4d and §6:

1. **It says exactly what goes** — the row's name, its day, and its figures, from the domain's
   `gone` (`Delete meal "Salmon bowl" — 2026-09-23 12:30 · 700 kcal · P 45g · C 60g · F 20g ·
   2 items · 1 photo`). Its consequence lane says the row is deleted from the record and that there
   is no undo (*"for good"* was cut 2026-09-25 as a second statement of the same permanence).
2. **It is re-read past the gate** — values and printed line both (§4). A moved row refuses.
3. **It is never the brief card and never approved on anyone's behalf.** `confirmMeta` is
   `{ kind: 'delete', selfEvident: false }` for every call; with no gate present the service
   declines. One call removes one row — nothing batches a removal into another write's card.
4. **It CASCADES only into the row's own parts** — items, sets, photos, versions — which the card
   counts. Every other reference is SET NULL, walked over every table (so a future CASCADE fails the
   suite).

### The walk — every domain, and every screen delete in `app/`

| Domain | The screen that deletes it | Function | Now | Why |
| --- | --- | --- | --- | --- |
| `meals` | Eat › meal, *Delete this meal* (`meal-detail.tsx`) | `deleteMealWithPhotos` | **allowed** (was own) | the screen's function, not bare `deleteMeal`: the CASCADE takes photo rows and leaves the files |
| `workouts` | Train › session, *Delete session* (`workout-live.tsx`) | `deleteWorkout` | **allowed** (was own) | sets are its own parts; the watch's paired session stays |
| `water` | Water, *Remove* (`water.tsx`); the Log tab's quick-add undo | `removeWaterCapture` (edits: `editWaterCapture`) — the row, then its published sample in Apple Health | allowed | manual rows only — a device row refuses at resolve |
| `protocols` | the protocol editor, *Delete protocol* (`protocol-edit.tsx`; `protocol-settings.tsx` until 2026-09-25) | `deleteProtocol`, then `rederiveMissionFromToday` | **allowed** (was refuse) | its refusal asked for a screen "that shows what it would take with it"; the card now shows it — versions go, logged days keep their entries, unlinked |
| `meal_templates` | Eat › templates (`meal-templates.tsx`) | `deleteTemplate` | allowed | a stamp, never a day |
| `saved_workouts` | Train › saved workout (`routine-edit.tsx`) | `deleteRoutine` | allowed | sessions keep their sets (SET NULL) |
| `recipes` | Eat › recipe (`recipe-detail.tsx`) | `deleteRecipe` | allowed | cooked meals keep their macros (SET NULL) |
| `grocery` | Grocery, swipe (`grocery.tsx`) | `removeGroceryItem` | allowed | a working list |
| `screenings` | Data › Screenings (`screening-form.tsx`) | `deleteScreening` | allowed | appointments stay (SET NULL) |
| `appointments` | the appointment form (`appointment-form.tsx`) | `deleteAppointment` | allowed | — |
| `muscle_anchors` | Train › muscle freshness (`muscle-freshness.tsx`) | `clearMuscleAnchor` | allowed | a clear of nothing refuses at card time |
| `food_catalog` | Eat › Add food › an open row, *Delete* (`food-search.tsx`, 2026-09-25) — through `takeFood` → `deleteFood`, with an Undo | `deleteFood` | allowed — **parity both ways** since 2026-09-25 (was **ahead of the screens**) | strands nothing; the card and the screen's armed line say the same thing about what keeps its numbers |
| `memories` | Data › Knowledge base › a memory, *Delete* (`coach-memory.tsx`) | `deleteMemory` | **allowed** (was held below parity, 2026-09-25) | the card names what it says, its kind, the day it was saved, and whether it was already forgotten |
| `knowledge` | Data › Knowledge base › Archived, *Delete* (`knowledge.tsx`) | `deleteKnowledgeEntry` | **allowed once archived** (was held below parity, 2026-09-25) | the screen deletes from the Archived list only, so an entry still in every search refuses at card time and names `status: archived` — two acts, as on the screen; the card names section, topic, the day it was saved and archived, and its opening words; its vectors go first, then the entry |
| `progress_photos` | Data › Progress photos › a photo (`progress-photo-detail.tsx`) | `deleteProgressPhotoWithFiles` | **refused — held below parity** | Q4(a) opened these read-only, "no pixels, no writes"; the owner kept them there (2026-09-25) |
| `reports` | Data › Reports › a report (`report-view.tsx`) | `deleteReport` | **refused — held below parity** | Q4(a), kept (2026-09-25) |
| `captures` | Log › Logged today, a row's × (`recent-logs.tsx`, 2026-09-25), with an Undo | `removeLogCapture` — the row, and a weight's, body-fat's, waist's or glass's sample in Apple Health by its tag | **allowed** (was refused, 2026-09-25) | the card names the day, the time and what it was, and the Apple Health copy when sync is on |
| `protocol_versions` | none — Versions restores an old one, never removes it | — | refused | immutable; what a past day was lived under |
| `lab_reports` | none — `deleteLabReport` has no caller | — | refused, names Data › Labs | parity; its results would CASCADE |
| `reminders` | none — dismissal ends one | — | refused → `status: dismissed` | — |
| `nudges` | none — the Coach tab's *Cancel* (`nudges-card.tsx`) marks one cancelled and keeps the row | — | refused → `status: cancelled` | what went out stays in the record (2026-09-25, §10c) |
| `experiments` | none — concluded or abandoned | — | refused → `status` | — |
| `exercise_catalog` | none — archive only | — | refused → `status: archived` | `routine_exercises` CASCADE |
| `settings` · the three compute domains | nothing to delete | — | — | no rows |

**Held below parity** means a screen deletes it and an earlier owner call keeps the Coach out; each
is one `remove` entry to open, and the refusal says where the user does it. **Not domains, and
unchanged:** a mission row (`adjust_today`'s, and its settled past stands); a lab result under a
report; an item inside a meal (the meal's item editor); recipe folders; a photo's reading; workout
drafts and the conversation store (§7); the grocery list's batch clears (the Coach removes one line
at a time).

## 10b. The owner's parity answers (2026-09-25)

Five answers from the round-two decision page, each built the same way: the screen gains the act
where it lacked one, and the Coach reaches it through the function that screen calls, behind the
card. Every addition is asserted in `db/coach-domains.test.mjs` §7 through the real card and the
real service seam — the card as drawn from real rows, the approved write, a row that moves while
the card is open refusing, and a declined card writing nothing.

| Answer | The screen | The Coach | The card |
| --- | --- | --- | --- |
| *"Add a delete to the food's own screen, so you and the Coach can both do it."* | Add food: the open row's bin arms a Delete; the armed row states the consequence; an exact Undo (`takeFood` / `restoreFood`: the row, its star, its rowid, every link) | unchanged — `deleteFood`, which the screen now calls too | `… per 100 g: 379 kcal · P 13g; used by 1 meal, which keeps its own numbers` (+ `; 1 item counted in its serving will show its amount without the count` when a logged item counted the food's serving, whose noun is a live join) — the screen's line, one module (`src/lib/nutrition/food-delete.ts`) |
| *"Open memories and knowledge only."* | unchanged | `delete_record` on `memories` (`deleteMemory`) and `knowledge` (`deleteKnowledgeEntry`, an **archived** entry only — the screen's Delete lives on the Archived list, so an active one refuses and names the archive) | `Delete memory "…" — constraint · saved 2026-09-25` · `Delete knowledge entry "…" — scientific · training · saved … · archived … · "opening words…"` |
| *"Add a delete with an Undo to each capture on the Log tab; the Coach then gets it too, behind the card."* | a × on every row of Logged today, an Undo row in the same plate (`docs/information-architecture.md`, the Log tab) | `delete_record` on `captures` — `removeLogCapture`, the Log tab's own function, without the Undo | `Delete logged entry "Creatine · 5 g" — 2026-09-25 08:12 · Supplements` (+ `· and any copy in Apple Health` for a published kind while sync is on) |
| *"Yes, let the Coach correct it too"* (a weight basis) | unchanged — the chooser on exercise detail | `edit_record` on `exercise_catalog`, `loadBasis` → `setExerciseLoadBasis` | `Change what the weight on "Leg Press" counts: on the stack → per side. Changing it relabels every set already logged. No number changes.` |
| *"May the Coach combine meals? Yes."* | unchanged — the Eat tab's Combine | `edit_record` on `meals`, `combine_with: [ids]` (+ `name`) → `combineMeals` | `Combine 2 meals on … into "Breakfast" — 07:40 Porridge, 228 kcal; 07:55 Coffee, 40 kcal. One meal at 07:40, 268 kcal, so the day's total does not change; their items and photos move into it and the other meals are deleted. There is no undo.` |

**One function per act, and it undoes every side effect.** A capture's removal was the one with
side effects to trace, and `src/lib/db/repositories/logs.ts` walks each kind: a note, a dose, a
supplement, medication or therapy capture, HRV or resting HR typed by hand, and a symptom are each
the row and nothing else (an ad-hoc row is outside every mission read, so it ticks and unticks no
item; nothing stores a status or readiness figure from a symptom). Water and the three body
readings were published to Apple Health, and **every sample ARC publishes carries its row's id as
its tag** — body samples always have (`bodySamplesFor`), which is why the publish header's
"cannot later delete" was true only of history. So `removeLogCapture` removes the sample by that
tag, the path `removeWaterCapture` already took, and the body walk now checks after each save for
a row deleted while the save was in flight (`settleSavedBody`, the twin of `settleSavedWater`).
The Log tab's Undo re-sends exactly the sample the deletion took out; the Coach's removal has no
Undo, and its card says so.

**The combine is an edit, not a verb.** A new tool would cost ~200 tokens of schema; a new enum
value on `delete_record` would make a combine a removal on the card. `combine_with` is a field of
the meals domain, which costs nothing (`fields` is open); what it did cost is one clause in
`edit_record`'s description, because no model would guess that an edit folds several rows into one
(+23). The card is drawn from `planCombine` — the plan the Eat tab draws its sentence from and
`combineMeals` re-runs before it writes — so every refusal the tab makes (different days, a pending
estimate, two recipes) is made at card time in the tab's words. It takes a `name` for the result
and nothing else. The other meals are not values of the row being edited, so the staleness guard
for them is the printed line, which `edit_record` now re-reads (§4).

A combine is the one removal that rides an edit: `combineMeals` deletes the other meals' rows,
names and times, and the Coach's path has no Undo — the Eat tab's has one, from the snapshot it
holds while its offer is open. An edit card's fixed lane says only that the change is written once,
so the combine line itself ends *"…and the other meals are deleted. There is no undo."* (review fix,
2026-09-25).

**Knowledge is deletable in two acts, as on its screen.** The Archived list is the only place the
screen offers Delete, so a knowledge entry still in every search refuses at card time with the
archive named (`edit_record { status: "archived" }`) — `deleteKnowledgeEntry` itself asks for
neither step, so the rule lives in the domain's `gone`, which re-runs past the gate: an entry
restored while the card was open refuses too (review fix, 2026-09-25). Memories need no such step:
`coach-memory.tsx` deletes an active and a forgotten memory alike.

**The ceilings did not move.** Schema **9,039 → 9,074** (`delete_record`'s enum +12, the combine
clause +23; `loadBasis` and `combine_with` as fields 0). Prompt **3,648 → 3,644**: the CANNOT line
lost "or deleting", which had become false. The Haiku pass prefix 7,024 → 7,020.

**What stays refused, and why.** Progress photos and reports (the owner opened only memories and
knowledge). A capture still had no **edit** — no screen corrected one, so the CANNOT line kept
"correcting a logged metric or a capture" (until 2026-09-26, §10d). Workout drafts, the
conversation store, the security boundary (§7).

## 10c. The notification controls, from chat (2026-09-25)

The notifications build (migration 0064, `docs/ai-coach.md` §3 › Coach notifications) gave
Settings › Coach an off switch, quiet hours and the morning check-in, and the Coach tab a list of
planned nudges with a Cancel on each. It deferred the Coach's half to this registry. That half adds
no tool.

| The screen | The Coach | The card |
| --- | --- | --- |
| Settings › Coach › Notifications: *Coach nudges*, *Quiet from* / *Quiet until*, *Morning check-in* (`app/settings-coach.tsx` → `saveNudgeSettings`) | `edit_record` on `settings`: `nudges_enabled`, `quiet_start`, `quiet_end`, `checkin_time` (null = off) → the same `saveNudgeSettings` | `Quiet hours 21:30–07:00 → 22:00–06:30` · `Morning check-in off → 07:30` · `Coach nudges on → off, which cancels 2 planned notifications` · hours that cover a listed nudge add `, which holds back 1 planned notification`; hours that stop covering a held-back one add `, which lets 1 held-back notification go out` |
| The Coach tab, *Scheduled by the Coach* › *Cancel* (`nudges-card.tsx` → `useCoachNudges().cancel` → `cancelNudge`) | `edit_record` on `nudges`, `status: "cancelled"` → the same `cancelNudge` | `Cancel planned notification "Leg day. Eat before you lift." — tomorrow, 07:30` |

**The settings print in their screen's words, not as field names.** The rest of the settings
domain still prints `weight_unit lb → kg`; the four notification fields print as the screen labels
them, and quiet hours print as one window whichever end moved. Equal ends print `none`, the rule
`inQuietHours` already follows. The card also says what the write does to anything planned:
switching nudges off cancels every one still ahead (`saveNudgeSettings` does, and the count comes
from the same `upcomingRows` it cancels from), and moving the hours over a listed nudge holds it
back rather than cancelling it. Moving them OFF a held-back nudge releases it: it is listed again and
goes on the phone at the next resync, so the card says that too (`, which lets 1 held-back
notification go out`), since the tab was not showing it when the card was approved. `quiet_start` and `quiet_end` refuse `null` (quiet hours always
have both ends). A mixed patch prints the plain fields first, then the notification clauses.

**A cancel is a status edit, not a removal.** `cancelNudge` marks the row cancelled and keeps it,
so a delete card ("This row is deleted from your on-device record") would be false. The domain is
the reminders pattern: `edit_record { status }` is the end, and `delete_record` refuses and names
the Cancel. `cancelled` is the only value, because the tab has no other control. There is no
un-cancel and no create: planning a nudge is the pass's (`NUDGE` lines), never a chat write.

**The read stayed where it was.** `list_reminders` has returned the Coach's planned notifications
(`coachNotifications`) since 0064, so `nudges` is a bespoke-read domain and is absent from
`query_records`, as §3 requires; asked anyway, it names `list_reminders`. What changed is that each
entry now carries its `id`, which is what the cancel addresses. The four settings are read where
the rest are, on `query_records { domain: "settings" }`, and their vocabulary is on its discovery
call.

**What the Coach can cancel is what the tab lists.** The domain resolves an id against
`upcomingNudges` (pending, still ahead, nudges on, outside the current quiet hours), the list the tab
draws. Every other state refuses in words, because a bare "no such row" would leave the model
guessing: cancelled or replaced by a newer plan, already opened, already gone out, nudges off, or
held back by quiet hours. A held-back nudge whose time has passed is not "gone out": whether a past
one went out is `sentNudgesFrom`'s judgment, the one the per-day cap counts by, and it excludes a
moment inside the current quiet hours. So that refusal says it was held back and did not go out.

**Gone out is a matter of the clock, not the row.** A pending nudge's row does not change when it
fires. The service reads the clock once per tool call and hands that one instant to both halves
(`CoachToolContext.now`), so a cancel card drawn at 07:25 for a 07:30 nudge and approved at 07:31
would, on that instant alone, mark a delivered line cancelled. The off switch has the same hole:
`saveNudgeSettings` cancels every nudge still ahead of the instant it is given. So the context now
also carries the clock source (`CoachToolContext.clock`, set by `coach-service.ts`), and every
"is it still ahead?" in `nudge-domains.ts` reads it (`latest`):

- the cancel's re-read past the gate, which refuses a nudge that has fired;
- the off switch's count, at card time and again when the line is redrawn past the gate, so a nudge
  that fires while the card is open changes "cancels N" and the write refuses;
- the off switch's write, which hands `saveNudgeSettings` the moment of the approval, as the
  screen's switch hands it the moment of the tap. Where a pass planned another nudge while the card
  was open and the count came out the same, the one that fired still stays sent.

The clock only decides what has already happened. It never derives a value that is written (no
day, no time); `now` is unchanged, and `db/coach-tools.test.mjs`'s one-instant straddle test still
holds. (The first build read the clock on the cancel only; review found the off switch, 2026-09-25.)

**Staleness, as asserted in `db/coach-domains.test.mjs` §8.** Quiet hours moved on Settings ›
Coach while the card was open refuse by value (`quiet_start changed while the card was open (was
21:30, now 23:00)`). The other end moving refuses by the redrawn window. A nudge that fired while
the card was open refuses and stays pending: it went out, and history is not rewritten. The off
switch approved after a planned nudge fired refuses the same way, by its count; where the count
held, its write cancels only what is still ahead. A nudge a pass replaced while the card was open
refuses, and the new plan stands. A declined card writes nothing on either domain.

**Parity with what the screen does next.** Both screens resync the OS schedule after their write
(`syncReminderNotifications`). The Coach's path gets that from the Coach tab, which resyncs and
reloads the planned list after every turn (`onTurnComplete`), the same way a Coach-set reminder
reaches the phone.

**The ceilings did not move.** Schema **9,093 → 9,103** of 9,250: the `nudges` key in
`edit_record`'s enum (+3) and `nudges cancelled` in its description (+7). The status is named there
because no discovery call can teach it: the domain is read by `list_reminders`. The four settings
fields cost 0, and `list_reminders`' ids are payload. Prompt **3,644** and the pass prefix **7,020**
are unchanged.

**The check-in follows quiet hours (2026-09-26).** The owner's answer turned the morning check-in
on by default, five minutes after quiet hours end, moving with them until he sets a time himself
(`docs/ai-coach.md` §3 › Coach notifications). The card follows the rule the write runs
(`nextNudgeSettings`), so a patch that moves quiet hours says the check-in moves too, in a clause of
its own after the hours': `Quiet hours 21:30–07:00 → 22:00–06:30; Morning check-in 07:05 → 06:35,
following quiet hours`. A time sent in `checkin_time` is his and stops the following (`Morning
check-in 07:05 → 07:30, no longer following quiet hours`); a fifth field, `checkin_follows_quiet`,
reads whether it follows and `true` puts it back. The two in one patch refuse at card time. A new
field costs 0.

## 10d. A Log-tab capture, corrected (2026-09-26)

The owner's answer: *"Yes, an edit on the Log tab, and the Coach too."* Until then a capture could
be removed (§10b) and not corrected, so a mistyped weight was deleted and logged again. Now a tap on
a Log-tab row opens it beneath itself — its words, its figure in the unit the row prints, or a
symptom's name and 1–10 — and Save writes through **`editLogCapture`**
(`src/lib/health/publish.ts`). The Coach's `captures` domain gained the same edit through
`edit_record`, calling the same function.

| The screen | The Coach | The card |
| --- | --- | --- |
| The Log tab: tap a row, correct, *Save* (`capture-editor.tsx` → `saveCaptureEdit` → `editLogCapture`) | `edit_record` on `captures`: `text` · `value` (in the unit the line prints) · `severity` → the same `editLogCapture` | `Change weight 176.4 lb → 174.8 lb — 2026-09-26 07:12 · and any copy in Apple Health` · `Change Creatine · 5 g → Creatine · 10 g — …` · `Change the note “Slept badly” → “Slept badly, 3am wake” — …` · `Change Headache · 6/10 → Headache · 4/10 — …` |

**One function, every side effect the delete traced.** The record half is `correctCapture`
(`src/lib/db/repositories/logs.ts`); `editLogCapture` adds the Apple Health half. What each kind
reaches, and nothing more:

- a note, or a supplement / medication / therapy line: its words. An ad-hoc row ticks no mission
  item (`PLANNED_ROW_SQL`) and nothing is stored from it, so nothing else moves; the "Part of a
  protocol" flag stays.
- a dose (a generic metric): its number and the line drawn from it.
- a symptom: its name and severity, each without the other; its time and body area stay. Insights,
  the trend and the reports compute from the table when read — no status, readiness figure or score
  is stored from a symptom.
- HRV or resting HR typed by hand: the value. Readiness reads it when computed; never published.
- a glass: through `updateWaterEntry`, the water screen's own record half, and its sample in
  Apple Health replaced by its tag at the moment it was drunk.
- a weight, body-fat or waist reading: that one column (a row holding two readings keeps the other),
  and its sample in Apple Health replaced by the row's tag at the same instant — the path
  `editWaterCapture` has taken since two-way water, now for the body channel
  (`docs/wearables-subapp.md` §24). Only what went out is replaced: the tagged delete doubles as
  "was it published?", so a reading the walk has not reached is corrected in the record and goes out
  corrected. A reading corrected while its own save is in flight is left to the walk, which re-reads
  it after the save lands and replaces what it sent (`settleSavedBody`, `bodySaving`).

**Never the time.** The time a row shows is the moment it was written (`created_at`), and for a glass
that is also the instant its Apple Health sample carries and the key the water walk steps along;
moving it could send a glass twice or never. Neither the editor nor the Coach offers it.

**A figure nobody changed is not rewritten.** The editor opens to the figure the row prints —
176.4 lb for 80 kg — and 176.4 lb converted back is 80.0136 kg. Saved unchanged it writes nothing
and sends nothing; the Coach's `value` equal to the printed figure refuses as "Nothing would
change". The rule is `capturePatchFrom` (`src/lib/log/capture-edit.ts`), one conversion for both.

**Read-modify-write, and the card before the gate.** The patch names only what changes; a symptom
sent a severity keeps its name. The card is drawn from `planCaptureCorrection` — the plan
`editLogCapture` re-runs — so a field the row does not have (a number for a note, words for a
weight), a figure out of range, a severity outside 1–10 and empty words refuse at card time, in the
editor's own words. The row's values carry the editable fields in the unit the line prints, so a row
corrected on the Log tab while the card is open refuses by value, and a unit changed under the card
refuses by the redrawn line: 170 no longer means pounds. A declined card writes nothing. Screen time
was not a capture (the feed never listed it, and `getCapture` does not find it either); since round 4
(K2, 2026-12-11) it is removed altogether, and its old rows are left unread (`docs/screen-time.md`).

**The ceilings did not move, and the prompt shrank.** Schema **9,103 → 9,107** of 9,250: `captures`
joins `edit_record`'s enum (+4). The three fields cost 0. Prompt **3,644 → 3,626**: the CANNOT line
"correcting a logged metric or a capture — its row in the Log tab" became false and left, declared
in `retires`. The pass prefix 7,020 → 7,002.

Asserted in `db/log.test.mjs` §23 (the tap's path, every kind, every side effect, with a recording
Health seam), `db/wearables.test.mjs` §28 (a weight corrected before, after and during its save),
`db/coach-domains.test.mjs` §9 (the cards, the refusals, the approved write, the service path, a
moved row, a declined card, parity as source) and `db/screens-render.test.mjs` §33 (the row's
control and each editor).

## 10e. Estimate ratings, read-only (2026-10-21, 0066)

`estimate_ratings` lists the meal screen's *Was this right?* verdicts (docs/nutrition-subapp.md
§23): meal id, day, meal name, `good` / `bad`, the issue (`portion` / `item` / `macros`) and the
correction line. It reads through `listMealRatings`, the function the estimator's examples are
built from, so the Coach is told exactly what the estimator learns. Read-only on purpose: the
verdict is the user's own, given on the meal; `remove` is `refuse`, naming that screen. In the
CASCADE walk `food_log_ratings` is a meal's own part. Schema **~9,140 → ~9,147** of 9,250 (one enum
key, fields free); the prompt did not move.

## 11. The card learned two things

`WriteConfirmation` and `PendingWrite` now carry `kind` (`create | edit | delete | status`) and
`selfEvident`. `src/components/coach/pending-write-card.tsx` had held a hardcoded set of four tool
names and a note proposing exactly this fix; the set had to move to stay true, because
`complete_reminder` was one of the four and `edit_record`'s weight depends on the call — `done` on a
one-off is self-evident, `dismissed` is not, and a set of names cannot say that.

`kind: 'delete'` is the first time the card can word a removal as one: its fixed "this is written to
your on-device record" line is false of a delete, and until now there was nothing to branch on.
Since 2026-09-23 that lane has said the row is deleted and there is no undo — the write copy's
"once" was never true of a removal — and the summary above it names the row's day and figures
(§10a). It reads *"This row is deleted from your on-device record. There is no undo."* since
2026-09-25, when the owner cut "for good" as the permanence said twice.

## 12. Adding a domain

1. Write it in the right area file under `src/lib/ai/domains/`, or a new one.
2. Call the repository function the screen calls. Nothing else.
3. If it holds rows, give it a `remove` — the suite fails a domain that says nothing. `hard` when a
   screen deletes it, with `run` calling that screen's function (and whatever the screen runs next)
   and `gone` printing the row's day and figures; a record of a day is no exception. `refuse` when
   no screen does, with `because` naming where the row lives. Map its table in §4d's CASCADE walk.
4. If it makes an `UNCOVERED_DOMAINS` line false, put that exact line in `retires` and delete it
   from `src/lib/ai/tools/index.ts`. The suite fails if you do one and not the other.
5. Re-measure the two ceilings. A new enum key is ~3 tokens; a new field is 0.

## 13. Revert criteria — what a week of use has to show

The suite pins which tool a scripted turn selects. It cannot say whether a real Sonnet or Opus turn
reaches for `edit_record { status }` as reliably as it reached for `complete_reminder`, whether it
guesses a key the enum does not hold, or whether it over-reaches into edits nobody asked for. So
Phase 1 ships and is used for **one week** before Phase 2 begins, and these are the numbers that
decide it. All of them are readable off the chips and receipts on the phone, or off an export —
`ai_messages.tool_calls` is dumped like every table, and each call carries `input`, `result` and
`isError`.

**Phase 1 (commits A and B), degraded means:**

1. a turn that *describes* a status change and calls nothing — captioned "Nothing saved" by
   `claimsCompletedWrite` — **more than once in the week**;
2. an `edit_record` call rejected for an unknown domain or field (`isError`, the rejection text)
   **more than once in the week**. This is the detector that separates "right tool, wrong key" from
   "called nothing", which is why (1) and (2) are counted separately;
3. `query_records` on a domain that has a bespoke read, **more than occasionally**;
4. a no-filter discovery call **more than once per domain per thread**;
5. `usageCaption` on comparable questions up by **more than the ~4%** the prefix predicts.

Any of (1)–(3) → **revert commit A, and B with it**: 9,233 + 291 = 9,524 would breach the schema
ceiling once the six tools are back. (4) alone → **revert B**; the registry returns to exactly 9,233
and this file records why. No ceiling was raised, so none has to be lowered.

**Phase 2 (commit C), over its own week:**

6. a `delete_record` refused by policy — a `refuse` domain — **more than twice**: the model reaching
   for deletion where no screen offers one (until 2026-09-23 this also counted `own` on a row the
   thread's Coach did not write; that refusal no longer exists);
7. an `edit_record` create refused for a bespoke-create domain **more than twice**: the
   prefer-the-specific-tool doctrine is not holding;
8. a staleness refusal **more than once**;
9. the owner's own signal — **one card he approved that did something the before → after did not
   say**.

Any of (6)–(9) → **revert commit C**. Phase 1 stands, because C adds capability and A/B add none.

**Deletion by parity (2026-09-23), over its own week:**

10. **a deletion the owner did not intend** — a removal he approved and wanted back, or one proposed
    on a row he never asked about. **One is enough.** An edit can be corrected afterwards; a
    deletion cannot, and the phone holds the only copy of the data.

(10) → **revert the 2026-09-23 commit**: deletion returns to undo-only (`own`, and the
`conversationId` it reads, come back with it), and commit C stands. Nothing else has to move — no
migration was involved, and both ceilings were lower after it than before.

**Also unmeasured until a device says:** time to first token with the new prefix; whether a
six-field before → after card is legible in the serif voice at phone width (a Conformed Set judgment
never yet made on hardware); and Haiku's `cache_read_input_tokens` on the unattended pass.
