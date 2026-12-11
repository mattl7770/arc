# Protocol items that are workouts, rotations, and today's pick (round 4: C1, C2, P1, P2, P3)

**Status: BUILT 2026-12-11, branch `claude/r4-protocols`, headless only. No migration.** Protocol content is JSON in `protocol_versions.content`; this adds **content schema 3**. Nothing here has been on a device.

The owner's answers (round 4 decisions page):

- **C1.** A protocol item can name a saved workout (item editor picker; the Coach can set it). Tapping its reminder or row opens the logger with that workout's exercises and sets. Title-match rows keep working.
- **C2.** Weights and reps stay grey hints; a ✓ on an untouched set accepts.
- **P1.** Rotation item: an ordered list of sessions, each linked to a saved workout, and a number per week. ARC shows the next one; the Coach may pick another session or a rest day, with a reason.
- **P2.** The Coach chooses today's session or rest day WITHOUT a card, with one line of why on the row; he can change it with a tap. Changing the protocol itself still asks.
- **P3.** A missed session: the order waits (Pull stays next until done); the week's count ends short.

## 1. Content schema 3 (`src/lib/protocols/types.ts`, `content.ts`)

Two OPTIONAL item keys, written only when set and last, so a document with neither is byte-identical to its schema-2 self apart from `schema`:

- `routine_id` — the saved workout this item is (C1).
- `sessions: [{ id, routine_id, title }]` — a rotation (P1). At least two (`validateContent` refuses one). A rotation drops a stray `routine_id`. Session ids are stable across versions, like item ids.

`parseProtocolContent` reads schema 2 and 3 through one path (3 only adds keys) and keeps its v1 branch. Everything normalises to `schema: 3` in memory and every new version is written as 3. The diff (`diff.ts`) gains a `workout` field; the editor's three-way merge (`rebase.ts`) now merges every key any side carries, so a link added on one side is not lost because the base lacked the key.

## 2. The generator (`mission-generate.ts` `planForDay` → `linkExtras`)

- A linked item's row carries `value.routine` while that workout exists (a deleted workout is no link; the title rule applies again).
- A rotation row keeps the ITEM's title in `log_entries.title` (the re-derive matches rows by title, so a changing session must not change it) and carries `session`, `session_title`, `routine` (the session's workout), and `rotation: [{s, r, t}]` (every session's id, workout and name). `toMissionItem` prints the session's name ("Pull Day"), the done session's once done.
- **Which session** (`src/lib/protocols/rotation.ts`): walk the completed sessions oldest first into the current *pass*; a full pass resets; next is the first in order not in the pass. So a miss waits (P3), and a session done out of order (a pick) does not lose the one it jumped. History is strictly before the day, like the quota count, so a row ticked today is never re-labelled by its own completion.
- **Which days**: the item's cadence, unchanged. `3/week` is the usual one; a quota lands on every remaining day until met, so a missed day simply moves the session to the next day, and the week ends short when it ends.

## 3. The tick (`training-tick.ts`)

A row names exactly its links when it has any (`value.routine`, or every session's workout on a rotation); only a row with none falls back to the title rule. Finishing a different session of a rotation than the row showed ticks the row and stamps `value.done_session`; `setMissionStatus` removes it (with `by_workout`) on any other status.

## 4. Today's pick (P2): `rotation-picks.ts`, `rotations.ts`

- Stored in `users.preferences.rotationPicks = { day, picks: { "<protocol>:<item>": { session | null, why, by } } }` — the `dayPlan` pattern. Another day's picks read as none. **No migration**: the history of what was done is the rows themselves.
- `planForDay` reads the pick: a session pick changes the row's session (with `pick_by`, `pick_why`); a **rest day** takes the rotation off the day (no row, so nothing counts as missed; the session waits).
- `chooseRotationSession` is the one write, used by the pass and by his tap. It refuses when the rotation is not on today, when today's row was already acted on, when the session is not in the rotation, and **a Coach pick when he chose himself** (his pick stands). It re-derives today. It never writes a protocol version.

**The Coach's side** rides the smart-day PLAN lines, so it costs nothing in the cached prefix (the pass's directive is its user message): the facts gain one line per rotation on today, tagged `t1…` (`day-facts.ts`), and the block gains `PLAN PICK <t-tag> <session number | REST> | reason` — only when a rotation is on the day. PICK lines are not plan items: they do not count toward the three and do not replace the plan; `applyDayPlan` applies them first, whatever the plan decision. Code judges nothing: refusals are a wrong tag, a session number out of range, a reason over 90 characters, a second pick for the same rotation. **`coach-pass.ts` is untouched** (the coach-nudges stream edits it); the picks travel on `PlanResolution.picks`.

## 5. Surfaces

- **Home**: an OPEN linked row's tap opens `/workout-live?routineId=…` (or resumes the live session); every other tap stays the toggle. A Coach-picked rotation row prints `Coach: <why>` under its title. A rest day draws an uncounted line (`RotationRestRow`: *Rest day · Lift*, "Coach pick · not counted"), whose tap is the chooser.
- **Item sheet** (`/mission-item`): *Start this workout* on an open linked row; *Change today's session …* on an open rotation row. The chooser is the native action list (`session-chooser.ts`): each session in order, the order's next marked, then *Rest day*.
- **Reminders**: a linked item's notification carries `routineId`; its tap opens the logger on it (`app/_layout.tsx`), an unlinked one still lands on Home. A rotation's reminder is titled with the session.
- **Editor** (`/protocol-edit`, training blocks only): a collapsed *Saved workout* line under the cadence. Open, it offers the saved workouts as chips to link one, and *Or rotate through several* to build an ordered list (↑ ↓ ×). Adding a session to a linked item keeps that workout as session 1; removing down to one links it again.
- **Protocol page**: a rotation item states its order and what is next.
- **The Coach**: `get_protocols` prints `workout` / `sessions` by name; `update_protocol` takes them by exact (case-folded) saved-workout name, keeps each session's id when its workout was already in the rotation, and its card names a link cleared or set (the complete-set rule bites silently otherwise). About 40 schema tokens, inside the 11,000 ceiling.

## 6. C2

Already true before this build: the logger seeds a saved workout's exercises and target sets, last time's figures are grey hints, and a ✓ on an untouched set takes the hint (`tickPatch`, `src/lib/exercise/set-hints.ts`). Nothing changed.

## 7. Decided here, where the answers left a detail open

- A rest day removes the row rather than drawing a non-counting row in the list: the day asks nothing, and the session waits like a miss.
- His pick stands over a later Coach pick for the rest of the day; a Coach pick can be replaced by a later Coach pick.
- Choosing is refused once today's row is ticked, skipped or partly done.
- A rotation row is ticked by any of its sessions' workouts; a workout outside the rotation does not tick it.
- The link and rotation controls show on training blocks only.

## 8. Tests

`db/protocols.test.mjs` R4.1–R4.8: schema 3 normalise/parse/validate, the order rule, the generator over four days (miss waits, a jump loses nothing, a different session's tick, linked rows ticked only by their workout, un-tick, a deleted workout), the pick (Coach with why, his rest day, his pick standing, settled, unknown, day-scoped, the chooser's options), PLAN PICK parsing and validation and the conditional instruction, the facts line, Home's tap and reminder routing, the editor helpers and the diff line, and the Coach's tools. Updated for schema 3: `db/protocols.test.mjs` §(normalize, version content) and `db/coach-tools.test.mjs` §13 (`schema === 3`).

## 9. Needs a device

The row tap now opening the logger instead of toggling (is a hand tick still easy enough through the sheet and the hero's Done?); the native action list as the chooser; the rest line's weight; the editor's link control at 375pt; a reminder tap opening the logger from cold launch. A weekday-cadence rotation projected on the Plan screen shows the same next session on every future day (the order only advances on completions).
