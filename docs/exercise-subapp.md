# Exercise Sub-App — Design Spec

**Status:** Phase 12 (2026-09-25) — **a Start taken straight back is dropped, and the Trend has ranges** (§16, no migration): a new session left within ten seconds of Start with nothing changed leaves no trace, and exercise detail's Trend reads 1M · 3M · 1Y · All, with the hub row's own direction first and the change across the range, named, under it. Phase 11 (2026-09-23) — **what a weight counts, and how a lift is trending** (§15, migration **0062**): every loaded movement says whether its figure is total, per hand, per side, the stack, or load added to bodyweight, and the owner can correct it; records, best at each rep count, a switchable per-session trend, a direction of travel, PR stamps for every record kind, and a Train-hub list of every exercise trained. Phase 10 the same day — **leaving keeps a session; its minutes and exercise order are editable** (§14, no migration). Earlier: Phase 6 — **an exercise declares what it measures** (backlog B1, migration **0046**): reps · load · time · distance per movement, so a plank is logged as a hold and a run as a time and a distance. Phase 5 before it: the live session survives the app being killed (**0045**) and exercise search tolerates how people actually type. Phase 4: body-figure freshness diagram, photo workout import (AI), saved workouts (programs retired), in-session exercise detail with bundled photos, the superset "bind" animation, and AI exercise search. AI features run through the Coach's model client and always land in an editable review; everything else stays offline.
**Last updated:** 2026-09-25
**Window:** parallel build, migrations **0011–0013** + **0020** + **0045** + **0046** + **0054–0056** + **0062**
**Reads:** CLAUDE.md §4/§9 · `docs/information-architecture.md` · `docs/project-status.md` ("exercise as measured data") · `db/migrations/0003_exercise.sql` · `docs/backlog-2026-09.md` (A1, A7, B1)

> **Phase 12 (2026-09-25) — two answers on the decisions page, no migration.** *"Quietly drop a session with nothing typed if you leave within a few seconds of starting"* — a NEW session still exactly as Start left it, left within **10 s**, is dropped on the way out (slot cleared, rest alert cancelled, nothing on Home or the hub); a kill inside the window keeps it. *"Add range chips"* — **1M · 3M · 1Y · All** on exercise detail's Trend, opening on the shortest range that still shows every session the old 24-session view showed. Under the chart, the Train hub row's own direction comes first, the same on every chip, and then the change across the range, naming it, when that is a different figure. **§16** is the whole record.

> **Phase 11 shipped (2026-09-23) — two owner notes from the device.**
>
> *"indicate whether weight is per arm, total, etc. for different exercises"* — every loaded movement now says what its figure counts (total · per hand · per side · stack · added to bodyweight · assisted), derived from the catalog by one pure function and correctable per exercise; only the owner's correction is stored (`exercises.load_basis`, **0062**). Records, trends and the PR stamp stay in the logged basis — nothing is doubled — and the Coach reads the basis in its payloads. *"trends, prs, etc for exercises (i.e. fitbod)"* — best at each rep count, session volume and rep records, a switchable per-session trend with a direction of travel, a PR stamp for every record kind that names what it beat, PR marks in history, and an **Exercises** list on the Train hub. **§15** is the whole decision, including the Fitbod audit.

> **Phase 10 (2026-09-23) — three owner notes from the device, no migration.** Leaving either logger no longer discards the session: it is kept exactly as an iOS kill keeps it, from its first exercise, with a Discard control of its own and one row on Home as the way back. A logged session's **duration is a field**; a live session's **start** moves in five-minute steps. Exercises **reorder** in an Order mode, where a superset moves as one. **§14** is the whole record, including the table of every way out of an open session.

> **Phase 6 shipped (2026-09-14) — backlog B1, the last Phase B foundation.**
>
> **An exercise declares what a set of it records.** Owner: *"Distance instead of reps for running workouts, etc."* and *"time for some exercises i.e. planks and running instead of reps."* `exercises.measures` (**0046**) is a CHECK'd subset of `reps · load · time · distance`; `workout_sets` gains `distance_m` beside the `duration_sec` 0013 already had. The loggers draw the columns the movement asks for, the freshness model doses endurance work by the clock (a 45-minute run reads quads 57, not 88), e1RM and progression stay confined to load × reps, and time and distance get records of their own. The draft version went 1 → 2, so any in-flight draft evaporates. **§10** is the whole decision.

> **Phase 5 shipped (2026-09-14) — two backlog items, A1 and A7.**
>
> **A1 — an unfinished workout can no longer be lost.** Owner: *"losing workout information when closing app mid workout, necessary for fixing when app bugs."* The live logger held the session in React state, so a memory kill, a crash or a bad build took it with it — and ARC data has exactly one copy. Every change now writes through to **`workout_drafts`** (0045) as it happens, and the hub offers **Session in progress → Resume**. See §3 (0045) and §9 for the decision, what survives, and what deliberately does not.
>
> **A7 — search tolerates how people actually type.** Owner: *"more intelligent search for exercises, i.e. common misspellings, alternative names."* One matcher (`src/lib/exercise/match.ts`) now serves both the picker's search field and `resolveExerciseByName`: exact → alias → prefix → contains → fuzzy, with bounded Damerau-Levenshtein (transposition = one edit) and a "squashed" folding that joins split or run-together words. "bnech press", "sqaut", "skullcrusher", "pull-downs" and "lying tricep extension" all land. The resolver keeps its confidence discipline unchanged — a bare "Press" still resolves to nothing, pinned in `db/coach-tools.test.mjs` §27 and `db/exercise-catalog.test.mjs` §8. No new dependency; the alias source is the existing `exercises.aliases` JSON column, so **no migration for A7**.

> **Phase 4 shipped (2026-08-11) — six owner asks.**
>
> 1. **Muscle freshness is a body figure** — front + back print-schematic (pure Views on a 100×220 region grid, `src/lib/exercise/figure.ts` + `muscle-figure.tsx`; no SVG dep). Cells stay quiet paper while fresh and take a signal-ink fill only as they deplete. Tapping the figure pushes **`app/muscle-freshness.tsx`** — the full per-muscle bar ledger the hub used to show inline.
> 2. **Photo workout import** — hub "Manual log" (renamed from Quick log) gains "Import from a photo of another app": `app/workout-import.tsx` picks a screenshot (**expo-image-picker — a native dep then; in the owner’s binary since the 2026-08-25 rebuild**), `src/lib/exercise/import-workout.ts` transcribes it through the Coach's `runCoachTurn` (vision), grounds names to the catalog, and lands an **editable review** (date backdatable, every set editable, unit cycling) → `logWorkout`. Backdated fatigue is attributed to the workout's own date at local noon (`attributedInstant` in training-stats), so an imported last-week session reads recovered, not just-trained.
> 3. **Saved workouts replace routines + programs** (owner call): one flat list of reusable sessions, loaded pre-filled. The `routines` tables carry them (UI renamed); **programs are retired** — `app/program-edit.tsx`, the programs repo/tests and the recommender's schedule branch are deleted, the 0020 tables stay in the schema dormant, and `ProgramContext`/the `rest` arm stay in the Recommendation type for the Coach's read tool (dormant). `buildRecommendation`'s signature and result shape are unchanged. The Train-today stamp now carries **two doors: Start recommended + Start empty**.
> 4. **In-session exercise detail** — the exercise title on every live-logger block pushes `app/exercise-detail.tsx`, which now opens with **how the movement looks** (bundled public-domain demo photo, `assets/exercises/` + `images.generated.ts` — 69 frames, ~4.4 MB, matched from free-exercise-db) beside the **muscles-worked schematic** (figure in highlight mode), above records/trend/history.
> 5. **The superset "bind"** — linking two exercises makes them one object: the lower plate springs up until the facing borders fuse into a single shared rule, and a SUPERSET seam chip stamps into the joint (Reanimated layout spring + ZoomIn; tap the seam to split). Replaces the static label; awaiting owner review on device.
> 6. ~~**AI exercise search**~~ — the picker's third door ("Find with AI"), one model turn resolving the user's words against the catalog index. **Retired 2026-09-14 by C12** (§13): searching the catalog is the matcher's job, and the model now writes the ENTRY for a movement the catalog lacks. `src/lib/exercise/ai-search.ts` is deleted; its review-card discipline and `NewExercise.instructions` survive in `ai-add.ts`.
>
> 31 new headless tests (`db/exercise-ai.test.mjs`: figure completeness, import parse/ground, backdated attribution, search parse/vetting, instructions); `db/training-volume.test.mjs` rewritten without programs (volumeScale coverage added); `db/programs.test.mjs` deleted.

> **Phase 3 (2026-07-27, largely superseded by Phase 4's owner round).** Programs / periodization (migration **0020**, tables now dormant), weekly volume vs MEV/MAV/MRV landmarks (`volume.ts`, still live), supersets writing `superset_group` (still live, now animated), rest-timer background alerts (`rest-timer.ts`, still live, still awaiting the EAS rebuild).

> **Phase 3 shipped (2026-07-27).** **Programs / periodization** (migration **0020** `programs`+`program_days`+`program_weeks`): a multi-week mesocycle is a repeating weekly split (weekday→routine) with a length and marked deload/test weeks; one program is active at a time, and "Train today" derives the scheduled session from `active_start` + the calendar weekday, taking precedence over the freshness pick. Repo `programs.ts`, builder `app/program-edit.tsx`, a routine picker, hub Programs section + program-aware Train-today card. **Weekly volume vs MEV/MAV/MRV landmarks** (`src/lib/exercise/volume.ts` + `VOLUME_LANDMARKS`): `weeklyMuscleSets` → per-muscle add/hold/cut verdict, surfaced as the hub's "Weekly volume" section. **Supersets**: the reserved `workout_sets.superset_group` is now written — adjacent blocks link into a superset in `workout-live.tsx`. **Rest-timer background alerts**: `src/lib/notifications/rest-timer.ts` (mirrors `reminders.ts`; one-shot, guarded-native, a no-op on any binary without `expo-notifications`; that module reached the owner’s in the 2026-08-25 rebuild, and no alert has been observed — still FLAGGED). Deload weeks pre-fill fewer sets in the logger. 46 new headless tests (programs 28 + volume/recommend/rest 18). `exercise.ts` exports still byte-stable.

> **Phase 2 (2026-07-27).** Migrations 0011 `exercises`+`exercise_muscles` (69-exercise seeded core), 0012 `routines`+`routine_exercises`, 0013 additive enrichment of `workout_sets`/`workouts`. Pure offline engine (e1RM, freshness decay, dynamic double progression, warmup/rest, recommender). Screens: grown hub, structured logger, routine builder, exercise detail, shared picker. Unit rendering honours the lb/kg preference. 83 headless tests.

---

## 1. What this is

Turn ARC's Exercise screen into a complete training sub-app on the level of FitBod — it tells you exactly what to train today based on recovery and goals, and logs it beautifully — adapted to ARC's local-first, Porcelain-Ledger world.

**The core loop:**

1. A curated **exercise catalog** (muscles, equipment, movement patterns) makes every set attributable to muscles.
2. **Routines** make sessions repeatable; starting one pre-fills last session's numbers so a repeat is one tap per set.
3. A **structured set logger** captures reps × weight × RPE with set types, a rest timer, and live PR detection.
4. A **rule-based engine** — per-muscle freshness decay + progressive overload from set history + e1RM — recommends *what to train today* and *what to lift on every set*. Fully offline.
5. The **Coach** later narrates and negotiates on top of the engine's numbers; it never computes them.

### The research verdict (Phase 0)

FitBod, Hevy, Strong, RP Hypertrophy, and JuggernautAI were studied in depth (FitBod down to its granted patents). The finding that shapes this whole spec: **essentially none of the intelligence in these apps needs a model at runtime.**

- **FitBod's** "AI" is two engines its patents describe as heuristic pipelines: an *Exercise Selector* (per-muscle recovery % + hand-rated exercise metadata + equipment hard-filter + goal ×1.5 boost + recency penalties + a rank-shuffle "variance" dial) and a *Capability Recommender* (Epley-style e1RM as a recency-weighted 180-day moving average, conservative cold starts, RIR-driven load nudges). Its recovery model is a per-muscle 0–100% score depleted by sets×reps×load and saturating back at ~7 days.
- **Hevy/Strong** are 100% deterministic: previous-values-as-placeholders set grids, per-exercise rest timers, warmup ramp generators, plate math, and PR detection by simple MAX comparisons (heaviest weight, best e1RM, rep-records).
- **RP** is a lookup table (per-muscle MEV→MRV weekly-set landmarks, +1–2 sets/week, RIR 4→3→2→1) plus a tiny ordinal survey (soreness/pump/workload) mapped to ±sets by published if/then rules. **Juggernaut** is percentage waves off a training max plus a readiness survey that scales volume.
- The genuinely-AI parts are exactly the ones ARC already routes to the Coach: free-text parsing ("5×5 squat at 225"), narrative explanation, substitutions/negotiation, and fusing training state with sleep/HRV/labs.

So: **the engine ships as deterministic TypeScript + SQL, offline, testable headlessly.** The Coach seam is designed in but stubbed. This is FitBod's actual architecture with the marketing removed — and it matches ARC's offline-except-AI principle exactly.

---

## 2. Feature set & screen map

### Features by slice

| Slice | Features | Offline? |
| --- | --- | --- |
| **A — Catalog & richer sets** | Seeded exercise catalog (~300, curated) · exercise picker with search/filters · custom exercises · set logging upgraded with catalog link, set types (warmup/normal/failure/drop), RPE · e1RM + PR detection · per-exercise detail (history, e1RM trend, rep-records) | ✅ |
| **B — Routines** | Routine builder (ordered exercises, target sets × rep ranges, rest) · start-from-routine with previous-values prefill · finish-diverged → "update routine?" prompt | ✅ |
| **C — The engine** | Per-muscle freshness ledger · "Train today" recommendation on the hub (which routine / which muscles + per-set load targets) · in-app rest timer · warmup ramp suggestion · stall detection + deload suggestion | ✅ |
| **D — Coach assist** (after Coach window merges) | NL set logging · "why this recommendation" narrative · conversational substitutions · readiness modifier from Apple Health (HRV/sleep) once wearables land | needs model / HealthKit |

Deferred (flagged, not designed here): supersets (column reserved), plate calculator, background rest-timer notifications (native), VO₂max (needs wearables — stays an honest `—`), body-diagram heatmap (the ledger table below replaces it; a silhouette is a later nice-to-have).

### Screen map

| Screen | Route | Status |
| --- | --- | --- |
| **Exercise hub** | `app/exercise.tsx` | exists — grows: "Train today" card (the pine action), routines list (replaces the Templates stub), muscle-freshness ledger, existing week strip + recent sessions |
| **Live workout** (structured) | `app/workout-live.tsx` | **new** — the set-grid logger: exercise blocks, previous-values prefill, set-type/RPE entry, rest timer, PR stamps. Entered from "Train today" or a routine |
| **Quick log** | `app/workout-log.tsx` | exists — **kept as-is** for free-form/cardio/mobility/past sessions (a grid is wrong for a Zone 2 ride) |
| **Routine builder** | `app/routine-edit.tsx` | **new** — name, ordered exercises, targets. Exercise picker is an in-screen modal, not a route. Lines reorder in the session's Order mode (§14.9) |
| **Exercise detail** | `app/exercise-detail.tsx` | **new** — history list, e1RM sparkline, rep-record table, last-performed |

All pushed screens: `<Screen>` + `<StackHeader>`, registered in `app/_layout.tsx` (**integrator-merge**).

---

## 3. Data model (migrations 0011–0013)

Extends `workouts` + `workout_sets` (0003) **without breaking them**. All existing exports stay stable: `logWorkout`, `addSet`, `weekSummary`, `weeklyTrainingSeries`, `localWeekRange`, `listRecentSessions`, and the `WeekPoint` shape — the Data tab's Training trend and the Coach's read-tools keep working untouched.

### 0011 — `exercises` + `exercise_muscles` + seed

```sql
CREATE TABLE exercises (
  id text PRIMARY KEY NOT NULL,           -- seeded rows: stable slug ('barbell-back-squat');
                                          -- custom rows: newId() UUID
  name text NOT NULL,
  aliases text CHECK (aliases IS NULL OR json_valid(aliases)),   -- JSON array, search aid
  equipment text NOT NULL CHECK (equipment IN (
    'barbell','dumbbell','kettlebell','cable','machine','smith','bodyweight','band',
    'ez_bar','trap_bar','plate','medicine_ball','suspension','bench','pullup_bar','other')),
  movement_pattern text CHECK (movement_pattern IS NULL OR movement_pattern IN (
    'squat','hinge','lunge','push_h','push_v','pull_h','pull_v','carry','rotation','core')),
  mechanic text CHECK (mechanic IS NULL OR mechanic IN ('compound','isolation')),
  logging_type text NOT NULL CHECK (logging_type IN (
    'weight_reps','bodyweight_reps','weighted_bodyweight','assisted_bodyweight',
    'duration','weight_duration','distance_duration')),
  unilateral integer NOT NULL DEFAULT 0 CHECK (unilateral IN (0, 1)),
  instructions text CHECK (instructions IS NULL OR json_valid(instructions)),
  is_custom integer NOT NULL DEFAULT 0 CHECK (is_custom IN (0, 1)),
  archived integer NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at / updated_at + trigger                      -- per convention
);

CREATE TABLE exercise_muscles (
  id text PRIMARY KEY NOT NULL,
  exercise_id text NOT NULL REFERENCES exercises (id) ON DELETE CASCADE,
  muscle text NOT NULL CHECK (muscle IN (
    'chest','front_delts','side_delts','rear_delts','lats','upper_back','lower_back',
    'traps','biceps','triceps','forearms','quads','hamstrings','glutes','calves','abs')),
  role text NOT NULL CHECK (role IN ('primary', 'secondary')),
  UNIQUE (exercise_id, muscle),
  created_at                                              -- append-only: no updated_at
);
```

**Why a junction table, not a JSON array:** per-muscle weekly volume and freshness are the core queries of the whole engine (`GROUP BY muscle`), and CLAUDE.md's own principle is explicit tables over JSON blobs. The `role` column is what makes **fractional set counting** (primary = 1.0, secondary = 0.5 — the counting method the 2025 Pelland meta-regression found decisively best) a one-line SQL weight.

**Why 16 muscles, delts split:** RP's landmarks make a unified "shoulders" bucket uncomputable — front delts are saturated by pressing (MEV 0), side/rear delts need direct work (MEV 6–8, MRV 25+). Hevy's 15-group list, plus the split.

**Why `logging_type`:** it drives which fields the set row shows (weight×reps vs duration vs +weight/−assist) — the cleanest published model is Hevy's taxonomy. `workout_sets` needs no new columns for this; reps/weight_kg stay nullable as today, duration-type sets store seconds in `reps`? — **no**: duration sets store nothing new in v1; the three duration types are catalog-complete but their grid rows show a duration field persisted in `duration_sec` (see 0013). `weight_distance` is dropped from v1 (sled/farmer-distance is rare; `weight_duration` covers carries).

**Seeding:** curated **~300 exercises inside the 0011 migration SQL** (INSERTs with stable slug ids), quarried from **free-exercise-db** (~873 exercises, **Unlicense/public domain** — embeddable with zero legal friction; wger is CC-BY-SA, ExRx is proprietary/excluded) and enriched at authoring time with `movement_pattern`, `unilateral`, `logging_type`, and aliases — fields **no open dataset ships** and which are exactly the programming-useful ones. Curation drops stretching/foam-roll noise and duplicate grip variants; custom creation is the escape hatch, so coverage pressure is zero (Hevy ships "400+", Strong ~300; ~150 covers >95% of really-logged volume). Seed lives in the migration (versioned like code, self-contained, no shared `seed.ts` edit — one fewer integrator-merge point). No images in v1.

### 0012 — `routines` + `routine_exercises`

```sql
CREATE TABLE routines (
  id text PRIMARY KEY NOT NULL,
  name text NOT NULL,                     -- 'Upper A'
  notes text,
  archived integer NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  last_started_at text,                   -- ISO timestamp, for 'last performed N days ago'
  created_at / updated_at + trigger
);

CREATE TABLE routine_exercises (
  id text PRIMARY KEY NOT NULL,
  routine_id text NOT NULL REFERENCES routines (id) ON DELETE CASCADE,
  exercise_id text NOT NULL REFERENCES exercises (id) ON DELETE CASCADE,
  position integer NOT NULL CHECK (position >= 1),
  target_sets integer NOT NULL DEFAULT 3 CHECK (target_sets >= 1 AND target_sets <= 20),
  rep_low integer CHECK (rep_low IS NULL OR rep_low >= 1),
  rep_high integer CHECK (rep_high IS NULL OR (rep_high >= 1 AND rep_high < 100)),
  rest_sec integer CHECK (rest_sec IS NULL OR (rest_sec >= 0 AND rest_sec < 3600)),
  created_at / updated_at + trigger
);
```

Deleting a routine cascades its rows — a routine line has no meaning outside its routine — but **never touches workouts**: execution history lives in `workouts`/`workout_sets`, which reference routines only via the nullable `workouts.routine_id` below (SET NULL — the CLAUDE.md delete-semantics rule).

### 0013 — enrich `workout_sets` + `workouts` (additive ALTERs)

```sql
ALTER TABLE workouts ADD COLUMN routine_id text REFERENCES routines (id) ON DELETE SET NULL;

ALTER TABLE workout_sets ADD COLUMN exercise_id text REFERENCES exercises (id) ON DELETE SET NULL;
ALTER TABLE workout_sets ADD COLUMN set_type text NOT NULL DEFAULT 'normal'
  CHECK (set_type IN ('normal', 'warmup', 'failure', 'drop'));
ALTER TABLE workout_sets ADD COLUMN rpe real CHECK (rpe IS NULL OR (rpe >= 1 AND rpe <= 10));
ALTER TABLE workout_sets ADD COLUMN duration_sec integer
  CHECK (duration_sec IS NULL OR (duration_sec >= 0 AND duration_sec < 36000));
ALTER TABLE workout_sets ADD COLUMN superset_group integer
  CHECK (superset_group IS NULL OR superset_group >= 1);   -- reserved; UI later
CREATE INDEX workout_sets_exercise_idx ON workout_sets (exercise_id);
```

- `exercise_id` is **nullable and SET NULL**: history must outlive catalog edits, and every pre-existing row (free-text `exercise` only) stays valid. The `exercise` text column remains the display name — written alongside `exercise_id` by new code, still the only field for quick-log free text. Old rows can be back-linked later by an alias-match pass (a Coach-assist job, not a migration).
- Warmup sets (`set_type='warmup'`) are **excluded from e1RM, PRs, volume, and freshness** — the Hevy/Strong rule.
- **PRs and freshness are derived, not stored.** No `personal_records` or `muscle_state` tables: both are cheap indexed reads over history for a single user, always consistent, nothing to invalidate. If set-completion PR checks ever feel slow on device, a cache table is a later additive migration. (This is the one deliberate deviation from the mission's "likely new tables" list — derivation beats denormalization at n=1.)

### 0045 — `workout_drafts` (the unfinished session)

```sql
CREATE TABLE workout_drafts (
  id text PRIMARY KEY NOT NULL,
  key text NOT NULL UNIQUE CHECK (key IN ('live', 'manual')),
  value text NOT NULL DEFAULT '{}' CHECK (json_valid(value)),
  created_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
```

A two-slot KV following `health_sync_state`'s pattern — one row per logging screen, the payload free JSON carrying its own `version`. The full argument is in the migration's header; the short form is §9 below.

### 0046 — `exercises.measures` + `workout_sets.distance_m` (B1)

```sql
ALTER TABLE exercises ADD COLUMN measures text NOT NULL DEFAULT 'reps,load'
  CHECK (measures IN ( … all 15 non-empty subsets, canonical order … ));
ALTER TABLE workout_sets ADD COLUMN distance_m real
  CHECK (distance_m IS NULL OR (distance_m >= 0 AND distance_m < 1000000));
```

**An exercise declares what a set of it records** — a subset of `reps · load · time · distance`, stored as the comma-joined subset in that fixed order (`'reps,load'`, `'time'`, `'time,distance'`, `'load,distance'`). See §10.

### Repository & type layout (exports stay stable)

- `src/lib/db/repositories/exercise.ts` — **untouched exports.** One compatible extension: `SetInput` gains optional `exerciseId?`, `setType?`, `rpe?`, `durationSec?` fields and `LogWorkoutInput` gains `routineId?`; `logWorkout`/`addSet` write them when present. Call-compatible — every existing caller and test passes unchanged. Flagged for integrator eyes anyway.
- New repos (new files — zero collision surface): `exercise-catalog.ts` (search, get, muscles, custom CRUD), `routines.ts` (CRUD, start-prefill reads), `training-stats.ts` (per-exercise history, e1RM series, rep-records, per-muscle weekly volume, freshness inputs).
- Pure engine, DB-free, in `src/lib/exercise/`: `e1rm.ts`, `freshness.ts`, `progression.ts`, `recommend.ts` — import nothing but types, so they test trivially and the same code could someday move to SwiftUI by translation.
- View types in `src/lib/exercise/types.ts` (existing file, additive).

---

## 4. The engine (rule-based, offline)

Every constant below is a named export in one place (`src/lib/exercise/constants.ts`), commented as tunable.

### 4.1 e1RM

- Base: **Epley**, `e1rm = w × (1 + n/30)`, with `n = reps + RIR` when RPE is logged (`RIR = 10 − RPE`) — the RTS chart is a pure diagonal in `reps + RIR`, so one formula covers the RPE-aware case within ~1%.
- Only sets with `reps ≤ 10` (hard cap 12), `set_type` normal/failure, and `RIR ≤ 4` count. No-RPE sets use raw reps (conservative).
- Per-exercise **capability** = max e1RM in the last 42 days, decayed 1%/week thereafter (FitBod's recency-weighted idea, simplified honestly for n=1).

### 4.2 Muscle freshness (the recovery model)

Per muscle *m*: `fatigue_m(now) = Σ over last 14 days of sets: role_weight × effort_weight × e^(−Δh/τ_m)`

- `role_weight`: primary 1.0, secondary 0.5 (fractional counting).
- `effort_weight`: 1.0 default; 0.5 if RIR > 4 (easy set); 1.25 if RIR 0 (failure costs 24–48 h extra recovery — Morán-Navarro 2017).
- `τ_m` from published recovery windows, τ = window/3 (residual ≈ 5% at the window): **72 h** muscles (quads, hamstrings, glutes, lats, upper_back, lower_back) τ = 24 h · **48 h** (chest, side_delts, rear_delts, front_delts, traps, triceps) τ = 16 h · **36 h** (biceps, calves, forearms, abs) τ = 12 h.
- `freshness_m = 100 × e^(−fatigue_m / FRESH_SCALE)`, `FRESH_SCALE = 8`. *(Restated 2026-08-14: it was `100 × (1 − min(1, F/8))`, and the `min` clipped — eight fractional sets and twenty-four both printed 0. The calibration table lives on `freshnessFromFatigue`, and `db/training-engine.test.mjs` §5b is the specification.)* Display buckets: ≥ 80 fresh · 50–79 recovering · < 50 fatigued.
- **`effort_weight` for ENDURANCE work is the duration, not the set** (B1, 0046). A set whose exercise measures time **and** distance and carries no load — a run, a ride, a row, a swim, a walk — costs `duration / ENDURANCE_MINUTES_PER_SET` working sets, RPE-scaled through the same knob, capped at `ENDURANCE_EFFORT_CAP = 18`. Ten minutes ≈ one hard set. See §10.

Cardio logged with kind `cardio` but no catalog movement still contributes nothing to any muscle — attribution runs through `exercise_muscles`, so a free-text cardio session is invisible to the ledger by the same rule every other free-text set is.

### 4.3 Progression (per exercise)

- **Dynamic double progression** within the routine's rep range (defaults: compound 6–10, isolation 8–15): any set that hit the top of range at RIR ≥ 1 gets +1 increment next time; others repeat.
- Increments: barbell lower-body +5 lb, barbell upper-body +2.5 lb (displayed; stored kg), dumbbell → next catalog increment (5 lb steps), machine +5 lb. (ACSM 2-for-2 spirit, Hevy/StrongLifts numbers.)
- **Stall = 3 consecutive sessions** on an exercise with no set progressing → suggest **−10%** and reset to bottom of range (StrongLifts' shipped rule).
  > **Since 2026-10-21 (item 87, §20):** "no set progressing" is `isStalled` in `progression.ts`, the predicate the overload mark's **Stalled** reads too: no new best in the last two sessions, where a new best must beat **each** of the three sessions before it, and the last three all below the top of the range. A zig-zag (7, 6, 7 reps at one load) now deloads; the old "any session beat the one before it" read the rebound as progress.
- Never-performed exercise: no target, placeholder "—, find your weight" (honest; converges in 2 sessions like FitBod's cold start anyway).

### 4.4 "Train today" recommendation

1. Compute freshness ledger.
2. **With routines:** score each non-archived routine = set-weighted mean freshness of its primary muscles; recommend the top one, with the two-line why: `Upper A — chest 96 · delts 88 · triceps 84` / `last done Tue · squat day is 62% recovered`. A routine below 60 average is shown with a caution note instead of hidden (recovery *prioritizes*, never gates — the FitBod rule).
3. **Without routines:** recommend the 2–3 freshest muscle groups clustered by pattern affinity (push/pull/legs) plus the user's most-logged exercises for them (falling back to one compound per pattern from the catalog).
4. Per exercise, attach the progression target (§4.3) and a warmup ramp for the first exercise per muscle group: bar×5 → 50%×5 → 70%×3 → 85%×2 of working weight, rounded to plate math, skipped when working weight < 1.5× bar (Starting Strength scheme).
5. Rest defaults per set, auto-started on completion: compound ≤ 6 reps → 180 s · compound 7–12 → 150 s · isolation → 90 s (2024 Bayesian meta-analysis: ≥ 60 s matters, > 90 s marginal).

⚠️ **The traffic runs the other way too, since 2026-08-25.** Home's **Strain** pillar reads this sub-app's data: `dailyMuscleSetLoad` (`repositories/training-stats.ts`) shares its FROM/WHERE with `muscleSetsInRange` and totals role-weighted working sets per day, and `src/lib/home/readiness.ts` grades yesterday against the mean over prior *training* days. Two consequences for anyone editing here. **Changing what counts as a working set now moves a Home pillar**, not just the volume section. And the sum across muscles is *tissue loaded*, not sets performed — a compound set is 2.0 units — so it must never be printed to the user as a set count. Sharing the substrate is the point: Strain and the freshness figure can no longer contradict each other, which is exactly what the owner reported them doing.

Readiness (sleep/HRV) does **not** modify volume, and — corrected 2026-08-08 — `recommend.ts` has **no** readiness parameter (an earlier version of this line claimed the seam was in the signature; it never was). This is now deliberate, not deferred: readiness must never scale volume *automatically* — whether a low-recovery morning means backing off is a judgment call that depends on program phase, cause, and context, so it belongs to the Coach model (which reads readiness via `get_today_snapshot` and the engine's state via `get_training_recommendation`). The planned seam is a **caller-supplied adjustment dial** (e.g. `volumeScale`) the Coach passes when *it* decides — see `docs/coach-intelligence-review.md` §4 Phase 2.

---

## 5. Porcelain Ledger translation

FitBod's neon heatmap and Hevy's green grids, restated in ARC's language — no new tokens, no exceptions to the system:

| Genre convention | Porcelain Ledger form |
| --- | --- |
| Muscle-recovery body heatmap | **The freshness ledger:** typeset rows — muscle name, mono `96%`, a thin hairline track with a signal-colour fill. Freshness is a biological state, so signal colours are *sanctioned here*: optimal ≥ 80, caution 50–79, poor < 50. No silhouette, no gradients. |
| Set grid with green checks | Porcelain card per exercise block; `hairline-soft` row per set; columns SET · PREV (ink-muted mono `135×8`) · LB (mono input) · REPS (mono input) · RPE (mono, optional) · check. Completing a set stamps a **pine check** — completion is what pine means. Row text drops to ink-muted when done. |
| Rest timer takeover | A quiet line under the active block: mono `2:14` counting down, `+15 / −15` ghost chips, no modal, no glow. |
| PR confetti / trophies | A small mono **`PR`** tag in ink on the set row + one line in the finish summary (`Bench 8×140 — best e1RM to date`). No pine (it's not a completion), no signal colour (it's not a verdict). If it under-lands on device, the candidate upgrade is serif italic, not colour. |
| "Start workout" CTA | The **one pine action** on the hub is the "Train today" card's start button. Routines list and quick-log drop to ghost/porcelain rows. |
| Numbers everywhere | Every measured value mono: freshness %, e1RM, targets, elapsed, countdown. Serif only for screen titles and the finish summary's verdict line. |

The live-workout screen's one pine action is **Finish workout**; set checks are completion stamps (sanctioned pine, same as Home's mission circles).

---

## 6. Native / dependency flags

| Thing | Status |
| --- | --- |
| **In-app rest timer** (foreground) | pure JS — ships in slice C |
| **Background rest-timer notification** | needs `expo-notifications` → **native, new dev build** — deferred; batch with `expo-secure-store` / `expo-local-authentication` per project-status. Until then the timer is honest: it keeps counting on return to foreground (timestamps, not ticks). |
| **HR / VO₂max / readiness inputs** | HealthKit → **native** — deferred to wearables phase. VO₂max stays `—`. |
| **Coach model client** (`src/lib/ai/coach-service.ts`) | merged and live. The old `coach-assist.ts` wrapper seam was **deleted 2026-08-08** (never called; its premise went stale) — the Coach now reads the engine directly through its `get_training_recommendation` tool, and slice D's "AI refinement" happens as model judgment over that state, not a wrapper (see `docs/coach-intelligence-review.md` §4). |
| New JS deps | **none** — no react-native-svg (existing Sparkline covers charts), no timer libs. (`react-native-svg` was added to `package.json` on 2026-08-25 for work on another branch; nothing here imports it, and it is not in the owner’s binary.) |

---

## 7. Build sequence & verification

Order: **A → B → C** (each an independently shippable vertical slice, offline), **D** after the Coach window merges.

Per-slice gates (all green before handoff): `npm run typecheck` · `lint` · `format:check` · `db:validate` · `db:test` (new suites: `db/exercise-catalog.test.mjs`, `db/routines.test.mjs`, `db/training-engine.test.mjs` mirroring `db/nutrition.test.mjs`) · `npx expo export --platform ios`. Pure-engine math (e1RM, freshness decay, progression triggers) gets exhaustive headless tests — it's all DB-free functions on purpose.

**Integrator-merge points (Matt's main window folds these):**

1. `src/lib/db/migrations.generated.ts` — regenerate via `npm run db:bundle` after 0011–0013.
2. `package.json` — three new test files appended to the `db:test` chain.
3. `app/_layout.tsx` — three new `<Stack.Screen>` lines (`workout-live`, `routine-edit`, `exercise-detail`).
4. `app/(tabs)/data.tsx` / Training trend — **no change planned**; flag only if a richer trend is wanted later.
5. Docs: `project-status.md` §1/§2 rows, `data-model.md` new-tables section, a `decisions.md` ADR — written at merge per the docs-follow-reality rule.
6. **Migration numbers:** this window was reserved 0011–0013 (the 0007-next-feature note in project-status predates this dispatch); integrator finalizes exact numbers at merge — all three files are gap-tolerant until then.

---

## 8. Open questions for Matt (answer before or during slice A)

1. **Two loggers or one?** This spec keeps `workout-log.tsx` (quick, free-form) alongside the new structured `workout-live.tsx`. The alternative — one logger that grows modes — is cleaner in the tab bar of the mind but heavier to build and easy to regress. Preference?
2. **Goal setting:** the engine defaults to a longevity blend (compound 6–10 @ RIR 1–3, isolation 8–15, 10–20 sets/muscle/week). Worth a Settings choice (strength-biased vs hypertrophy-biased), or is the blend the point?
3. **Catalog size/curation:** ~300 seeded exercises curated by me from free-exercise-db, enriched with patterns/aliases. Want to review the seed list itself, or trust the curation and edit-by-archiving later?
4. **PR stamp styling** (§5): mono ink tag proposed; bless or redirect on device.
5. **RPE entry:** optional per set, hidden behind a tap (default) or always a visible column? (Strong shows it always; it adds a fourth number to every row.)

---

## 9. Phase 5 — the draft store and the matcher (2026-09-14)

### 9.1 A1 — why a draft store and not an in-progress workout

Two designs were on the table for "the live session must survive the app being killed":

| | a flagged `workouts` row | **a separate draft store (chosen)** |
| --- | --- | --- |
| Where the session lives while unfinished | `workouts` + `workout_sets`, `in_progress = 1` | `workout_drafts`, one JSON row |
| How stats exclude it | a predicate every reader must remember, forever | **structurally — no training query reads this table** |
| Abandoning it | delete the parent workout, cascade its sets | delete one row |
| Cost of getting it wrong | a half-typed set becomes a PR; an abandoned warm-up counts against weekly volume; both silent | nothing to get wrong |

The deciding constraint is the second row. Everything the training engine knows it computes from `workout_sets` at read time — `recentMuscleLoads` (freshness), `weeklyMuscleSets` (volume), `personalRecords` / `workingSets` (PRs, e1RM), `lastSessionSets` (the logger's own placeholders), `weekSummary`, `listRecentSessions`, the Coach's `read-tools.ts`, `assemble-self-review.ts`, the export. A flag puts an exclusion predicate in every one of them and in every query written after today. This is the owner's execution history with no server copy, so the failure mode — silent contamination — is the expensive one.

`health_sync_state` (0021) was considered as a host and rejected: it is named and documented as the HealthKit sync cursor, and a live workout parked in it makes that name a lie. `users.preferences` was rejected too — a draft is machine state, not a user choice, and it is rewritten on every keystroke.

**What survives a kill:** every exercise block and its order, every set with its weight / reps / RPE *exactly as typed* (strings, so a half-typed "1 " is still half-typed), set type, the completion stamps, the PR stamps, superset binds, the previous-session placeholders, the best-e1RM bar, the saved workout the session started from, the instant the session started (so the elapsed clock is honest, not restarted), and the rest timer's target instant if it has not already passed. The free-form logger (`workout-log.tsx`) keeps its drafted sets *and* its entry row, because that screen deliberately saves a typed-but-never-Added row.

**What deliberately does not survive:** an EDIT of an already-saved session (it has a stored copy — nothing unrecorded is at risk, and a resumable edit could only re-apply half a correction); the scheduled OS rest ALERT (it was queued with expo-notifications before the kill and is still queued, so re-arming would fire it twice — only the countdown is restored; since 2026-09-23 its id rides the draft so the resumed screen can cancel it, §14.8); scroll position, keyboard focus and the picker sheet.

**Guarantees, each pinned in `db/exercise.test.mjs` §10:** the draft round-trips byte-identical across a close-and-reopen of the database file; a full draft session writes zero `workouts` and zero `workout_sets` rows and moves none of freshness / volume / PRs / placeholders / the week; discarding leaves the draft store empty and the training history untouched; finishing clears the draft only after the write succeeds; a payload from another `version`, or junk, reads as "nothing to resume" rather than throwing on the mount path.

**Overwrite safety.** The logger keeps one live slot, so starting a new session while a draft exists would clobber it. Every door into the live logger on the hub therefore passes through one confirm — *Resume it* / *Start new* (destructive) / Cancel. Discarding, from the hub or from the logger's own **Discard workout** control, names what it is about to delete. *(Until 2026-09-23 the back-out confirm was the logger's discard; leaving no longer discards at all — §14 — except a new session left untouched within ten seconds of Start, §16.1.)*

### 9.2 A7 — the ranking, and what the resolver refuses

`src/lib/exercise/match.ts` is the single matcher; `resolveExerciseByName` and the picker's search field are two policies over it, not two implementations.

| Tier | Matches | Resolver uses it? |
| --- | --- | --- |
| 0 exact | folded name equals the query | yes |
| 1 alias | folded alias equals the query | yes |
| 2 prefix | name/alias begins with the query, at a word boundary | multi-word queries only |
| 3 contains | name/alias contains the query anywhere | **never** |
| 4 fuzzy | within tolerance of a whole name/alias | only if exactly one movement is closest |
| 5 fuzzy word | every typed word is within tolerance of a word of the name | **never** |

Ties break on: tier, edit distance, own-name before alias, shorter name, alphabetical — deterministic, because a list that reshuffles between keystrokes is unusable.

Two foldings do most of the work before any fuzziness is needed. The **normalise** lowercases, turns punctuation into spaces and de-pluralises each token ("Lat Pulldowns" → "lat pulldown", "Triceps" → "tricep"). The **squash** then removes the spaces, which catches every compound people write as one word — "pull-downs" / "Pulldown", "skullcrusher" / "Skull Crusher", "chinup" / "Chin-Up". Equality under the squash counts as *exact*, not fuzzy: the letters are identical, nothing is being guessed.

Only what is left goes to **bounded Damerau-Levenshtein** — transposition costs one edit, which is what makes "bnech" and "sqaut" work — with a tolerance that scales with length: 0 at three characters or fewer, 1 to five, 2 to eight, 3 above. The short-word zero is the guard that keeps "row" away from "raise" and "leg" away from "lat". Hand-rolled: no dependency was added.

**The alias source is the existing `exercises.aliases` JSON column** (0011), which already carries ~60 alternative names. No alias table and no migration were needed for A7 — and generic tolerance beats hand-listing misspellings, which is a list that is never finished.

The resolver's contract is unchanged where it matters: a unique match or null, never a guess. `Press`, `Bench`, `raise`, `pull`, `fly`, `extension` and `machine` all still resolve to nothing, because a wrong `exercise_id` attributes a set to the wrong muscles for the life of the database. Pinned in `db/coach-tools.test.mjs` §27 and `db/exercise-catalog.test.mjs` §8–§9.

### 9.3 What only a device can settle

- **The write-through's feel.** Each keystroke in the set grid now performs one small `INSERT … ON CONFLICT` (skipped when the serialised payload is unchanged). op-sqlite is synchronous, so if anything is going to stutter it is typing into a long session on a real phone. If it does, the fix is a short debounce on the payload — not a retreat from write-through.
- **The Resume card's place** at the top of the hub, above Train today, and whether a neutral plate is enough presence for it.
- **Whether a resumed rest timer should re-arm its OS alert.** It deliberately does not (the pre-kill notification is still queued); that assumption is only observable on a device where the rest alert has actually been seen to fire — which, per §6, has still never been confirmed.

---

## 10. Phase 6 — an exercise declares what it measures (B1, 2026-09-14)

Owner: *"Distance instead of reps for running workouts, etc."* and *"time for some exercises i.e. planks and running instead of reps."* Every set in ARC had been reps × load since 0003: the logger asked a plank for reps and had nowhere to put five kilometres.

### 10.1 The model

`exercises.measures` (migration **0046**) is the comma-joined subset of `reps · load · time · distance`, in that fixed order. A set carries the corresponding nullable columns — the existing `reps` / `weight_kg` / `duration_sec` (0013) plus the new `distance_m` (metres, canonical, so the km/mi toggle is display-only exactly as kg is).

**Why a CHECK'd text and not JSON.** CLAUDE.md §9: ARC owns this whole vocabulary, so it takes the CHECK. A JSON array would need `json_valid` and would still admit `["reps","reps"]` and `["load","reps"]` — three spellings of two facts. The CHECK enumerates **all fifteen** non-empty subsets, and that totality is the point: the domain is closed at four measures, so the CHECK can never need a sixteenth value and can never become the twelve-step table rebuild it would otherwise be on a table that parents two live foreign keys.

**Why not `logging_type`.** 0011's `logging_type` already sorts movements into seven buckets and three of them are this question. It is not enough: it cannot say load + time + distance or distance alone, adding a value to *its* CHECK is that same rebuild, and it is a **guess** on every row the app writes itself — the picker's New-exercise form derives it from equipment alone, so a custom "Running" is stored as a reps × load lift. `measures` supersedes it as the authority for what a set carries; `logging_type` stays (it still separates bodyweight from weighted from assisted) and remains what the forms author, with `measures` derived from it on write through one map (`MEASURES_FOR_LOGGING_TYPE`), so the two cannot drift.

**The cross-table rule lives in the repository.** "A set carries the fields its exercise implies" is enforced by `insertSet` (via `maskByMeasures`), not by a CHECK — the 0034 lesson: a cross-column CHECK passes on an empty fixture and then rejects the ALTER on a populated device, where the offending rows are the owner's own history. Surplus fields are NULLed rather than throwing, because every caller writes inside one transaction and a throw would roll back a whole session over one surplus field. The Coach's `log_workout` **card** masks with the same function, so the confirmation promises the row that will actually exist.

### 10.2 The backfill

Pass 1 derives from `logging_type` for every row. Passes 2–4 then correct **by name**, which is what reaches the custom exercises the picker mis-typed:

| Pass | Result | From |
| --- | --- | --- |
| 1 | `reps,load` | `weight_reps`, `weighted_bodyweight`, `assisted_bodyweight` |
| 1 | `reps` | `bodyweight_reps` |
| 1 | `time` | `duration` |
| 1 | `load,time` | `weight_duration` |
| 1 | `time,distance` | `distance_duration` |
| 2 | `time` | plank · wall sit · dead hang · hollow hold |
| 3 | `time,distance` | run (word-anchored) · jog · sprint · treadmill · cycl · bike · rowing · erg · swim · elliptical · hike · ruck · walk (not lunge) |
| 4 | `load,distance` | farmer · carry · sled · yoke |

Shipped catalog after the backfill: **plank** `time` · **treadmill run / rowing erg / stationary bike / incline walk** `time,distance` · **farmer's carry** `load,distance` (the owner's own framing; nothing is orphaned, because no screen has ever written `duration_sec`) · **push-up and the other bodyweight movements** `reps` · everything else `reps,load`.

Three traps the name passes are written around, all real: `*run*` matches "t**run**k rotation" (so `run` is word-anchored); `*row*` would have swallowed Barbell / Dumbbell / Seated Cable / Machine Row (so only `rowing` and `erg` match); `*walk*` catches the Walking Lunge (excluded).

### 10.3 Stats: what each measure can and cannot claim

- **e1RM, PRs by load, and progression apply only to `reps` + `load`.** A plank can never set an estimated 1RM — already true arithmetically (`countsForE1rm` rejects a null load or null reps) and now stated as a property of the movement, which is what lets the detail screen *omit* an e1RM panel rather than draw one that would only ever read "—".
- **Three new records, and the honesty is in what is not answered.** *Longest* (the plank record) and *Farthest* are unambiguous. *Best pace* is seconds per kilometre over pieces of at least `PACE_PR_MIN_M` = 400 m — below that a sprint's pace would own the record for every distance forever. It is still one number across all distances, which is a real simplification: a 5 km PR pace and a half-marathon PR pace are different achievements. Per-distance bests are a table, not a record, and wait until there is history worth tabling.
- **Freshness is duration-aware for endurance work; weekly VOLUME is not.** The asymmetry is deliberate. Freshness models systemic fatigue, where an hour of running plainly costs more than a minute. Weekly volume is measured against MEV/MAV/MRV, landmarks derived entirely from resistance-training sets — scaling a run to 4.5 "sets" of quads would compare it to a scale it was never on and report that an easy hour had pushed the owner past his maximum recoverable volume. One row, one set, there.

**The calibration** (pinned in `db/training-engine.test.mjs` §5c, which is the specification): a **45-minute run with no RPE reads quads 57 and calves / hamstrings / glutes 75** — recovering, roughly a third of a twelve-set leg day. An easy 45 minutes (RPE 5) reads 75; a hard one 57. A run logged with no duration falls back to one working set (quads 88), because a distance-only import still happened. Ten hours — the `duration_sec` ceiling — caps at 11, above the model's floor and well below the ~44 units a hand-asserted "Spent" implies, so nothing inferred can out-assert the user. A **60-second plank is one set of abs (88)**, not a tenth of one: `time` without `distance` is a hold, and a hold is one set however long it lasts.

### 10.4 What changed above the data layer

- **Loggers.** `workout-live` draws its columns from the block's `measures` (canonical order; the `Prev` column is the one that yields when a movement measures three things). The clock is an `mm:ss` field on the full punctuation keyboard — no iOS number pad has a colon — with a tolerant parser where a bare `60` is a minute. *(Superseded on device, 2026-09-23: the clock is now a number pad whose digits fill from the right — §10.5.)* Distance is typed in the user's own unit and stored in metres. `workout-log`, whose exercise is free text, resolves the typed name through the **same** `resolveExerciseByName` the repository will use, so the fields on screen are the fields that will be stored.
- **`DRAFT_VERSION` 1 → 2.** `DraftSet` gained `time` and `distance`, `DraftBlock` gained `measures`. A v1 payload is discarded, not migrated — the first real use of the mechanism 0045 shipped for. The one abandoned draft on the device evaporates on first launch.
- **Import.** The extraction prompt said *"Time-only rows: skip"*, so a screenshot of a run imported as nothing. It now asks for `durationS` (seconds) and `distanceM` (metres, converted from whatever the source showed), and a row with only those is a complete set. The review screen shows them; it does not yet let you edit them — a duration and a distance are printed as single unambiguous tokens, and when one is misread the honest repair is to remove the set rather than retype a number the photo does not support.
- **Coach.** `log_workout`'s set item gained `duration_s` / `distance_m` (+31 tok), paid for by deleting its `name` property (−30 tok) — a required field asking the model to invent a string for a column the owner retired on 2026-08-14 and nothing has rendered since. Net **+1 token**; neither §6 ceiling moved. The training reads report per-session `setSeconds` / `setMetres`, which costs nothing against that budget because it is payload, not schema.
- **D3's seam.** A set with `duration_sec` + `distance_m` and no reps is a first-class row, pinned as such — which is what ingested HealthKit workouts will map onto.

### 10.5 What only a device can settle

- **The `mm:ss` field — answered on device, 2026-09-23.** It was the only input in the app on `numbers-and-punctuation`, and this section asked whether reaching for a colon mid-set was acceptable, or whether it should become two number fields, or stopwatch-style digit entry. Owner: *"plank time should not require me to put in a colon, should automatically fill right to left"* — not acceptable, and the third option. What shipped:
  - **One field, every set grid.** `DurationField` (`src/components/exercise/duration-field.tsx`) is the time input in the live logger's set grid — which is also the session editor and the watch-session fill — and in the free-form logger's entry row. No set duration is typed on `numbers-and-punctuation` any more.
  - **A plain number pad with the Done bar, filled from the right.** `1` → `0:01`, `13` → `0:13`, `130` → `1:30`, `1305` → `13:05`, `13050` → `1:30:50`; Backspace shifts the last digit back out. The colons are drawn, never typed, and a leading zero is not a digit — it moves nothing on the clock. The field is driven by the key pressed, not by the native text, so a caret UIKit left mid-clock cannot put a digit anywhere but the right-hand end.
  - **The stored value is unchanged.** Still `workout_sets.duration_sec`, whole seconds, read by the same `parseClock` from the same `m:ss` text the draft always held — no migration, no `DRAFT_VERSION` bump. A draft typed on the old keyboard reads the way it was typed: a bare `90` was ninety seconds, so it opens as `1:30`, not `0:90`. A stored `0` opens as `0:00` rather than blank, so the editor's delete-and-reinsert cannot turn it into NULL.
  - **Seconds past 59 are normalised on commit, not rejected.** `190` reads `1:90` while it is typed and `2:30` when editing ends (blur, or the Done bar); minutes past 59 carry the same way (`60:00` → `1:00:00`). Rejecting the `0` would strand the user mid-number, and normalising as they type would move digits under their thumb (`1 9 0` → `2:30`, and the next `5` lands on `23:05` instead of `19:05`). Commit only re-spells — 1:90 and 2:30 are the same 150 s — so a Finish tapped with the field still focused saves the same seconds a blur would have, and the free-form logger does not count a re-spelling as a new entry (it would otherwise save the set just Added twice).
  - **The maximum is five digits,** `9:59:59` — the last value `duration_sec < 36000` stores. A sixth digit is refused. What five digits can still spell past the limit (`9:99:99`, 38,439 s) is kept exactly as typed and flagged by the loggers' existing over-limit guards, the same as an over-limit weight; nothing is clamped to a number nobody typed.
  - **A3 and the microwave meet on the first key only, and split by key.** Focusing a filled field selects it (A3), so the first *digit* starts a new number — the free-form logger keeps the last set's time after Add, which is exactly A3's case. The first *Backspace* does not clear it: an existing value opens as its digits, and Backspace edits the last one (`1:30` → `0:13`). The replacement is decided in JavaScript, so it holds even where the native highlight does not survive the tap.
  - **44 pt without moving the grid.** The field is 44 pt tall and gives back 5 pt of margin each side: it fills the free-form logger's 44 pt well exactly, and overhangs the set grid's 36 pt well by 4 pt above and below — inside the row's padding — so the row keeps its height and the wells stay level with the weight, reps and distance wells beside it.
  - **Not changed:** the `Prev` column and the set lines elsewhere still print a duration through `formatClock`, which runs minutes past 59 (`90:50`), where the field draws `1:30:50`. The two agree under an hour, which every plank does; aligning `formatClock` would also change the live elapsed clock, so it is left as a follow-up rather than done under this change.
  - Pinned headlessly in `db/exercise.test.mjs` §12 (every example above, backspace, normalisation, empty, the hour boundary and the maximum, plus every buffer up to five digits and every storable second) and `db/screens-render.test.mjs` §22 (the set grid and the entry row render a number pad, and a stored 90 s set draws `1:30`).
- **What the stopwatch field still needs a phone for.** That `onKeyPress` reaches JavaScript for every number-pad key (RN 0.86 emits it from `textInputShouldChangeText`; if it did not, the field would refuse every digit — total and obvious, not subtle). Whether the raw digit flashes for a frame before the drawn clock replaces it (`0:013` → `0:13`). Whether A3's highlight survives the tap here, and whether a highlighted value that backspaces by one digit rather than clearing reads as right. Whether the 4 pt overhang actually takes a thumb above and below a set-grid well. Whether VoiceOver's reading of `1:30` and the field's hint are enough to type blind.
- **Three value columns at 375 pt.** Nothing in the shipped catalog measures three things, so the `Prev`-column fallback is untested by the owner's own use.
- **Whether a session of only endurance movements should log as `kind: 'cardio'`.** The live logger still writes `'strength'` for everything; changing it would move the hub's Zone-2 minutes, so it is left for the owner to call.
- **The ten-minutes-per-set calibration itself.** It is anchored to one reading (45 min → quads 57), and the only test that matters is whether, the morning after a long run, the figure matches how his legs feel.

---

## 11. Phase 7 — ingested workouts reach the training data (D3, 2026-09-14, migration 0054)

Backlog **D3**, first slice of `docs/spikes/ingested-workouts.md`. The pairing half — the link
table, the overlap rule, the de-duplication of the Coach's two training reads — is documented
in `docs/wearables-subapp.md` §17. This is what it means on the Train side.

### 11.1 Three outcomes, and they stay distinguishable

`src/lib/exercise/activity-load.ts` maps a raw `HKWorkoutActivityType` int — never the label,
because `mapping.ts` says the names churn across SDK versions — to one of three answers:

| outcome | types | behaviour |
| --- | --- | --- |
| **inferred** | 52 Walking · 24 Hiking · 37 Running · 13 Cycling · 35 Rowing · 46 Swimming · 16 Elliptical · 44/68 Stairs · 60 XC skiing · 64 Jump rope · 9 Climbing · 61 Downhill skiing | contributes fractional load, **marked inferred** |
| **blank** | 50 Strength training · 20 Functional strength · 59 Core training | contributes nothing and **asks** (§11.3) |
| **refused** | 62 Flexibility · 33 Prep & recovery · 80 Cooldown · 29 Mind & body · 57 Yoga · 66 Pilates · 63 HIIT · 28 Martial arts · 73 Mixed cardio · 11 Cross training · 69 Step training · 3000 Other · anything unmapped | contributes nothing and **never asks** |

Separating *refused* from *blank* is the honesty rule in operational form. A HIIT session left
"blank" would sit in an inbox forever asking a question ARC cannot frame — burpees or an
assault bike are not the same body — and a stretch is not fatigue, so yoga contributes a real,
deliberate zero rather than an absence.

### 11.2 The numbers are role weights, and the dose is 0046's

Each entry is a **role weight** on exactly the scale `exercise_muscles` already uses: 1.0 is a
primary mover, 0.5 an assist. Duration is applied afterwards by the endurance rule from §10 —
ten minutes per working set, capped at `ENDURANCE_EFFORT_CAP` — which is the same arithmetic a
run *logged in ARC* already gets.

That shared scale is the point. **A 45-minute run ingested from the watch reads exactly as a
45-minute run typed into the logger does** (quads 57), because it is the same calculation on
the same units. A per-hour table of "fractional sets" would have been a second dose model for
the same hour. The cap comes free with the rule: a six-hour walk reaches 18 effort units ×
0.25 = 4.5 → quads 57, a long day on the feet rather than a leg day. A session under ten
minutes contributes nothing — HealthKit emits a workout object every time the Watch decides
you walked to the car.

Walking is the owner's own calibration (*"minorly effect the legs and not much else"*): quads
0.25 · calves 0.25 · glutes 0.2 · hamstrings 0.15, i.e. a 45-minute walk puts quads at **87**.
Everything else is scaled against running, whose primaries sit at a full 1.0.

### 11.3 Provenance, and the two firewalls

**`MuscleLoad.origin`** (`'set'` | `'ingested'`, defaulting to `'set'`) and
**`MuscleFreshness.inferredShare`** are 0034's rule in its third application: *"a number of
unknown origin entering the rollup … wearing the same face as a number the user asserted"*. A
part-inferred muscle says **Part inferred** under its name in the ledger, the body figure's key
names every such muscle, and `freshnessSummary` says it aloud for VoiceOver. A hand-set anchor
still wins the one provenance slot on the row — an assertion outranks a derivation, and two
stacked qualifiers on a 9 pt line is noise rather than honesty.

Two firewalls, both structural rather than remembered:

1. **A paired session infers nothing.** The sets are the session; the owner typed them.
   Without this, a workout logged in ARC and recorded by the watch would deplete its muscles
   twice — the fatigue-model version of the Coach's double-count.
2. **Weekly VOLUME takes no inferred load at all.** `muscleSetsInRange` counts *sets worked*
   and is printed to the owner as a set count; a walk contributes no sets, and the MEV/MAV/MRV
   landmarks it is measured against are derived from resistance training alone. The firewall
   needs no predicate: volume reads `workout_sets`, and an ingested session has none.

Both halves of the ledger are assembled by one function, `muscleLoadsForFreshness` — the hub's
body figure and the per-muscle screen must never be able to concatenate different halves.

### 11.4 The blank

An unpaired, strength-coded ingested session is an open question, so it appears on the **Train
hub** — a training task, not a Data-tab reference row — as a ruled plate headed *From your
watch*, one row per session: *"Strength session from Apple Health · 47 min · Garmin · muscles
unknown"*, with **Log sets** opening `workout-live` seeded with the ingested row's id.

**It is the LAST section on the hub** (owner, on the device, 2026-09-21: *"should be at the
bottom not the top of the page"*). It shipped under Train today, where it argued with the one
thing the screen exists to answer, and the same round of feedback largely emptied it: pairing
now reaches a session logged without a start time (§11.7), so most of what used to queue here
never queues at all. What is left is a genuine remainder, and a remainder belongs after the
record it did not join. Its empty behaviour is unchanged — it renders nothing rather than
standing empty, for the reason below.

That seeded session takes its **day, duration and start instant from the watch**, not from the
elapsed clock: the session happened this morning and is being typed up now, so timing the
typing would be the wrong number. On Finish it writes the `workouts` row and the link together,
`linked_by = 'user'`. The id rides in the live draft (`LiveDraft.ingestId`) for the same reason
`routineId` does — an app kill mid-fill must not forget which session the sets belong to.

**One question per session, not per HealthKit object** (round 3, owner items 82/83). A
session two apps wrote to Apple Health (Garmin Connect and a second writer) is two rows; the
inbox reads them as one session, asks once through the best copy, and stops asking when either
copy is paired. Before that the twin stayed here after its sibling was filled in, and filling
it in too made a second logged session for the same hour. `docs/wearables-subapp.md` §25.

Two bounds keep it from becoming an inbox nobody opens: a **14-day horizon** (switching this on
against the 90-day backfill would otherwise produce forty questions on day one), and the plate
renders **only when there is something to ask** — unlike Saved workouts and Recent sessions, an
inbox with nothing in it is not a record standing empty, it is a permanent "nothing to do"
panel on the hub of a phone with no watch.

A paired session shows **once**: the Train hub's Recent-sessions row prints what the watch
measured (`Garmin · 612 kcal · 8.4 km · avg 142 · max 171 bpm`) on its own line under what the
owner typed, and the Data tab marks its copy *logged in ARC* rather than presenting a second
workout.

**Heart rate joined that line on 2026-09-19** (D3b — the spec is
`docs/wearables-subapp.md` §18). Three things about it belong here, because they are facts
about these screens rather than about the HealthKit seam:

- **The session editor finally renders its pair.** `workout-live` has loaded
  `WorkoutDetail.ingested` since `0054` and never drawn it. It now prints the same string as
  one mono line under the header while `editing` — this is the screen where the owner asks
  *"how hard was that actually"*, and the answer was one join away. The seeded *filling-in*
  line is untouched: it identifies the session, which is a different job.
- **`ingestDetail` returns two strings now.** It takes `{ spoken: true }` and yields *"average
  heart rate 142, peak 171 beats per minute"*. The hub's row interpolates the watch line into
  its `accessibilityLabel`, and whatever that label says VoiceOver speaks — `avg 142 · max 171
  bpm` read aloud is a string of tokens rather than a measurement. Both the hub and the editor
  compute the display form and the spoken form separately; one variable feeding both was the
  bug waiting to happen.
- **No signal colour, and no verdict.** The clause is mono and muted like the rest of the
  line. The design firewall marks biological *state*, and a bare 142 has none: what it means
  depends on the load in that session, which ARC does not hold. Nothing on the training side
  interprets it — no zones, no freshness input, no volume input (§11.3's second firewall still
  holds: an ingested session has no sets, and an intensity multiplier would be a second model
  of the same hour).

### 11.5 Tests

`db/training-engine.test.mjs` §9: the walk's four muscles and nothing else, at the stated
weights, labelled inferred; the ingested/logged run parity at 57; the floor and the cap; HIIT,
yoga and an unmapped type contributing zero and never asking; a strength session contributing
zero and entering the inbox with its span; the blank answered by a fill; a paired session
inferring nothing and the ledger staying byte-identical; **a DAY-paired session inferring
nothing either, and the ledger byte-identical for it too**; weekly volume byte-identical while
freshness moves.

### 11.6 What only a device can settle

- **The twelve role weights.** They are judgement, like the recovery windows beside them, and
  the only test that matters is whether the figure the morning after a long walk matches how
  the owner's legs feel.
- **Whether `Core training` belongs in *blank* rather than *inferred*.** "Abs, primary" is
  tempting; a session coded Core training on a Garmin is frequently a whole circuit.
- **The 14-day blank horizon**, against a real backfill on a real device.
- **Whether the day rule pairs the right things** (§11.7), which is the whole of it: on a day
  when the owner logs a lift without a start time and the watch also recorded a walk, and
  nothing else, the two pair if their durations are within the tolerance — a 45-minute walk
  and a 30-minute lift would. Nothing on screen can prove that wrong; only he can, and the
  unpair tap is the whole remedy. If it happens often, the next lever is the activity coding
  (a walk is `inferred`, a lift is `blank`), not a tighter tolerance.
- **Avg/max HR** — no longer deferred; built 2026-09-19 as D3b
  (`docs/wearables-subapp.md` §18). What a device still settles on *these* screens: whether
  `avg 142 · max 171 bpm` reads as one line under a session title at 10 pt mono on the hub,
  how the spoken form sounds in VoiceOver, and — the question under all of it — whether Garmin
  Connect writes in-workout heart rate to Apple Health at all.

### 11.7 The day rule reaches the sessions the owner actually logs (2026-09-21)

The pairing rule itself is `docs/wearables-subapp.md` §17.7 — this is what it means on the
Train side. Until this round, only sessions from the **live logger** could pair, because only
the live logger writes `workouts.started_at` and pairing was span overlap. Everything else —
the free-form logger, a backdated entry, a photo import, anything the Coach writes — sat
unpaired forever, its watch copy queuing in the blank inbox beside the sets the owner had
already typed. The owner overruled that from the device. A logged session with no start time
now pairs with an unpaired ingested session on the **same logical day**: outright when it is
the only one, otherwise on the closest duration and only inside a stated tolerance (the shorter
must be at least half the longer), and never by guessing when there is nothing to choose on.

Three consequences that are facts about these screens:

- **The blank inbox mostly empties**, which is what moved it to the bottom (§11.4). A
  strength-coded session the owner logged the sets for is now *paired*, so it stops asking.
- **The pair says how it was made.** A day pair ends its watch line `· same day` (spoken:
  *"matched by day, not by clock"*) — on the hub's Recent-sessions row and in the session
  editor. A span pair says nothing extra: it shares a clock and needs no caveat.
- **Unpairing is one tap, on the watch line in the session editor.** No confirmation, because
  nothing of the owner's goes — the sets stay, the watch's record stays, and what is discarded
  is an inference ARC made. The pair is then **refused**, so the next sync does not remake it;
  a hand link from the blank inbox clears the refusal again.

The two freshness firewalls in §11.3 hold unchanged and by construction: "a paired session
infers nothing" is one predicate on the *existence* of a link and never on how it was made, so
a day pair is de-duplicated exactly like a span pair. Unpairing hands the watch's record its
inferred load back, which is the correct reading once ARC has been told it was a session of its
own.

## 12. Phase 8 — the away-gym bit (C13, 2026-09-14)

Owner: *"for when I am not at my home gym, I can make note of that and ARC can adjust intelligently"* — a stiffer machine must not read as a regression. The full argument is `docs/spikes/gym-away-note.md` (approved, all three questions as recommended); this section is what was built.

### 12.1 The governing sentence

> **An away session is real training and unreal measurement.**

It happened, it fatigued you, it counts as volume. Its *numbers* are not comparable to the home baseline — **in either direction**. Everything that counts **work** includes it; everything that compares **load** excludes it from the baseline while still showing it.

### 12.2 The flag

```sql
ALTER TABLE workouts ADD COLUMN away integer NOT NULL DEFAULT 0 CHECK (away IN (0, 1));
```

Migration **0055**. A column and not `workouts.notes`, because every consumer that changes behaviour is SQL or a reducer over SQL rows, and 0034's header already states the rule: provenance is a column. A **bit** and not a four-value enum, because the *behaviour* is binary and widening a CHECK on `workouts` — the parent of `workout_sets.workout_id`, i.e. the whole execution history — is the twelve-step rebuild. A nullable `gym_id` **beside** the bit later is one additive ALTER, and `away = 1 AND gym_id IS NULL` reads perfectly well as "somewhere else"; named gyms are deliberately not v1.

`NOT NULL DEFAULT 0` because every workout already on the device *was* at home — there was no other option when it was logged.

### 12.3 Six consumers, three answers

| Read | Away sessions | Why |
| --- | --- | --- |
| `personalRecordsFrom` | **excluded** | `bestE1rmKg` is a bar every future session must clear. A false PR raises it permanently and the next four home sessions then read as a stall — the exact complaint, arriving a month later and much harder to diagnose. A *missed* real PR is recoverable next session. So: no record **even when the numbers are the best on record**, and the control's own copy says so. |
| `toggleDone` (the live PR stamp) | **excluded** | Same rule, live. Turning the flag on mid-session also clears the stamps already earned — a "PR" tag left standing would contradict the line of copy directly beneath the control. |
| `suggestProgression` | **excluded** | The stall branch *is* the false-deload path: `STALL_SESSIONS` sessions with no gain and reps below the top of the range is exactly what three weeks on stiffer machines produces. |
| `lastSessionSets` (prefill) | **deprioritised** | The most recent **non-away** session, falling back to any when there is none. A confirmed placeholder becomes a real logged set, so away numbers leak into history by the quietest route available. One `ORDER BY w.away, …` does the whole of it. |
| `e1rmSeriesFrom` (the chart) | **kept and marked** | Deleting them would be a different lie: the session happened and the owner will look for it. The point draws **hollow** (`Sparkline`'s new `marked` prop) — a *form* difference, never a colour, because this is behaviour and signal ink marks biology. |
| freshness · weekly volume · `weekSummary` · the strain pillar · the self-review | **untouched** | **None of them reads a weight.** `muscleFreshness` multiplies role weight × effort(rpe, failure) × decay; the rest count role-weighted sets and minutes. A set to RPE 8 on a stiff machine fatigues the muscle exactly as much as one at home. `db/training-engine.test.mjs` §9(e) asserts these readings are *identical* with the flag on and off — the test exists so a later pass does not "complete" the feature by adding a branch. |

**One deviation from the spike (§3.3b).** It proposed excluding away sessions inside `exerciseSessionTops`. That reducer also feeds `app/exercise-detail.tsx`'s History list, so dropping them there would erase the session from the one screen built to show it. The flag rides on `SessionTopSet` instead and **`suggestProgression` refuses it** — the false-deload path closes at the branch itself, the history stays honest, and a future caller cannot feed the engine away numbers by accident.

### 12.4 The control

One quiet pressable in the live logger's clock row, in the **label voice** — `AWAY GYM`, hairline outline off, `border-ink bg-paper-dim` on, the protocol editor's chip vocabulary. **No accent**: that screen's budget is one primary action (Finish workout) plus the completion stamps. On, one serif muted line sits beneath it:

> *Loads from this session won't set records or steer progression, even if they're the best on record. It still counts as training.*

That sentence is the entire feature, said where the decision is made — including the corner case the owner will hit first, where the away gym's machine is *easier*.

**Off by default on every session and never remembered.** The failure modes are asymmetric: forgetting to turn it *on* costs one session's PR fidelity and is fixable afterwards on this same screen; forgetting to turn it *off* would silently kill PR detection at home, indefinitely, with no symptom.

**`DRAFT_VERSION` 2 → 3.** `LiveDraft` gained `away`; a v2 payload is discarded rather than read as "home", which would be right almost always — the wrong standard for the one flag whose job is keeping an incomparable load out of the baseline.

**Editable afterwards, with nothing to re-derive.** PRs are awarded live and never stored and every other affected read is computed on demand, so flipping the flag on a two-week-old session simply changes what the next read returns. `replaceWorkout` **preserves** an omitted flag rather than defaulting it — silence from a caller is not an assertion of "home".

### 12.5 The Coach

`get_training_summary.recentSessions` rows gain `away: true` (omitted on home sessions — payload, not schema, so it costs the prompt budget nothing), and the tool description gains one sentence:

> *`away: true` means a different gym — those loads are not comparable, so never call them a regression.*

That sentence is the Coach's entire share of the feature; it needs no arithmetic at all. **+36 tok**, paid for with **−21** in the same two training tools: `get_training_recommendation` no longer claims "program week (and whether it is a deload)" — a `recommendation.program` field that *cannot* appear, since programs were retired on 2026-08-11 and the recommender's schedule branch was deleted — and `get_training_summary`'s own "(default 28)", which its `days` property restates verbatim. Net **+17 tok**, 9,224 → 9,241 against the 9,250 ceiling. **Neither ceiling moved.**

### 12.6 What only a device can settle

- **Whether the chip is findable.** It is deliberately quiet and sits beside the clock; the question is whether it is quiet enough to ignore for months and still obvious in a hotel gym on the first try.
- **Whether "off every time" is the right default in practice**, on a two-week trip where the answer is "away" fourteen days running. The asymmetry argues it is; only a trip will say.
- **The hollow bar.** At 120 pt the e1RM spark draws twelve ~9 pt bars, and an outlined bar at that width has never been looked at on a phone.

---

## 13. Phase 9 — catalog first, and the AI writes the entry (C12, 2026-09-14)

Owner: *"ai add exercise replaces ai search (search catalog first)."*

### 13.1 What the old door did, and why it is retired

**AI exercise search** (Phase 4, bullet 6 above — `src/lib/exercise/ai-search.ts`, now **deleted**) was a standing third entrance beside browsing and the manual form. It sent the model the **catalog index** — every live movement's id and name — and asked it to pick.

That is a retrieval problem ARC already solves better than a model can: A7's ranked matcher (`src/lib/exercise/match.ts`) folds plurals and punctuation, reads aliases, tolerates transposition, and answers *"lat pulldowns"*, *"pull-downs"*, *"skullcrusher"* and *"bnech press"* offline, deterministically, in about a millisecond. Paying a round-trip to re-derive that was the expensive way to be less reliable — and the model could return an id for an archived movement, or invent one outright.

So the search is the catalog's, and the model is asked only the question the catalog cannot answer.

**Removed:** `src/lib/exercise/ai-search.ts` (the module), `AiSearchView` (the picker's mode), the standing "Find with AI" button, and every export of that module — `searchExercisesWithAI`, `isExerciseSearchAvailable`, `ExerciseSearchUnavailableError`, `parseExerciseSearch`, `resolveSearchMatches`, `buildExerciseSearchRequest`, `EXERCISE_SEARCH_SYSTEM_PROMPT`. `db/exercise-ai.test.mjs` §6d asserts the file is gone **and** that nothing in `src/` or `app/` still imports it or calls anything it exported — a dead module nobody imports is the failure this guards against, not just a missing file. **No route was added or removed:** the picker is a `Modal` component, never a screen, so `app/_layout.tsx` is untouched.

### 13.2 The gate: `offersAiEntry`

```ts
offersAiEntry(entries, query) // src/lib/exercise/match.ts
```

True when something was typed **and** nothing matched above the matcher's weakest tier. The line sits under `TIER.fuzzy` and above `TIER.fuzzyToken`, exactly where `match.ts`'s own docblock already puts it: tiers 0-4 are statements about the **letters typed** — an exact fold, an alias, a leading phrase, a containment, a whole name a few edits away — while FUZZY WORD is the one tier that is a *reach*, and the tier `resolveUniqueMatch` refuses outright for the same reason.

| Typed | Tier reached | Door |
| --- | --- | --- |
| `bench press`, `RDL`, `lat pulldowns`, `skullcrusher` | exact / alias | shut |
| `curl`, `press` | contains — lists every one | shut |
| `bnech press`, `sqaut` | fuzzy | shut |
| `jefferson curl` | fuzzy word only | **open** |
| `landmine press`, `zercher squat` | nothing | **open** |
| *(empty)* | — | shut |

The empty-query case lives inside the gate rather than at the call site, so there is one answer to "is the door drawn": nothing typed is not a question.

> **Superseded in part, round 3 (2026-10-21), §17.5.** The owner: *"add with ai doesn't show up in regular add exercise button"*. The door is now drawn on **every** search, at the foot of the results. `offersAiEntry` no longer decides whether it is there, only what the row says (`aiDoorCopy`). The table above is now the table of which sentence appears.

**A known limit, pinned rather than papered over.** `hack squat` keeps the door **shut**: "hack" is one substitution from the *Back Squat* alias, which is a whole-name FUZZY match and confident by every definition this module has. The owner gets Back Squat at the top of the list and the manual **New exercise** door. Widening the gate to catch it would mean distrusting tier 4 everywhere — the tier that makes `bnech press` work, a far commoner case than a one-letter collision with a real movement.

### 13.3 What the model is asked for

`src/lib/exercise/ai-add.ts` — a whole `exercises` row's worth of facts: name, **aliases**, equipment, primary/secondary muscles, `measures` (0046), `logging_type`, pattern, mechanic, unilateral, instructions.

- **No catalog index rides with the request.** That is the whole of catalog-first, and it is also why the prompt is a fraction of the retired one: the ~70 id/name pairs were the bulk of every search request. ~571 tokens of system prompt, one-off and uncached, pinned at a ceiling of 600 in `db/exercise-ai.test.mjs` §6b. ARC has no `ESTIMATOR_PROMPT_CEILING` pattern for one-off prompts — the only prompt budget in the repo is the Coach's registry-wide one (`db/coach-eval.test.mjs` §6), and this is a separate turn with no tools, so it is not part of it. The test pins a measured number rather than inheriting an allowance.
- **The model proposes, the parser disposes.** Every enum is checked against ARC's own vocabulary, and the **sixteen-muscle vocabulary is enforced at the boundary** — a muscle outside it is dropped here rather than at 0011's CHECK inside `createCustomExercise`'s transaction, which would roll the whole movement back with an opaque failure.
- **Rejected whole, never half-kept.** No name, no legal equipment, no legal `loggingType`, or no surviving primary muscle: throw. Half a definition looks like a catalog entry and is not one — a movement with no primary muscle contributes nothing to freshness, weekly volume or the body figure, for ever, silently. That is the 2026-08-14 null-`exercise_id` bug wearing a different hat.
- **`measures` both ways.** A legal canonical string from the model wins; anything else derives from `logging_type` through the one `MEASURES_FOR_LOGGING_TYPE` map. Both directions are needed — the derivation cannot express a carry's load + distance, and the model cannot be trusted with a sixteenth value.
- **Aliases are finally written.** `exercises.aliases` has existed since 0011 and only the seed ever filled it, so a custom movement answered to exactly one spelling. `createCustomExercise` now persists them (trimmed, de-duplicated, never an echo of the name, `NULL` rather than `[]` when empty), which is most of what makes an AI-authored movement findable again next month — and it is what closes the gate for that movement afterwards.

### 13.4 Provenance: migration `0056`

```sql
ALTER TABLE exercises ADD COLUMN source text CHECK (
  source IS NULL OR source IN ('seed', 'user', 'ai')
);
UPDATE exercises SET source = 'seed' WHERE is_custom = 0;
```

**Not `is_custom`.** That column answers "did this ship with the app"; `source` answers "who authored the facts in it". A movement the owner typed into the three-field New-exercise form and one a model authored — aliases, secondary muscles, pattern, mechanic, `measures` — are both `is_custom = 1` and are not equally trustworthy. Those muscles feed `exercise_muscles`, and through it freshness, weekly volume and the body figure; when a definition looks wrong in two months, the first question is who put it there. 0034's rule again, and `recipe_ingredients.resolved_by` is the direct precedent down to its vocabulary.

**Custom rows are left NULL by the backfill, deliberately.** The retired AI-search path created movements through the same `createCustomExercise` and left no mark, so an existing custom row could be either. Writing `user` over that would assert something nobody knows — exactly the failure the column exists to prevent. `NULL` means "authored before provenance was recorded", which is true.

The mark is **visible**: the review card carries it before the row exists, and the catalog row afterwards reads `AI` where it would otherwise read `Custom`. A mark nobody can see is not provenance.

### 13.5 The flow

Search, nothing confident, **Add with AI** (in the results plate, under whatever weak guesses the search did turn up, outlined, no accent), the view opens **already running** on the words already typed with no second field, a **review card** listing every fact that will land — including the aliases and secondary muscles nothing else would ever show — and **Save & add** writes the row and picks it into the session like any other exercise. Nothing is written before Save.

**Offline** is an honest state and a specific one: *"Couldn't reach the model. Browsing and 'New exercise' still work offline."* — which is true, and names which half is down. No key at all means the door is never drawn.

### 13.6 What only a device can settle

- **Whether the door is findable where it now sits.** It moved from a standing button at the top of the picker into the results plate; the gain is that it only appears when it is the right answer, and the risk is that it appears below the fold on a long list of weak guesses.
- **How often the gate is right.** `hack squat` is the known false negative; the real question is how many of the movements the owner actually reaches for land on the wrong side of tier 4.
- **Whether a one-shot entry is good enough**, or whether the review card needs to be editable before Save. It is deliberately read-only for now: the manual form is one tap away and re-running the model is cheaper than building a second editor.

---

## 14. Phase 10 — leaving, re-timing and reordering a session (2026-09-23)

Three owner notes from the device, verbatim: *"confirm in progress workouts not getting cleared, should be same for going to rest of the app"* · *"workout duration should be editable"* · *"be able to reorder exercises in a workout"*. No migration: head stays `0061`. The live logger and the logged-session editor are one screen (`app/workout-live.tsx`, editing when opened with `workoutId`); `app/workout-log.tsx` is the free-form logger, and after the review round (§14.8) it follows the same leaving rule.

### 14.1 Every way out of an open session, from the code

| Way out | Before | Now |
| --- | --- | --- |
| Header back / iOS swipe back | `beforeRemove` asked *Discard this workout?* — **Keep logging** (stay) or **Discard** (draft deleted). There was no way to leave and keep the session. The swipe was worse: the listener was added with `addListener`, which native-stack does not honour for the gesture (`NativeStackView` sets `preventNativeDismiss` only from `usePreventRemove`), so the swipe could leave while the alert was still asking. And a session with exercises but nothing typed was never written at all, so leaving it lost it silently, start instant included. | Leaves. Nothing is asked and nothing is cleared — every change is already in the slot, exactly as after an iOS kill, and a session is in the slot from its **first exercise**, typed into or not (§14.8). The one exception: if the last draft write threw, leaving asks *Leave without a saved copy?* **Since 2026-09-25:** a new session still exactly as Start left it, left within ten seconds, is dropped instead (§16.1). |
| Switching tabs | Not reachable: the logger is a root-stack screen that covers the tab bar. | Same. |
| Pushing another screen from the logger (a block's title → exercise detail) | The logger stays mounted underneath with its state; back returns to it. Nothing lost. | Same. |
| A notification tap (reminder, protocol item, check-in) | `router.push('/')` / `('/(tabs)/coach')` dispatches a stack PUSH, so a second `(tabs)` lands on top with the logger still mounted beneath (read from the code; a device should confirm). From there the Train hub can **resume** the same draft into a second logger, **finish** it, **discard** it or **start new** — and the logger underneath, once returned to, still held its session in memory: its next keystroke would overwrite whatever was in the slot, and its Finish would save the workout a second time. | The logger re-reads the slot whenever it regains focus (§14.2). Same session, written by the other copy → it adopts that copy. Slot emptied, or holding another session → it closes to one line and never writes, finishes or clears again. Finish checks the same thing first. |
| App to background | Stays mounted; the draft is already written; both clocks count from instants. | Same. |
| iOS kills the app | The draft survives in `workout_drafts` (0045). The app relaunches on Home, which said nothing; the way back was Train → Session in progress → Resume. | Same survival, plus **one row on Home** that resumes it directly (§14.3). |
| Opening the logger again from another entry point while a draft exists | Every hub door into the live logger goes through `guardedStart` (Resume it / Start new / Cancel). Opening a logged session (`workoutId`) writes no draft, so it cannot clobber one. | Same, plus Home's row (a resume). A logger pushed without a guard over a foreign session goes stale rather than writing over it: a new screen reads the slot on mount, before its first write can land. |
| Finish, when something after the save throws | `touchRoutineStarted`, the watch link and pair-on-save shared the save's `try`: a throw there showed *Save failed — Nothing was changed* about a workout that HAD been saved, and left its draft on screen one tap from saving it twice. | The save has its own `try`; everything after it is bookkeeping in a second one — the split `workout-log.tsx` already made. |

Discarding is now its own control, **Discard workout**, under Finish (the old confirm's words and two taps), beside the hub's trash. A live session left open keeps its OS rest alert queued, as a kill already did; the resumed screen restores the countdown, does not re-arm it, and **adopts** it through the id the draft carries (§14.8), so dismissing, bumping or replacing the rest there — or Finish, or Discard, or the hub's trash — cancels it.

### 14.2 The session id, and why a screen can go stale

The live slot is one row, and a logger can now outlive its claim on it. So `LiveDraft` carries an optional **`sessionId`**, minted when a session starts and carried through every write, resume and start adjustment. It is **not a version bump**: a draft written before it existed is identified by its `startedAt` (`liveDraftSessionId`), which is unique per session in practice, and the next write replaces it with a real id — the reasoning that let `ingestId` land without one.

`liveSlotState(stored, sessionId)` answers `free` / `mine` / `other`; only a missing row or one from another build is `free` — any draft that parses is a session, typed into or not (§14.8). The logger reads it when a new screen mounts, when it regains focus, and before Finish: nothing writes a draft except the focused logger, so those are the only moments another screen can have touched the slot, and the per-keystroke write path is unchanged. `free` means "ended elsewhere" only to a screen that had written (or resumed) the session; a fresh screen that has written nothing is simply fresh. `clearOwnDraft` refuses to delete another session.

Each of those decisions is a pure function in `src/lib/exercise/draft.ts`, pinned branch by branch in `db/exercise.test.mjs` §14: `liveSlotLoss` (ended / other / still mine, and the fresh-screen case that must not read as ended), `mayClearLiveSlot`, `liveFocusDecision` (keep / adopt the other copy's write / stale) and `leaveGuard` (leave / ask about a failed write / ask about an edit's changes — it has no outcome that clears anything).

### 14.3 The way back in: Train hub and Home

The **Train hub's** Session in progress card is unchanged and stays the full surface (both loggers, resume or discard). **Home** gains one row under the status line: `Workout in progress · 3 sets done · started 14:02` with `RESUME ›` — see `docs/home-screen.md`. Home, because it is where the app lands after a kill, and the question it answers ("what should I do right now") sometimes has the plain answer *finish what you started*; one mono row and no device, because an open session is a fact about now and CLAUDE.md §5 allows Home one hero. It states a clock time, not an elapsed count, because Home does not tick; a session with nothing stamped yet reads `Workout in progress · started 14:02`, with no count. The free-form logger's draft is not on Home.

### 14.4 Duration

`workouts` stores `duration_min` (a figure) and, for a timed session, `started_at` (an instant); there is no end column. So nothing new is stored:

- **A logged session edits the figure.** The editor's clock line is now `Today [ 47 ] MIN` — a number pad in the recessed stock every entry field here uses. Blank stores NULL ("no duration"); a figure the owner types must be whole minutes 1–999 (`parseDurationField`), with Save held and the margin saying why. **An untouched field never holds Save** and writes back the stored figure exactly, whatever it is — the Coach and imports can store 0, 0.3 or 1,200 minutes, and none of those round-trips through a whole-minutes field (`editedDuration`; until the review round a stored 0 held Save over a field nobody had touched). `started_at` is left alone: correcting "60, not 20" moves the end, the fact that was wrong. Every save of a logged session runs a pairing pass afterwards (until round 3 only a changed figure did — `docs/wearables-subapp.md` §25).
- **A live session edits the START**, never the elapsed number: `started 14:02  [−5 min] [+5 min]` under the clock (`shiftSessionStart`) — the smallest honest version of "I forgot to press start", in the step people misremember by. Bounded to `[now − 6 h, now]`, the same six hours Finish's clamp records at all; a stepper that cannot move is drawn off. Finish derives both the duration and `started_at` from the start, so the correction reaches both.

Every reader of a duration reads the column at query time, so the edit reaches each with nothing to invalidate — checked one by one:

| Reader | Sees the edit? |
| --- | --- |
| Hub session line (`listRecentSessions` → `sessionDetail`) | yes — pinned, `db/exercise.test.mjs` §13 |
| The week's cardio minutes (`weekSummary`) | yes — pinned, §13 |
| Coach daily series (`trainingDailyTotals`) | yes — pinned, §13 |
| Coach payload (`get_training_summary`, `get_today_snapshot`) | yes — `get_training_summary` pinned, `db/coach-tools.test.mjs` §46; the snapshot selects the same column |
| Watch pairing — the span rule (`started_at + duration_min`) and the day rule's closest-duration / `DAY_PAIR_MIN_RATIO` test | yes, on the next pass, and the editor runs one on every save — pinned, `db/wearables.test.mjs` §26. An **existing** link is not re-judged: the Unpair line on the same screen is the door out of one. |
| Readiness strain | does not read a duration at all — it grades logged SETS (and active energy); unchanged by design |
| Calories | ARC computes none from a duration; kcal only comes from a paired watch record, joined, never copied |

### 14.5 Reorder

A **Reorder** control (label voice, off the accent budget) sits above the exercise list whenever there are two things to put in order. It folds the set tables into one ruled plate — **Order** — a row per movable unit with an up and a down control; no drag library. The order is the blocks array: the draft serialises it, and Finish / Save writes the sets in block order, so `workout_sets.set_index` 1..n is the persisted order (`replaceWorkout` re-inserts in the order given). No new field.

**A superset moves as one** (`src/lib/exercise/block-order.ts`). A superset is `linkedToNext` on the upper block — "bound to whatever sits below me" — so moving one member past its partner would silently re-bind it to a stranger or split the pair. The unit of movement is the segment (a maximal bound run, or one block); a segment steps past the whole neighbouring segment, never into it. The Order plate says so, and says how to move one exercise alone: split it at the seam first. A bind dangling off the last block is cleared by any move, and **removing** the lower half of a superset no longer leaves the upper half bound to whatever came next (`removeBlockKeepingBinds` — a latent bug the reorder would have exposed).

The **watch pairing (0054)** is a link from the SESSION to a HealthKit record; a reorder rewrites sets under the same workout id, so the link row is untouched — pinned, `db/wearables.test.mjs` §26.

**Reopening a reordered session** (`storedBlockRuns`, the same module). The editor cuts the stored flat set list back into blocks. It used to continue a block on the same movement alone and read every bind from the first group it saw per movement — so a lone Bench moved directly above a Bench + Row superset (stored `bench(–) bench(1) row(1)`) reopened as ONE Bench block with no superset, and the next Save wrote every group back as NULL. Now a run continues only on the same movement **and** the same group, and each block's bind is read from its own group against its neighbour's. Two neighbouring blocks of one movement still reopen as one block only when they share a group (or both have none) — then nothing is lost, because the merged block writes every set back with that same group. A side effect worth having: a free-text block's bind, which Save has always written, is read back too.

### 14.6 Tests

`db/exercise.test.mjs` §13 (segments, moves, dangling binds, removal, persisted order and groups, the start bounds, the minutes field, every reader, slot ownership, the legacy identity, Home's line) and §14 (the review round: a session from its first exercise, `liveSlotLoss` / `mayClearLiveSlot` / `liveFocusDecision` / `leaveGuard` branch by branch, the rest-alert id through the store, `editedDuration` on untouched 0 / 0.3 / 1000 / 1200.5 and on typed figures, `storedBlockRuns` on the reordered-superset probe and its neighbours, and the stored-groups round trip through the repository) · `db/wearables.test.mjs` §26 (both pairing rules read a corrected figure; a reorder keeps the link) · `db/coach-tools.test.mjs` §46 · `db/screens-render.test.mjs` §23 — the live logger is on the render walk for the first time, through a `react-native-reanimated` stub (`db/render-stubs/react-native-reanimated.mjs`; the package cannot load under node); since the review round it also renders an untouched session on Home, the hub and the logger, a stored 0-minute session with Save enabled, the reordered superset reopening with its seam, and the free-form logger's Discard control.

The §13 / §46 / §26 "every reader" rows call `replaceWorkout` directly: they prove the readers read the column, not that the editor writes the right figure. The editor's half is `editedDuration`, pinned in §14.

### 14.7 What only a device can settle

- **Leaving by swipe.** The gesture was never blocked natively; what is new is that nothing is asked. Confirm no alert appears over a screen that has already gone.
- **A notification tap mid-session** — that it pushes the tabs over the logger (as read from `router.push`), and that coming back to the logger after finishing or discarding from the hub shows the one-line notice rather than the old session.
- **The rest alert after leaving mid-rest** — it is now left queued on purpose; whether it fires while elsewhere in the app is the same unconfirmed question §6 already carries. And that the resumed screen's dismiss / next set / Finish really cancels the adopted one.
- ~~**An untouched session kept.** Tapping Start and backing straight out now leaves a Session in progress card and a Home row until it is discarded. Whether that reads as honest or as noise is the owner's call on the device.~~ **Answered 2026-09-25: noise, within a few seconds.** A new session left within ten seconds of Start with nothing changed is now dropped quietly (§16.1).
- **Home's row** — whether one mono line is enough presence after a kill, and whether `RESUME ›` reads as a door.
- **The start steppers** — whether five minutes is the right step, and whether the row crowds the clock line on a 375pt screen.
- **Reorder** — whether folding the set tables away is the right shape for a long session, and whether 44pt arrows in a plate are easy to hit mid-set.
- **The free-form logger's way out** — that backing out of *Log a session* now leaves quietly and the hub's card brings the draft back, and whether *Discard session* under Save is findable.

### 14.8 The review round (2026-09-23)

An independent review of the first cut found five things the code did not do as this section claimed. Each is fixed, and each fix is pinned in `db/exercise.test.mjs` §14 or `db/screens-render.test.mjs` §23.

- **A session is kept from its first exercise, typed into or not** (`liveSessionOpen`). The first cut still wrote a draft only once a value was typed, so a saved workout started, warmed up for and left to check Home came back as nothing: no Home row, no hub card, and starting it again restarted the clock. That was the owner's complaint itself. Now the write-through runs whenever the session has a block — on mount, for a session started from a saved workout — and the hub's card, Home's row, the logger's Resume and the slot protection all accept any draft `parseLiveDraft` accepts. `draftBlocksHaveData` is narrowed to what it always really decided: whether Finish can run, and what Discard says it deletes. The cost is one Discard for a session started by mistake; §14.7 asks the owner whether that is noise. Because a new session's first write now happens on mount, before the focus check runs, a **new screen reads the slot in its initial state**: a session already there (reachable only past the hub's Resume it / Start new question) sends the screen stale instead of being overwritten. After mount only the focus check can find the slot changed, since nothing writes a draft except the focused logger.
- **The rest alert rides the draft** (`LiveDraft.restAlertId`, optional, no version bump). The first cut left the alert queued on leaving but gave the resumed screen no way to reach it, so a dismissed rest, a ±15, the next set's rest, a Finish or a Discard all left the old alert to buzz at its original time. Now the resumed screen adopts the id (and so does a screen adopting another copy's write on focus), and the hub's trash and *Start new* cancel it before clearing the slot. One window stays open: an id that arrives from iOS after the screen has already gone (the schedule is async — milliseconds) never reaches the draft; that alert still fires on time, it just cannot be cancelled early.
- **A reordered superset survives a reopen** (`storedBlockRuns`, §14.5).
- **An untouched duration never holds Save** (`editedDuration`, §14.4).
- **The free-form logger leaves the same way.** `app/workout-log.tsx` asked *Discard this workout?* on back, so the two loggers did opposite things on one gesture. It now goes through the same `leaveGuard`: backing out keeps the draft (the hub's Session in progress card resumes it), a failed draft write is the only question, and *Discard session* (*Discard workout* in its live mode) is a muted control under Save, the old confirm's words and two taps. Its write-through also records a write only once it lands, as the live logger's does. Its draft is still not on Home: a past session being typed up is not a fact about now.

What the review round did not add: the free-form logger has no session id, so the notification-tap double stack §14.1 fixes for the live logger is still possible there. That predates this change — a push over the logger never went through `beforeRemove` — and is left as an open question rather than a second copy of §14.2.

### 14.9 Saved workouts reorder too (2026-09-23)

An independent verifier found the gap the owner was most likely to hit: the saved-workout editor (Train › Saved workouts › Edit, `app/routine-edit.tsx`) could only append and remove lines. Moving an exercise meant removing it and adding it again, which threw away the sets, rep range and rest typed on that line. No migration.

**The same interaction, the same helper.** The editor gets the session's Order mode: a **Reorder** toggle above the list (label voice, off the accent budget, drawn only when there are two lines), and in reorder mode the **Order** plate takes the Exercises plate's place, one row per line with an up and a down control. The plate is `src/components/exercise/exercise-order.tsx`, lifted from the logger's local `ExerciseOrder` so the two screens draw the same component. The move is `moveBlockSegment` from `block-order.ts`, reached through `moveRoutineLine` in `src/lib/exercise/routine-lines.ts`. There is no second ordering algorithm. `app/workout-live.tsx` was left alone for this change (other work was in flight on it); it still has its own copy of the plate and toggle, and switching it to the shared component is a mechanical follow-up.

**A line moves whole.** The helper reorders the array and copies nothing it does not have to, so every field typed on a line goes with it, including an edit made just before the move. Save is unchanged: `routineExerciseInputs` maps the lines in their current order and `updateRoutine` / `createRoutine` number `position` 1..n from that order (`insertLines`). The editor's line model (open, add, move, save mapping) moved out of the screen into `routine-lines.ts` so the tests round-trip the editor's own code, not a copy.

**The list is one reducer; the section is a plain function (review round).** The first cut kept `reordering` and the move in closures inside the screen, and its render check drew the Order plate on its own, so deleting the plate swap from the editor, flipping an arrow's direction or unwiring the toggle all left the suite green. Now the lines, the mode and the next key are one pure `routineListReducer` in `routine-lines.ts` (`add`, `update`, `remove`, `move`, `toggle-order`; `showsOrder` / `canReorderLines` are its selectors), and the editor holds it with `useReducer` and does nothing to it but dispatch. The list section (the Reorder door, the plate swap, the Exercises and Order plates, Add exercise) is `RoutineLinesSection`, a hook-free named export of `app/routine-edit.tsx` that takes the state and `dispatch`. That lets the render suite press the real Reorder button and the real arrow through the element tree, run the actions through the real reducer, and redraw.

**An Order row says its line's targets.** The picker allows one exercise twice (a heavy top set and a back-off line), and reorder mode folds away the fields that tell those lines apart, so the first cut drew two identical `Barbell Bench Press` rows with identical VoiceOver labels. `OrderItem` now takes an optional `detail`: the editor passes `routineLineTargets(line)`, drawn in mono under the name (`1 × 3 · 240 s rest`, `3 × 8–12 · 90 s rest`, `3 sets` for a hold) and spoken in the arrows' labels without the symbols ("Move Barbell Bench Press, 1 set of 3, 240 seconds rest, down"). The figures are the fields as typed; blank sets reads 3, the placeholder and what Save writes. The logger passes no detail, so its rows are unchanged.

**Supersets: a saved workout cannot carry one.** `routine_exercises` (0012) has no group column and `RoutineExerciseInput` has no bind. A session started from a saved workout begins with every block unbound, and a superset made during it lives on that session's sets only. So every editor line is `linkedToNext: false` (typed as the literal) and each is its own segment. If saved workouts ever store a superset, the session's rule, that a superset moves as one, already applies, and the test pins that.

**Should Finish offer to save a session's new order back to its saved workout? No (recommendation, not built).** Three reasons:
1. A session's order is often a fact about that day (the rack was taken, the cable station was busy). A question on every reordered Finish would ask about the one-offs as often as the real changes, and a question the owner learns to dismiss is noise at the moment he is closing a workout.
2. The session is not a copy of the saved workout. It drops the rep range (the logger takes only sets and rest from a line), it may have exercises added or removed mid-session, and it may hold a superset the saved workout cannot store. "Save this order back" would need rules for all three, and each rule is a way to quietly change a plan the owner did not open.
3. The permanent change now takes two taps where it belongs: Train › Saved workouts › Edit › Reorder.

If the owner asks for it, the smallest honest version is a quiet line after Finish, not a question in the Finish path.

**Tests.** `db/routines.test.mjs` §8: a stored routine opens with every line unbound; each press moves one line past one neighbour; the ends return null; a move copies no line; `moveRoutineLine` returns exactly what `moveBlockSegment` returns; an edit rides with its line; the reordered routine saves through `updateRoutine` and reopens in the new order with positions 1..n and every set count, rep range and rest intact, nulls included; a new routine reordered before its first Save is created in that order; the sets clamp; a bound pair moves as one unit whichever member is pressed; Save writes no bind. §9 drives `routineListReducer` as the editor does: open, Reorder, two down presses (the direction is checked), an end press that returns the same state, an add in Order mode with a fresh key that is never reused after a removal, a field edit that reaches its line wherever it now sits, then Save through `updateRoutine` in the new order; one line never shows the Order plate. §10 pins `routineLineTargets`, including that two lines of one movement read differently, drawn and spoken. `db/screens-render.test.mjs` (next to the A9 check): the whole editor draws the Reorder door with two lines and not with one or none; then `RoutineLinesSection` is drawn on the fields, its Reorder button pressed through the element tree, drawn again (the Order plate with the targets under each name, the two end arrows disabled, no target fields, no remove buttons, no superset copy), the plank's up arrow pressed, drawn in the new order, Done pressed, and the fields drawn back in that order with their values. A routine with the bench twice draws two distinct rows. Removing the plate swap, flipping the move direction or unwiring the toggle each fails the suite (checked by mutation).

**What only a device can settle:** that the mono targets line fits under a long exercise name at 375pt without crowding the arrows, that the toggle-then-arrows flow is quick enough for a six-line workout, and that the 40pt jump when the second line appears (the toggle row arriving above the list) reads as the door appearing rather than as the page lurching. The logger has the same jump.

---

## 15. Phase 11 — what a weight counts, and how a lift is trending (2026-09-23, migration 0062)

Two owner notes from the device, 2026-09-23:

1. *"indicate whether weight is per arm, total, etc. for different exercises"*
2. *"trends, prs, etc for exercises (i.e. fitbod)"*

### 15.1 The load basis — six answers to one question

Every movement that records a load says what its figure counts. `src/lib/exercise/load-basis.ts` is the one place that decides it; the logger heading, the detail screen, the Train hub, the self-review and the Coach's payloads all read it from there.

| Basis | Heading | What the figure is | Derived for |
| --- | --- | --- | --- |
| `total` | TOTAL | the whole load; a barbell counts the bar | barbell, EZ bar, trap bar, Smith, plate, medicine ball, band, other; a dumbbell or bell held in both hands (goblet, swing, pullover, French press / overhead triceps extension) |
| `per_hand` | PER HAND | one dumbbell, bell or handle; the other side carries the same | dumbbell and kettlebell by default; any cable movement named single-arm / one-arm / alternating, or unilateral with an upper-body pattern |
| `per_side` | PER SIDE | one side of a two-sided load: the plates on one side, or one of two cable stacks | a cable fly or crossover (two stacks, one handle each); a machine named iso-lateral or plate-loaded |
| `stack` | STACK | the number on a selectorised machine or cable stack | `machine` and `cable` otherwise |
| `bodyweight_plus` | ADDED | load added to bodyweight (belt, vest); blank is bodyweight alone | `weighted_bodyweight`, and any loaded movement on bodyweight / pull-up bar / suspension / bench equipment |
| `assisted` | ASSIST | the help a machine gives; a lower number is harder | `assisted_bodyweight` |

The order of the rules is the argument (`deriveLoadBasis`): the logging type first (weighted and assisted bodyweight say it outright), then equipment, with the name and aliases refining it where one piece of equipment is used two ways. A movement that records no load — a plank, a push-up, a run — has no basis at all (null), because there is no figure to describe. All 69 seeded rows are pinned in `db/exercise-catalog.test.mjs` §10, with fifteen rows the seed does not carry for the name rules.

**Plate-loaded machines: decided as "per side is the owner's correction, never a derivation from `machine`".** The catalog's `machine` covers a selectorised stack and a plate-loaded sled alike, so the seeded Leg Press and Hack Squat read `stack` until the owner says his are plate-loaded. Deriving `per_side` from the name "leg press" would be right in one gym and wrong in the next; the correction is one tap.

### 15.2 Migration 0062 — only the owner's correction is stored

```sql
ALTER TABLE exercises ADD COLUMN load_basis text CHECK (
  load_basis IS NULL
  OR load_basis IN ('total', 'per_hand', 'per_side', 'stack', 'bodyweight_plus', 'assisted')
);
```

- **NULL is ARC's reading; a value is the owner's.** The derivation is never written into the table: a stored copy of a derived value is a second definition that stops improving the day it is written. No backfill.
- **Choosing ARC's own reading writes NULL**, so a non-NULL can only ever mean "the owner disagreed" (`setExerciseLoadBasis`). The detail screen says *Set by you* when it is his — 0034's rule that an asserted value and a derived one must not wear the same face.
- **A correction relabels; it never rescales.** No `workout_sets` row is read or written. The owner typed the number on the dumbbell all along; only what the number is called changes.
- **Vocabulary-only CHECK, closed at six.** `exercises` parents three foreign keys, so widening this CHECK is the twelve-step rebuild; the question "what does this figure count" has no seventh answer (a band's tension is not a weight, a sled is `total`).

### 15.3 Is a per-hand figure doubled? No — and where that was checked

| Computation | Reads weight? | Per-hand figure doubled? | Why |
| --- | --- | --- | --- |
| Records, best at each rep count, live PR stamp, history PR mark | yes, within one movement | **no** | one movement's basis is the same on every set, so doubling changes no comparison and makes every number disagree with the dumbbell in his hand |
| e1RM / top-set / volume trends, direction of travel | yes, within one movement | **no** | same |
| Progression target, stall/deload, prefill | yes, within one movement | **no** | the target is the next dumbbell, and the increment is per dumbbell |
| Freshness, weekly volume, the strain pillar, `weekSummary` | **never** | n/a | 0055's header; a basis correction is pinned to move none of them (`db/training-engine.test.mjs` §12) |
| Coach payloads | as logged | **no** | the figure rides with `loadBasis` beside it; the model does its own arithmetic knowing what the number is |
| Anything summing load ACROSS movements (tonnage) | — | **only through `loadMovedKg`** | nothing does today. `per_hand` / `per_side` ×2, `total` / `stack` / `bodyweight_plus` ×1 (body excluded — ARC does not know what it weighed that day), `assisted` refuses |

**Assisted movements set no load records**, because a higher figure is an easier set: the heaviest, the best e1RM and the best at each rep count would all crown the easiest work. `loadRecordsApply` is the gate, and it is applied at the SOURCE rather than per screen: `personalRecordsOf` returns null load records and `repMaxesFrom` an empty table for an assisted movement, so the detail screen, the Coach's `exercise_stats` (which also leaves out `repMaxes` and `e1rmSeries` for one) and `personalRecords(db, id)` (which reads the basis itself) all agree. The records grid shows only the rep counts, as facts; the PR stamp stays silent (reps at different assistance are not comparable either); the self-review gives an assisted movement no e1RM delta row and no record; and `progressionFor` says *Take assistance off as the reps allow* rather than suggesting more assistance (it used to add the increment to the assistance — a latent bug with no seeded movement to trip it).

**An assisted session's top set is ranked the other way** (`setStrength` in training-stats.ts). The e1RM of the assistance picked the set with the MOST help, so the history and the hub row showed the easiest set of every session. It now ranks by reps, and among equal reps by less help — reps first because the movement's direction of travel reads reps, so the hub row's top set and its arrow describe the same thing. `exerciseSessionTopsFrom` takes the basis; `exerciseSessionTops(db, id)` reads it itself.

### 15.4 Where the basis is shown

- **Live logger and the session editor** (one screen): the load column heading is two lines, unit over basis — `LB` / `PER HAND`. Two lines because the column is about 63 pt at 375 pt and "KG · PER HAND" in tracked 10 pt capitals needs about 90 pt; one line would break wherever the text ran out. Label voice, no accent. The basis is read from the catalog, not the draft, and re-read on focus: the block title opens exercise detail, which is where it is corrected.
- **Exercise detail**: a *Weight* line under the meta (the basis, one sentence of what it means, *Set by you* when it is his, and *Change* opening the six chips), and a `kg · per hand` note on Records, Trend (weight metrics), Best at each rep count and History — once per section, not on every number.
- **Train hub**: each Exercises row's latest set reads "8 × 30 kg per hand", because that line has no heading above it.
- **Self-review report**: a movement is named with its basis — "Dumbbell Bench Press (per hand)" — because a report read months later has no column heading.
- **The Coach's `log_workout` card**: each set line says what the weight counts before he approves it — "Dumbbell Bench Press 8 × 60 lb per hand", "Barbell Bench Press 5 × 225 lb total". This is the write path where a misread basis does lasting harm: 60 lb per hand stored as a total would raise the movement's records for good. The basis is resolved per set from the catalog (`exerciseLoadBases`); a free-text movement states none. Card text, not schema — the §6 ceilings are untouched.
- **Not changed**: the manual logger (`workout-log.tsx`) and the photo-import review still take a bare weight; their inputs belong to the branch rewriting timed-set entry.

### 15.5 Fitbod, audited against ARC

| Fitbod gives, per exercise | ARC before 2026-09-23 | ARC now |
| --- | --- | --- |
| Estimated 1RM over time | a 120 pt sparkline of the last 12 session-dates, no extent, no direction | **Trend** field: one point per session (24), the latest value, the date extent and session count, and the direction against the previous three home sessions ("+4% on the previous 3 sessions"). It opens on the metric the data can draw (§15.7), not always e1RM |
| Max weight history | the single heaviest set | **Top set** trend chip, alongside the record |
| Max volume history | best single-set volume only | **Session volume** record and a **Volume** trend chip (Σ weight × reps per session) |
| Max reps history | nothing — and a push-up's whole records grid was three em-dashes | **Most reps** and **Session reps** records, and a **Most reps** trend chip; a push-up's grid is now its reps, and a pull-up logged at bodyweight gets a reps trend and direction |
| Best weight at each rep count | nothing | **Best at each rep count**: exact counts 1–20, the date each was first reached, home sessions only; when empty it says why ("No sets with added weight yet.") |
| A PR marked the moment you hit it | an e1RM-only "PR" at the block foot | **every record on the Records grid stamps** — best e1RM, heaviest, best at N reps, best set volume, best session volume, most reps, most reps in a session, longest, farthest, fastest pace, as the movement has them — and the foot says which: "Set 3: best e1RM, heaviest · Set 4: best session volume". Assisted movements are the one exception (§15.3) |
| PRs visible in history | nothing | **PR** on each history row whose session set a record at the time — the live stamp's own rule |
| PRs in the self-review | e1RM only, first-ever session counted, away sessions counted | still e1RM only (the report's line is an estimated 1RM), but through the live stamp's rule: home only, and it must beat an earlier best |
| A way into any exercise's history | the picker's records button, or a block title mid-session | **Exercises** on the Train hub: every movement trained, most recent first, latest top set and direction; six rows, then *Show all* |
| Time ranges (1M / 3M / 1Y) on the chart | — | **built 2026-09-25** at the owner's ask: 1M · 3M · 1Y · All, the hub's direction kept as the first line, and the change across the range as a second line that names it (§16.2). (The first cut's reason for waiting was wrong in its arithmetic: 24 sessions of a twice-weekly lift is twelve weeks, not a year.) |

Not on Home (CLAUDE.md §5).

### 15.6 The PR rule — one function, four surfaces

> **Superseded in part, 2026-10-21 (item 87, §20).** The owner chose option C of `docs/spikes/pr-vs-overload.md`: the **live PR stamp** and the **history's PR mark** are gone, replaced by the overload mark and its Advanced line. `stampFor`, `recordSessionIds`, `prSummaryParts` / `prSummary`, `restampMovement` and `DraftSet.pr` / `prKinds` are deleted (an old draft's stamp fields are dropped on resume). The rule below still stands where it is still read: the **Records grid** (`recordKindsFor` → `recordCellsFor`), the **self-review's record line** (`e1rmRecordOf` → `kindsBeating`) and `recordsBeaten`, its public form. The bullets about the stamp are history.

The live stamp (`stampFor` → `recordsBeaten`), the history's mark (`recordSessionIds`) and the self-review's record line (`e1rmRecordOf`) all ask `kindsBeating` in `src/lib/exercise/records.ts`. The Records grid is drawn from the same list (`recordKindsFor` → `recordCellsFor` / `recordCellsOf`), so **every record on the grid is one a set can stamp, by construction** — a test walks every measure/basis pair and fails on a grid cell with no kind or a kind with no cell. (Until the review the screen chose its own cells: Set volume, Session volume, Session reps and a loaded lift's Most reps sat on the grid and never stamped, and a plank's grid carried a Top set and a Set volume it could never fill.)

- **Kinds by what the movement measures and counts** (`recordKindsFor`):

  | Movement | Kinds (each is a grid cell, except `rep_max`, which is the table) |
  | --- | --- |
  | reps + load | `e1rm`, `weight`, `rep_max`, `set_volume`, `session_volume`, `reps` |
  | reps + load, `bodyweight_plus` | `reps`, `session_reps`, `weight`, `e1rm`, `rep_max` — no volume: added-load volume leaves the body out and is not a figure anyone reads |
  | reps + load, `assisted` | none (§15.3); the grid shows Most reps · Session reps · Sessions as facts |
  | reps only | `reps`, `session_reps` |
  | load only | `weight` |
  | time / distance | `duration` / `distance`, and `pace` (over at least `PACE_PR_MIN_M`) with both |

- **Most reps on a loaded lift needs the load typed.** A blank weight on a bench set is a typo, not a record; where the load is optional (a push-up, an unweighted pull-up) a blank weight is the movement.
- **A session total stamps the set that carries it over.** Best session volume and most reps in a session belong to the session, so the one set that takes the running total past the old best is stamped — once per session, however many sets follow.
- **An away session stamps nothing** (0055). The rule lives in `recordsBeaten`, so no caller can award an away PR by forgetting to ask; turning Away on still clears the stamps already earned.
- **A record needs a previous best.** The first session of a movement sets its bars silently, and a first-ever set of three is not a "best at 3 reps". This changes one old behaviour: the e1RM-only stamp used to tag the first set of a never-done movement as a PR. The self-review follows the same rule — a movement's first-ever session is no longer listed as a personal record there.
- **Within a session a set must clear the sets already done — in every block of the movement.** bench → row → bench is one session of bench, so the second bench block is measured against the first (`stampFor` gathers done sets from every block with the same `exerciseId`; it used to read only the set's own block, and a repeated movement stamped the same record twice). The bar is read from the logged history (the live session is a draft until Finish, 0045) plus those sets; nothing is cached, and `DraftBlock.bestE1rm` is no longer read.
- **A done set whose numbers change is asked again.** `patchSet` in the logger re-runs `stampFor` when a done set's weight, reps, RPE, time, distance or set type changes, so a corrected typo (1100 back to 110), a changed rep count ("best at 5 reps" becoming 6) or a set cycled to warmup does not keep a claim about figures it no longer holds.
- **`stampFor` is the whole of the live question, as a function.** It takes the logger's own state (typed strings, blocks, the away flag, the editing flag) and is tested with block-shaped input in `db/training-engine.test.mjs` §13 — the screen only reads the history and passes it through.
- **The stamp names its kinds** on the draft (`DraftSet.prKinds`, optional and parsed leniently — no `DRAFT_VERSION` bump, the `ingestId` precedent). A set stamped by an older build resumes with the bare "PR".
- **`rep_max` is dropped from the line when the set is also the heaviest**: the heaviest set on record is necessarily the best at its own rep count.
- **The line is prose with its figures in mono.** `prSummaryParts` marks the set number and rep counts as measured; the screen sets the words in the serif and only those runs in mono ("Serif speaks, mono measures"). The same for the Trend's direction line (`trendPhraseParts`: "+4%" and "3 sessions" in mono).

### 15.7 Trends and the direction of travel

> **Since 2026-10-21 (item 87, §20)** the Train hub row no longer draws the `+4%` / `−3%` / `level` token: the overload mark stands there instead. The direction below is unchanged; VoiceOver still hears it after the mark, and it stays under exercise detail's chart.

`sessionSeriesFrom` gives one value per session for `e1rm · top_weight · volume · reps · session_reps · duration · distance`; `trendMetricsFor` chooses which a movement offers from what it measures. `trendOf` compares the latest **home** session with the mean of up to three home sessions before it and reads *level* within ±2%. A mean of three, because one bad Tuesday is not a direction; home only, because a stiffer machine is not a regression. Away sessions stay on the chart, hollow.

**The direction and the chart it opens are one function** (`directionOf`). A lift reads its e1RM; when fewer than two home sessions carry one (sets past the e1RM rep cap, or logged below RPE 6) its top weight; and when its sets carry no weight at all — a pull-up or dip at bodyweight, the commonest way to do either — its most reps. Plank-type movements read their longest hold. **Anything that covers distance gets no arrow** — whether a run is "better" longer or faster depends on what it was for.

Exercise detail opens its Trend on `defaultTrendMetric`: the direction's own metric when there is one, so the hub's "+10%" on a leg extension opens on the Top set chart it came from rather than an empty e1RM one; otherwise the first metric with two sessions to draw; otherwise the first the movement offers. When a chosen chip has nothing to draw, `trendEmptyNote` says what is missing ("An estimated 1RM needs a set of 12 reps or fewer that is not logged below RPE 6. Fewer than two sessions have one.") rather than claiming two weighted sessions are needed when five are on record.

**The large figure is the session the direction line describes** (`trendHeadline`). When the last point on the chart is an away session, the figure shows the home value the "+4%" was read from, labelled *Latest at home*; with no direction to explain, the away value, labelled *Latest · away gym*.

*Since 2026-09-25 the Trend has range chips. Detail's first direction line is still this one, the hub row's figure, on every chip. Under it, when it is a different figure, a second line gives the change across the chosen range and names it. §16.2 has the rule.*

**`exerciseSessionTopsFrom` compares a tier, then a value.** A set with no load, time or distance used to score a flat zero, so a push-up session's "top set" was whichever set came first; it now compares reps, in a tier below every loaded set so reps and kilograms never mix (a weighted dip of 10 kg × 8 outranks a bodyweight 15).

### 15.8 The Coach

Payload, never schema — coach-eval §6's ceilings are untouched:

- `query_records { domain: "exercise_stats" }` returns `loadBasis`, the extended `records`, and `repMaxes`, from one scan; the history's workout ids are stripped (a UUID per row answers nothing for the model). For an assisted movement the load records are null, `repMaxes` and `e1rmSeries` are left out, and the top sets are ranked by reps then less help (§15.3).
- `log_workout`'s confirmation card states the basis on each set line (§15.4).
- `query_records { domain: "exercise_catalog" }` rows carry `loadBasis` on loaded movements; the vocabulary sentence is on the domain's discovery call, where field notes live instead of the prompt.
- `get_training_recommendation` exercises carry `loadBasis`, so a 22.5 kg dumbbell-press target is read as one dumbbell.

The Coach cannot yet **correct** a basis; that would be an editable field on `exercise_catalog`, the parity rule's next step.

> **Built 2026-09-25** — the owner's *"Yes, let the Coach correct it too."* `loadBasis` is an editable field on the Coach's `exercise_catalog` domain, through `setExerciseLoadBasis`, the chooser's own function (so picking ARC's reading stores NULL, as a tap does). Its card says old → new in the chooser's words and closes on the chooser's consequence line, one constant now (`LOAD_BASIS_CONSEQUENCE`): *Change what the weight on "Leg Press" counts: on the stack → per side. Changing it relabels every set already logged. No number changes.* A movement that records no load, a no-op and a retire-and-relabel in one call are refused at card time. `docs/coach-domains.md` §10b; `db/coach-domains.test.mjs` §7d.

### 15.9 Tests

`db/exercise-catalog.test.mjs` §10–11 (every seeded row's basis, the name rules, correction storage and reset, relabel-not-rescale, the CHECK, the heading, the doubling table) · `db/training-engine.test.mjs` §10–12 (the three new records, rep maxes, every PR kind and its refusals, session totals stamping the set that carries them over, the grid and the stamp reading one list, the history mark, trends and direction, the hub list, the per-hand decision, a correction moving no freshness or volume) and §13 (the review fixes: the hub's metric and detail's default agreeing, a bodyweight pull-up's reps direction, the empty notes, assisted ranking and records, `stampFor` over block-shaped input — two blocks of one movement, away, editing, a corrected set — `e1rmRecordOf`, the Trend headline, the phrase parts) · `db/coach-domains.test.mjs` §4b (the payloads, an assisted movement's included) and `db/coach-tools.test.mjs` §11 and §26 (the basis on the `log_workout` card; the recommendation payload) · `db/reports.test.mjs` §2d (the named basis, an away session setting no record, a first-ever movement listed as no record, an assisted movement getting neither row) · `db/screens-render.test.mjs` §9 (the detail screen, a corrected basis, a push-up's records, a bodyweight pull-up's reps trend and rep-max note, an away last session's headline, a high-rep lift opening on Top set, the hub list, and — through a Reanimated stub — the live logger's headings, the session editor and a resumed PR line drawn as prose with a nested figure).

### 15.10 What only a device can settle

- **The two-line heading** at 375 pt, and whether "STACK" reads as a machine's number or needs to be "MACHINE".
- **Whether the derivation is right for his gym** — the seeded Leg Press, Hack Squat and calf raises read `stack`, and in many gyms they are plate-loaded.
- **The six-cell records grid**: "Session volume" wraps to two lines in a third of 311 pt.
- **Whether "a record needs a previous best" feels right** on the first session of a new movement, where nothing stamps.
- **Whether the fuller stamp is signal or noise.** Every grid record now stamps, so a strong set can read "Set 3: best e1RM, heaviest, best set volume, best session volume" in the block foot at 375 pt. If the volume stamps prove to be noise, the fix is to drop them from `recordKindsFor` — which takes their cells off the grid too, by construction.
- **The Exercises plate's length and place** on an already long hub, and whether six rows before *Show all* is the right number.

---

## 16. Phase 12 — a Start taken straight back, and range chips on the Trend (2026-09-25)

Two answers from the decisions page, 2026-09-25, each overriding what was built on 2026-09-23: *"Quietly drop a session with nothing typed if you leave within a few seconds of starting"* and *"Add range chips"*. No migration: head stays `0063`, and `DRAFT_VERSION` stays 3.

### 16.1 The quiet drop

**The rule** (`liveSessionQuiet`, `src/lib/exercise/draft.ts`). A **new** session that is still exactly what Start put there, left within **10 seconds** of Start, is thrown away on the way out: its draft slot is cleared, its rest alert cancelled, and neither Home nor the Train hub offers it back. Nothing is asked. Everything else is kept exactly as §14 built it: a session with anything changed, one left after ten seconds, a resumed session, an edit of a stored one.

**Why ten seconds** (`QUIET_LEAVE_MS`). "A few" read literally, with room for the case the rule exists for: a Start tapped by mistake, or tapped to see what a saved workout holds, then the back gesture. That takes two to six seconds, and a slow read of a six-exercise list fits inside ten. Past it the owner has had time to begin (walk to the rack, load the bar), and §14's rule takes over.

**What a wrong drop costs is not bounded by the window** (corrected in review, 2026-09-25; the first cut said it "rounds away"). An untouched session holds nothing Start cannot rebuild except its start instant. But the drop is silent, so he finds out only when he next looks for the session, which can be many minutes later, and a Start pressed then dates the session from then. That is §14.8's loss come back on one narrow path: Start Push Day, swipe back at six seconds to check today's mission, warm up for twelve minutes, open Train, and there is no card. He presses Start again and the session is dated twelve minutes late. The only repair is the start stepper on the new session, five minutes a step, and only if he notices. What keeps the path narrow is the window: the glance has to come inside ten seconds with nothing touched first. This trade is put to him in §16.4, not assumed.

**"Nothing typed" is measured, not tracked** (`liveStartOf` / `liveSessionUntouched`). The screen takes one snapshot when Start builds the session: its blocks, its start, Away, the rest timer. Leaving compares the session with it, serialised whole. So every change the owner can make counts: a value typed into any field, a set ticked, added, removed or made a warmup, an exercise added, removed or reordered, a superset bound, the start moved, Away turned on, a rest running. Comparing the whole serialised state, rather than a list of fields, means a field added to the draft later is covered without anyone remembering it, and the only error the comparison can make is keeping too much (a different key order reads as a change). Something typed and deleted again reads as untouched: the screen is back to what Start put there, so the drop loses nothing he can see. A blank sheet stays quiet until an exercise is added, and with no exercise there is no draft to clear anyway.

**Where it runs.** The logger's `beforeRemove` handler now calls one exported function, `leaveLiveLogger` (`app/workout-live.tsx`), and nothing else. In order: a settled screen (finished, discarded, stale) leaves; a quiet session is dropped, with `stop` first (the write-through is switched off and the rest alert cancelled, so nothing can put the session back) and then the slot cleared through `clearOwnLiveDraft` (`workout-drafts.ts`, the same guard Finish and Discard use: never another session's); otherwise `leaveGuard` decides as before. The window is measured with the clock at the moment of leaving, not the one-second tick. A failed draft write no longer asks when the session is quiet: there is nothing typed to lose.

**What the screen feeds it.** A server render runs no effects, so the suite cannot fire `beforeRemove`. So the screen's inputs go through two things the suite can reach. The Start snapshot is `liveStartFor({ draft, workoutId }, liveState)` (`draft.ts`): a baseline for a new session, none for a resumed draft or a workout id. And `liveState` is one memoised object built from the four session states (blocks, start, Away, rest). The snapshot is taken from it and the way out compares against it, so the two sides cannot be fed different fields. `liveStartFor` is pinned for each way the logger opens. The render suite pins from the source that the initializer is that call and that the leave gets `start` and `liveState` and reads the clock when it runs. Each of the three regressions the review named (a snapshot of `null`, a leave fed an emptied session, a stale rest timer) fails that pin.

**A resumed or edited session is never dropped.** Neither has a Start baseline. Resuming a session is choosing to come back to it, and an edit has a stored copy.

**The free-form logger** (`app/workout-log.tsx`) already behaves this way: it writes a draft only once something is typed, so a session with nothing typed was never kept there. Unchanged.

**A force-quit inside the window keeps the session. Decided, and tested.** A kill runs no code, so the way out is never asked, and the draft Start wrote on mount is what the next launch finds: Home's row, the hub's card and Resume all offer it, start instant intact. Two reasons this is the right answer and not a gap:

1. **Force-quitting is how the owner recovers from a misbehaving screen.** His note of 2026-09-14, the one that built the draft store: *"losing workout information when closing app mid workout, necessary for fixing when app bugs."* A session he force-quit to get out of a stuck screen should be waiting when he comes back.
2. **The slot cannot tell a kill at five seconds from one at five minutes.** An untouched session is written once, at Start, and never again, so there is no later write to date the kill by. The five-minute one must come back (a session started from a saved workout and left while warming up is the case §14.8 fixed), so both do. Making a kill drop it would need a heartbeat write or a deferred first write, and either one reopens §14.8's loss for a session killed in the background while he warms up.

The cost is the one §14 already had: a Start killed within seconds leaves a card and a row until he discards them.

### 16.2 Range chips on the Trend

**The chips.** **1M · 3M · 1Y · All**, a row under the metric chips on exercise detail's Trend, in the same chip vocabulary (label voice, no accent). 1M, 3M and 1Y start on the same calendar date one, three and twelve months back, clamped to the month (a month before 31 March is 28 or 29 February) and including that day (`trendRangeStart`). All has no start, and is cheap: the screen already reads every working set of the movement in one scan. The chips are drawn only when the movement has two sessions of the chosen metric to plot at all; a range holding fewer says so and names the way out ("Nothing to plot in the last month. Choose a longer range.").

**The default: the shortest range that still shows every session the Trend showed before it had ranges** (`defaultTrendRange`). Until today the Trend drew the latest 24 sessions. The default is the first chip, shortest first, holding at least that many (or all of them when there are fewer). So it never hides a session the owner could see yesterday, and never draws more history than it has to: twice a week → 3M, weekly for a year → 1Y, a movement started this month or a daily plank → 1M. With his history as it stands (logging since August) almost every movement opens on 1M or 3M. A fixed chip could not promise both halves: 3M would hide half of a weekly lift's last 24 sessions, and All would draw years of a daily one. A picked range holds when he changes metric; the metric's own default (`defaultTrendMetric`) is unchanged.

**Two direction lines: the hub row's figure first, then the range's** (`trendView`; revised in review the same day). The first cut replaced detail's direction line with the change across the range. The review showed that could point the opposite way to the hub row the owner had just tapped, on the default view with no chip pressed: home sessions 100, 100, 100, 130, 130, 130, 120 read **−8%** on the row and **+20%** on the screen it opened. With his history (8–16 sessions a lift since August) the default range usually holds more than four home sessions, so this would have been the common case. Now:

1. **The first line is the row's own figure**, "−8% on the previous 3 sessions": `trendOf` over `sessionSeriesFrom(rows, metric)`, exactly what `directionOf` computes, in the same words VoiceOver reads on the row. It is the same on every chip. It is drawn when the session it is read from (the latest home session on record) is on the chart; a range holding only away sessions draws no direction line, and its large figure is the away value, marked.
2. **The second line is the change across the range, naming it** (`rangeTrendOf`, `rangeTrendPhraseParts`): the latest home session in the range against the mean of the first up-to-three home sessions in it, level within ±2%. Examples: "+20% on the first 3 sessions of the last month", "+4% on the first session of the last month", "+19% on the first 3 sessions on record". It is left out when its baseline is the first line's own sessions, which is when the range holds exactly the latest home session and the ones the first line compared it with (four home sessions, or all of them when there are fewer). Then it would only repeat the figure. So a new movement with three sessions shows one line, and on a lift with seven sessions 3M can show one line while 1M and 1Y show two.

The two answer different questions (the latest against the last three, the latest against where the range began), and they can point opposite ways. That is why neither replaces the other, and why each says what it compared. Away sessions are neither baseline nor latest in either line, as before. The large figure stays `trendHeadline`'s: the session both lines are read from. The extent line under them (`trendExtent`) adds the year to a date from another year, since a 1Y or All chart reaches back past January.

**The Train hub's arrow is unchanged**: momentum, read for every movement at once from its latest eight sessions in one statement (`trainedExercises`). One edge stays outside the agreement. When five or more of a movement's last eight sessions were away sessions, the hub's baseline holds fewer home sessions than detail's first line, and the two figures can differ. That was already true before ranges.

**Every figure is computed in `records.ts`.** `trendView` returns everything the Trend draws: the metric and range (picked or default), the chips, the points, both direction lines with their phrases and spoken forms, the extent line, the empty note and the away key. The screen's Trend is `TrendField`, a hook-free named export of `app/exercise-detail.tsx` that only draws the view (the `RoutineLinesSection` precedent), so the render suite draws it on every range and presses each chip through the element tree. The extent line was the one figure the screen used to compute itself; it moved too.

### 16.3 Tests

- `db/exercise.test.mjs` §15: the window's edges (0 s, 4 s, 9.999 s dropped; 10 s and later kept; a clock set back kept); no baseline never drops; `liveStartFor` giving a new session the baseline and a resumed draft or a workout id none; sixteen kinds of change each keep a session left at 3 s; typed-and-cleared, ticked-and-unticked and moved-and-moved-back read as untouched; a blank sheet; `clearOwnLiveDraft` on its own session, another's and an empty slot; a kill inside the window survives a close-and-reopen of the database file with its start instant, and the logger that reopens it takes no baseline.
- `db/training-engine.test.mjs` §14: range starts and their clamps; a range includes its first day; the default for five training patterns, and in each that it shows every session the old view showed and no shorter chip would; `rangeTrendOf` (the first three, one figure with `trendOf` over the same four sessions or fewer, away sessions, too few); the phrases, spoken and marked; `trendView` over logged sets for each chip (the hub's +6% first on every chip, the second line +4% · none · +14% · +19%); the first line equal to `directionOf` on every chip; the review's case (−8% first, then +20% on the month); a range of only away sessions (no line, the away figure marked) and one home session bringing the first line back; a picked range across a metric change; the empty notes; no chips under two sessions; the extent line.
- `db/screens-render.test.mjs` §28: `leaveLiveLogger` over the real slot with baselines taken through `liveStartFor`: dropped at 4 s (nothing asked, `stop` before the clear, no Home row, no hub card), kept when typed, kept at 12 s, kept after a kill (Home's row, the hub's card and the resumed logger all offer it, and leaving the resumed screen at once keeps it), and the other outcomes unchanged. Also the source pin on what the logger feeds all of that. Exercise detail with the four chips, opening on All, the hub's line above the range's. `TrendField` drawn on each range (both lines or, on 3M, one; its session count; only its own chip selected), and each chip pressed. A range with nothing in it. The review's case drawn through the hub row ("down 8 percent on the previous 3 sessions.") and the detail screen it opens (the same words first, then "up 20 percent on the first 3 sessions of the last month"). §9's three direction assertions read the hub's words again and refute the repeated range line.

### 16.4 What only a device can settle

- **Whether ten seconds is right, knowing what a wrong drop costs.** A mistaken Start should never leave a card. But a real start can now be lost on one path: Start a saved workout, swipe back inside ten seconds to glance at Home, warm up, then open Train to no card. The session is dated from the second Start unless he moves it back with the stepper (§16.1). Is that acceptable, or should the window be shorter, or should a Start from a saved workout never drop? A session left at eleven seconds with nothing typed is kept, and still costs one Discard.
- **The swipe back inside the window**: the screen should go with no alert, and the hub should show no card when it comes into view.
- **Two chip rows** on the Trend at 375 pt: whether the range row reads as a different control from the metric row above it, or needs to move under the chart.
- **Two direction lines under the chart.** Whether "−8% on the previous 3 sessions" over "+20% on the first 3 sessions of the last month" reads as two answers or as a contradiction. Whether the second line appearing on some chips and not others (it is left out when it would repeat the first) reads as deliberate. The second line wraps to two lines at 375 pt in 12 pt serif.
- **A 1Y or All chart of a frequent movement** draws its sessions averaged into about 35 bars (the Sparkline's legibility floor), so the latest bar is an average of the last few sessions; the figure above it is the latest session exactly.

### 16.5 The review round (2026-09-25)

An independent review of the first cut raised three findings. All three were real, and all three are fixed:

- **Major: detail's direction could contradict the row that opened it.** Detail's only line had become the change across the range, and on the default view it could point the opposite way to the hub row (−8% on the row, +20% on the screen). Fixed as §16.2 describes: the row's figure is detail's first line on every chip, and the range's change is a second line naming its range. The `directionOf` docblock had kept its old "can never disagree" claim over the changed behaviour. It now says why they agree and names the one edge (away-heavy last eight sessions) where they can still differ.
- **Minor: the cost of a wrong drop was understated.** The rationale said a wrong drop "rounds away". It does not: the drop is silent, and a Start pressed minutes later dates the session from then. Corrected in `QUIET_LEAVE_MS` and §16.1, and put to the owner in §16.4.
- **Minor: nothing tested what the screen feeds the drop.** Every test built its own baseline. Fixed with `liveStartFor`, the one `liveState` object, and the source pin (§16.1, *What the screen feeds it*). Each of the review's three example regressions now fails a test.

## 17. Phase 13 — the logger round (round 3, 2026-10-21)

Five owner notes from round 3 of device feedback (items 65, 67, 68, 69, 93) and one study (87). No migration: head stays `0065`, and `DRAFT_VERSION` stays 3, because both new draft fields are optional and parsed leniently (the `prKinds` precedent).

### 17.1 Per-set targets (65)

*"real intelligent autofilled weight and rep recommendations for each set."* Each set row's grey placeholders are now a **hint** (`setHint`, `src/lib/exercise/set-hints.ts`) from one of two places, and nothing in it is a new training rule:

- **The target**: `suggestProgression` (§4.3), the Train-today card's own engine, read through `progressionFor` (now exported from `training-recommend.ts`) when the block is built and carried on the draft as `DraftBlock.target`. Last session, the rep range, RPE as reps in reserve, and the exclusion of away sessions all reach it through the engine.
- **Last time**: the row's own numbers from the most recent home session (`lastSessionSets`), exactly what the placeholder showed before.

The target applies (`targetApplies`) only to a working row of a movement that measures load and reps, whose figure is load and not assistance (0062), with Away off and outside the editor. Everything else (warm-up rows, planks, runs, assisted pull-ups, a lift with no home history, every row while Away is on, every row of a stored session) shows last time or nothing.

Two translations from the session's target to a row:

- **Hold** ("add a rep toward the top") applies per row: a row done at the held load last time is offered one rep more than it did, capped at the top of the range. So 8 · 8 · 7 reads 9 · 9 · 8, not 9 · 9 · 9. A row with no comparable history takes the engine's rep target.
- **Progress and deload** are new loads, put on real plates (`snapLoadDirected`, the `snapLoadKg` steps of 2.5 kg or a 5 lb pair): progress rounds **up**, deload rounds **down**. Rounding to nearest could turn "+1.1 kg" into the same weight at fewer reps. A held load is never rounded.
- **The step is in the figure's basis** (0062; fix3, 2026-10-21). 2.5 kg or 5 lb is the smallest *pair* of plates, the smallest jump of a total load. A **per-side** figure is one side of that pair, so it steps one plate: 1.25 kg or 2.5 lb (45 → 47.5 lb a side, not 50, which was +10 lb on the sled). **Per hand** keeps the full step on purpose: a dumbbell rack goes up 2.5 kg or 5 lb per bell, and a half step would offer a bell that does not exist. Stack and added load keep it too.

The engine's one-line why ("Hold the load — add a rep toward the top of the range.") sits under the block title while any row shows a target.

**Warm-ups first.** Rows line up with last time's by position, so a new block now marks last time's leading warm-ups as warm-up rows (`PrevSet.setType`, read by `lastSessionSets`), and the count asked for is **working** sets. A working target on a warm-up row would be logged by a tick as a working set at the wrong load. The row's own type decides the hint: a pre-marked warm-up the owner turns into a working set takes the target.

### 17.2 What a tick logs (the found bug)

A ✓ on an empty row used to mark it done with nothing in it, and Finish saved a set of nulls while the grey numbers beside it looked logged. Now (`tickPatch`):

- every **empty** field takes the row's grey figure; a typed field is kept;
- a load taken from a hint records the exact kilograms behind it (`storedWeightKg`, the editor's own mechanism), so a held 61.235 kg is logged as 61.235, not as the rounded 61.2;
- a row with nothing typed and nothing to offer is **refused**: it is not ticked, a line under it says why, and VoiceOver hears it.

Finish also drops a live set with no figure in it, and says "Nothing to save yet" rather than writing an empty workout. The editor keeps its done rows as stored.

**A ✓ with no figure behind it is settled, not dropped silently** (fix3, 2026-10-21, `settleDoneRows`). Two ways to get one: a draft written by the phone's 0061 build, which ticked an empty row as it stood with last time's numbers grey beside it, or a row emptied after its tick. Either used to show ✓, count as done, and then vanish at Finish, so a fully ticked old session read "Nothing to save yet". Now the tick's own rule is applied late: on **resume**, and again at **Finish**, such a row takes the figure it shows (`tickPatch` with its hint; for an old draft that is last time, exactly what the old build drew), and a row with nothing to show is **un-ticked** on resume rather than left reading as logged. The Train hub's Resume card counts the same way (`liveDraftSetsDone`), so the card, the rows and what Finish saves agree.

### 17.3 Tap Prev (67)

The Prev cell is a 44pt button when there is a last time for the row. A tap copies last time's numbers in whole (`prevPatch`), overwriting what was typed. A load last time left empty (a bodyweight dip) is emptied too. RPE and the set type are left alone. *(Until 2026-10-21 a done set re-asked its PR stamp here; the stamp is retired, §20.)*

### 17.4 Delete a set, with Undo (69)

The owner chose **swipe left to delete**. Each row sits in `react-native-gesture-handler`'s `ReanimatedSwipeable` (a dependency since the app shell, so in the binary; no new build). The swipe reveals a Delete; a tap on it removes the set. The logger draws its own `GestureHandlerRootView`, rather than changing the root layout every screen shares. **Long-press on the stamp** stays as the shortcut, and VoiceOver, which cannot swipe a row, gets Delete as an action on the stamp. A tap on the set number still cycles the set type. The edit-mode delete drafted first was dropped when the owner chose the swipe: three doors to one act was one too many.

The Undo follows the estimate review's rule (`review-undo.ts`): screen state, never the draft; one offer at a time; gone after eight seconds (round 4 U1); drawn as `UndoRow` under the block's table ("Removed set 3 of Bench Press · 8 × 135 lb"). It stands while putting the set back is exact: the block still holds exactly the sets the removal left. Editing another row's figures does not close it; adding or deleting a set, or removing the exercise, does.

**Consistency.** A superset bind lives on the block, and deleting a set never removes a block, so binds cannot change. *(A done set leaving or coming back used to re-ask the movement's PR stamps, `restampMovement`; since §20 nothing is stored on a set, and the block's Advanced line is read from the done sets as they stand.)* Watch pairing reads the saved workout, not the draft, so it is untouched. The same screen is the logged-session editor, so all of this works there too, where no stamps are drawn.

### 17.5 Add with AI, always (68)

The picker's **Add with AI** row now stands at the foot of the results plate on every search. C12's gate (`offersAiEntry`) decides what the row says (`aiDoorCopy`, `match.ts`), not whether it is there:

| Search | Row says |
| --- | --- |
| empty | "Not in the catalog? AI can write the catalog entry…" |
| nothing confident (C12's open cases) | "ARC doesn't have this one." / "…a close match." (unchanged) |
| real matches above it | "Not what you're after? AI can write the catalog entry…" |
| no model key | "Adding with AI needs a model key — set one in the Coach settings." The button is drawn, off. |

Catalog first still holds, by order: the matches come before the row. From an empty search the row opens `AiAddDoor`, which asks for the words first (one field, one accent: Write the entry). With words already typed it opens straight into the running review, as before. Nothing is written before Save.

### 17.6 Resume over Start (93)

*"resume in progress workout should be bigger than start a new one when applicable."* On the Train hub, the Session in progress card now takes the screen's single accent: the stamp, its hatched cap and a full-width **Resume workout**. Train today steps down to a plate with outlined starts ("Start recommended instead"), and the budget stays one. With both slots open, the set grid's session leads and the free-form one is a row beneath. The "A workout is already in progress" alert marks **Resume it** as iOS's preferred (bold) answer. Home shows only a Resume row, with no start beside it, so it is unchanged.

### 17.7 The study (87)

`docs/spikes/progressive-overload.md`: PR stamps against a per-set ahead / on-target / short mark compared with the row's own target. It recommends keeping strength PRs and adding the mark, and asks the owner which he meant. Not built. *(2026-10-21: the owner chose the session mark, `docs/spikes/pr-vs-overload.md` option C, built as §20. The per-set ▲ ● ▽ mark is "not now".)*

### 17.8 Tests

- `db/exercise.test.mjs` §16: `setTargetOf`; hold per row (8 · 8 · 7 · 10 → 9 · 9 · 8 · 10, a new row 9); progress up and deload down in kg and lb, including the on-step epsilon and the zero floor; warm-up, away, assisted, editing, a plank and a never-done movement; the tick's fill, keep, refusal and exact kilograms; Prev's copy, bodyweight and nothing; delete, Undo, what closes it, a superset bind kept, stamps handed on and taken back; the draft round trip with a target and typed prev rows, and junk dropped; `aiDoorCopy`'s five sentences.
- fix3 (2026-10-21): `db/exercise.test.mjs` §16 adds the per-side half step (45 → 47.5 lb, 20 → 21.25 kg, a half-step deload) against per hand and total keeping the full step, and `settleDoneRows` (fill, keep, untick, identity, the Resume count). `db/screens-render.test.mjs` §34 adds an 0061-era ticked-empty draft resumed (two rows take last time's 95 × 8 · 7 and stay ticked, the third is un-ticked, the hub says "2 sets logged") and Add set carrying the exact kg behind an untouched weight (`blankSet`).
- `db/screens-render.test.mjs` §34: a new logger over a real history (warm-up row, 45 then 95 × 9 · 9 · 8, the why-line, Prev's label, a Delete per row); Away resumed (last time, no why-line); the editor (no targets); `ExerciseBlock` pressed through its element tree (Prev, the swipe's Delete, long-press, the VoiceOver action, the tick, the Undo row and its Undo, the refused-tick line); the hub with and without a session (order in the markup, the accent pinned from source, the alert's preferred answer); the picker's row on an empty search, under real matches and with no key, pressed; `AiAddDoor` with nothing typed. The gesture handler is stubbed (`db/render-stubs/gesture-handler.mjs`) to draw the open frame, so the swipe's action can be found and pressed. The swipe gesture itself is a device fact.

### 17.9 What only a phone can settle

- **The swipe**: that a horizontal drag on a row reveals Delete without fighting the ScrollView's vertical scroll or the row's text fields, at what distance it opens, and that the paper-dim action reads as a delete with no red (the signal firewall).
- **Grey numbers that log on a tick**: whether a target (9 reps where he did 8) is clear enough as a target, or whether the why-line under the title is needed to read it. And whether a refused tick's one line is enough feedback without a haptic.
- **Warm-up rows up front**: a saved workout of 3 sets with two warm-ups last time now opens with 5 rows. Is that what he expects, or noise?
- **Plate rounding**: a progress on a machine whose stack moves in 7 kg steps will show a 2.5 kg jump that cannot be loaded.
- **Resume as the stamp**: whether the hub reads right with the accent at the top and Train today in a plain plate below it.

## 18. Phase 14 — the session bar (item 71, 2026-10-21)

Owner: *"should be able to use the rest of the app while in an exercise session."* Leaving the logger has kept the session since §14, and Home and the Train hub offer it back, but nothing was on screen while he was in Eat or Labs, and nothing said how long the rest had left. Now a slim bar carries the open session everywhere except the live logger.

- **Where.** Directly above the tab bar (`app/(tabs)/_layout.tsx` draws `TabSessionBar` above `BottomTabBar` in the tab view's own column), and at the foot of every pushed screen (`Screen`, after its safe-area view). Both are in the layout, never floated, so every screen shortens by the bar's height and its last row still scrolls clear. On a pushed screen the bar owns the bottom safe-area inset, and a screen that asked for the `bottom` edge has it dropped while the bar is up. Never on the live logger (`sessionBarOnScreen`), and never doubled on a tab root. Screens that build their own root instead of using `Screen` (only the Coach tab and the native modals) are covered by the tab bar's copy or are modal.
- **What.** The saved workout's name (or "Workout", the logger's title), the elapsed clock from `startedAt`, and the rest: `REST 1:27` counting down, then **Rest done**. Done stays done: a rest that ran out is over until the logger starts the next one. A watch-session fill shows no elapsed clock, as the logger shows none. One 44pt button. **A tap never stacks a second logger** (review fix, 2026-10-21): it asks `restTapTarget` (src/lib/notifications/taps.ts), the question the "Rest complete" tap asks. A live logger lower in the stack (the bar on `exercise-detail`, which the logger pushes; the tab bar's copy when `(tabs)` was pushed over a logger) is gone back to as it was, by popping exactly the screens above it (`router.dismiss(pops)`; fix4: `dismissTo` by name stopped at the NEAREST `workout-live`, which can be a past session's editor, and handed it the live params; the "Rest complete" tap in `app/_layout.tsx` pops the same way); with none, the tap pushes `/workout-live?resume=1`, the href Home's Resume row pushes. A bare push from those two places used to put a second logger on the stack, and the first then read "session ended".
- **One timer.** The bar keeps no state of its own. It reads the `live` draft (`readOpenLiveSession`, through `parseLiveDraft`, the gate Home and the hub use) and computes both clocks from the draft's instants with the logger's own arithmetic (`restRemainingSec`, pinned against the logger's source). It schedules no alert and writes no draft. Its one-second interval only redraws.
- **Hearing the end.** `workout_drafts` now announces every write and clear (`subscribeWorkoutDrafts`), so a host that is not on screen still learns at once that Finish, Discard, the hub's trash or the quiet drop emptied the slot. Without that, the bar would show a finished session for the length of the pop. The announcement names the slot (2026-10-21): the bar ignores `manual`, and keeps the session object it holds when the re-read would draw the same bar (`sameSessionBar`: session, name, start, rest, watch fill), so a keystroke in the logger no longer re-renders every mounted host.
- **The rest buzz survives the rest of the app** (2026-10-21). The reminder sync used to cancel every pending notification, the "Rest complete" alert included, and with the bar the user routinely goes Home mid-rest and ticks something, which resyncs. It now cancels every pending request except one tagged `kind: 'rest-timer'` (`cancelOwnedRequests`, reminders.ts), falling back to cancel-all only when the schedule cannot be listed or a cancel fails. A cold relaunch keeps the alert the resumed logger adopts for the same reason.
- **Look.** Chrome, like the logger's docked rest line: plate stock under a filled 1px rule, square, no device. Serif names, mono measures, label says REST. No accent and no signal colour.

Tests: db/exercise.test.mjs §17 (reading, both clocks, placement, the announcements and their slot key, `sameSessionBar`) and db/screens-render.test.mjs §37 (drawn on a pushed screen and above the tab bar, absent on the logger and on a tab root, Rest done, the tap's route from four stack shapes, gone after Finish and a hub discard, the source pins); db/notifications.test.mjs §17 (a pending rest alert surviving resyncs against a fake pending schedule, the reminders still an exact mirror, both fallbacks).

**What only a device can settle:** the bar's height and weight above the tab bar; the push and back-swipe with the bar riding the screen; the keyboard covering it on a pushed form; the one-second redraw with no visible jitter; and whether "Rest done" should stay up as long as it does.

## 19. A finished session ticks the day's Training row (item 70, 2026-10-21)

Owner: *"exercise protocol should auto complete when i finish exercising"*. His decision: finishing any session today ticks the **earliest open Training row** of today's mission, with Undo. A row that names a saved workout is ticked only by that saved workout; any other session goes on to the next open Training row that names no different workout, or ticks nothing. No migration.

> **Amended 2026-10-21 (§19.6's question, answered; §20.6):** a row named after the finished workout **wins over the earliest open row**. With *Zone 2 (07:00, unnamed)* and *Push Day (18:00, named)* open, finishing Push Day ticks Push Day. Any other session, and a second Push Day once its row is done, still takes the earliest open row that names no workout.

### 19.1 The rule, as built (`src/lib/db/repositories/training-tick.ts`)

- **Training row**: a row Home labels TRAINING (`toMissionItem(row).category`), which is a `training_block` protocol's items.
- **Open**: `pending`, planned, not removed. Done, skipped and partial rows are never touched. A carried row is open and on today's list, so it takes its turn; ticking it settles the debt as late, as a hand tick does.
- **Earliest**: Home's own order (time, untimed last, then insertion), after the rows named for this session's own workout (the 2026-10-21 amendment: `eligibleTrainingRows` lists those first).
- **Names a saved workout** (amended round 4, `docs/spikes/protocol-workouts-rotations.md`): an item may now LINK a saved workout, or rotate through several, and a linked row names exactly its links. Only a row with no link falls back to the rule that follows. Before round 4 there was no link field between a protocol item and a saved workout, so a row names one when its title **is** that workout's name, trimmed and case-folded, otherwise exact (never a substring: `Push` is not `Push Day`). The session matches through its `routine_id`. Archived workouts still count as names.
- **The tick is the normal tick**: `setMissionStatus(…, 'completed', today)` (so `done_on`, carried-debt settling and everything else behave as on Home), then `rederiveDaysAhead`, and on the app side the reminder re-sync, which clears a delivered nudge for the row.
- **The link**: the ticked row's `value.by_workout` holds the session's id. `setMissionStatus` now removes it on any other status, as it removes `done_on`, so it is only ever on a row that the session's tick still holds.

### 19.2 What never ticks, and why

| Case | Ticks? | Why |
| --- | --- | --- |
| A session dated a past day (backdated free-form, an older photo, the Coach with `date`, a watch blank from yesterday) | No | Ticking a past row is a backfill. That is a deliberate gesture with guards of its own (`backfillPastRow`: the window, carried rows, rows a copy settled) and a re-derive of today. Doing it behind a save would rewrite a day he has already closed. |
| Away session | No | His rule. |
| Health session he has not filled in | No | It is a `wearable_data` row, not a session. Filling it in through the logger is his confirmation, so that save ticks, if it is today's. |
| Pairing a logged session with the watch's copy | No | Pairing adds the watch's numbers to a session that was already saved (and so already ticked, or not). Ticking on pair would tick twice or tick something he never saved. |
| An edit (session screen, Coach `edit_record`) | No | The tick belongs to the save that created the session. An edit leaves the row as it is, even if it moves the date or sets Away. |
| A second call for the same session | No | Refused while any row carries the session's mark. |
| A day status | No effect | Nothing here reads `day_statuses` (the Status rule). |

### 19.3 The finish paths

All four call it **after the commit, in their own guard**, like pair-on-save, so a tick problem can never report the session as unsaved: the live logger (new sessions only, including a filled-in watch blank), the free-form logger, the photo import (all through `tickTrainingAfterSave`, `src/lib/exercise/training-tick-offer.ts`), and the Coach's `log_workout`. The Coach's card names the row before the gate (`Log workout · 40 min · ticks Training: Zone 2`), and its receipt carries `tickedTraining`. The Coach tab's after-turn re-sync covers the reminder.

**The approval covers exactly the tick** (fix3, 2026-10-21). The card now runs `arriveDay` before it reads, as execute's tick always did: the Coach tab can be the first thing to touch today, and a card read over a day not yet arrived named no row while execute, arriving it, ticked one. And execute no longer re-chooses: the card's row rides on the tool context (`CoachToolContext.trainingRow`, the staleness slot's pattern), and `tickTrainingForWorkout(…, only)` ticks that row only, while it is still an open Training row this session may tick. A card that named none ticks nothing. If he ticked, skipped or removed the named row while the card was open, nothing else is ticked in its place (two open rows: it used to tick the second), and the result says so (`trainingNotTicked`), because the receipt is the card's own line.

### 19.4 Undo, and delete

The logger closes as it saves, so the Undo takes the shared slot (`undo-store.ts`, scope `training`) and is drawn as the food Undo's `UndoRow` on whichever screen the logger returns to: **Home** (under the open-session line) or the **Train hub** (under the title). It reads *Ticked Training: Zone 2 · Undo*. It fades after eight seconds (round 4 U1); leaving the screen closes it sooner. Undo re-opens exactly that row, and refuses with *Could not untick Zone 2 — it has changed since.* if he has since changed the row himself.

`deleteWorkout` re-opens the row its session ticked, and only while it still holds the mark: a row he un-ticked and ticked again by hand is his and stays. It runs after the DELETE and its own failure is swallowed (the session is gone; a stale tick is one tap on Home). The session screen re-syncs reminders when a row re-opened; the Coach's `delete_record` goes through the same repository, and since fix3 its card says so (`… · re-opens Training: Zone 2`, read by `workoutTickTitles`), so the approval covers the row as well as the session. Deleting a **past** session re-opens that past day's row too, and that is deliberate: it takes back what the session gave, which is not a backfill (the tick it undoes was the session's own, made on its own day).

### 19.5 Tests

- `db/exercise.test.mjs` §17: the earliest open row and no supplement; the mark and `done_on`; two and three sessions in a day; an edit not re-ticking; skipped and hand-done rows passed over; Away; a named row matching (case-folded), a free session falling through it, a different saved workout ticking nothing, Pull Day skipping an earlier Push Day; the read-only choice agreeing; a session for yesterday; a status changing nothing; delete re-opening only its own tick, not a hand re-tick, and nothing for a session that ticked nothing; the Undo's words, scope, untick, re-sync and refusal; the app helper; each finish path wired (pinned from source), and pairing never ticking.
- `db/coach-tools.test.mjs` §49: the card names the row, a past date names none, execute ticks and reports it, nothing left means nothing said, `delete_record` re-opens it. Since fix3 the card and execute share one context, as the service runs them, and it adds: the delete card naming the row it re-opens (and nothing for a session that ticked nothing); a card on a day not yet arrived naming the row execute ticks; an execute with no card ticking nothing; and a named row ticked by hand while the card was open, after which execute ticks nothing else and says so.
- `db/screens-render.test.mjs` §36: Home and the hub draw the row; its Undo, pressed through the element tree, re-opens the row and both screens stop drawing it.

### 19.6 What only a phone can settle

- **Where he lands.** Finish goes back to whatever pushed the logger. From the Train tab and from Home's Resume line the row is there; from a notification tap that landed elsewhere the offer waits, undrawn, until the next Home or Train visit (it closes on leaving either). Whether that late Undo reads right, or should be dropped, is a device call.
- ~~**The literal earliest rule.** With rows *Zone 2 (07:00, unnamed)* and *Push Day (18:00, named)*, finishing Push Day at 08:00 ticks Zone 2: the earliest eligible row wins over an exact name. That is his rule as written; whether he wants the named row to win when the session matches it is a question for him.~~ **Answered 2026-10-21: the named row wins** (§20.6).
- **Undo placement on Home.** One unruled line between the open-session line and the hero. Whether it reads as the receipt for the session he just finished, or as noise above the hero.

## 20. Phase 15 — the overload mark replaces the PR stamp (item 87, 2026-10-21)

Owner, verbatim: *"idea study: swap prs for progressive overload indication"*. The study is `docs/spikes/pr-vs-overload.md`. His decisions (2026-10-21): **option C**; **Q1 no** (a set that beats the all-time best gets no stamp of its own in the gym; it is one tap away in Records); **Q2 yes** (Stalled and the deload always agree, so a zig-zag now deloads); the per-set ▲ ● ▽ mark against the grey target, **not now**. No migration: everything is computed from `workout_sets`.

### 20.1 The mark, as built

Per movement, from **home sessions only**, each session represented by its best set as the engine ranks it (`exerciseSessionTopsFrom`).

- **`advanceRule(a, b, range)`** (`src/lib/exercise/progression.ts`) says which rule makes `a` beat `b`: **1** more load with the reps still at or above the bottom of the range; **2** more reps at the same load (within 0.01 kg) without a lower effort-adjusted e1RM; **3** e1RM up by at least `ADVANCE_E1RM_PCT` (1%). A missing load is zero, so a movement done for reps alone is judged by rule 2 alone.
- **`sessionAdvanced`**: a session beats **each** of the up-to-`ADVANCE_WINDOW` (3) sessions before it. The first session advances vacuously (it is the first best); the History never marks it.
- **`sinceBestOf`**: sessions since the last advance, 0 when the latest advanced.
- **`isStalled`**, THE stall rule: at least `STALL_SESSIONS` (3) comparable sessions, `sinceBest ≥ 2`, and the last three all below the top of the range.
- **`overloadMarkOf`** (`src/lib/exercise/records.ts`): **Progressing** when `sinceBest = 0`; **Stalled** when `isStalled`; otherwise **Holding** (`sinceBest = 1`, or longer with one of the last three at the top of the range, where the engine's next step is a load jump).
- **No mark**: fewer than three comparable home sessions; the latest more than `CAPABILITY_WINDOW_DAYS` (42) before today; an **assisted** movement; anything covering **distance**; anything that does not count **reps** (a plank, a carry).
- **Which sessions are compared** (`comparableSessions`): a loaded lift is compared over exactly the sessions the engine compares (home, with reps and a load). A movement never logged with a load at home (a push-up, a bodyweight pull-up) is read on reps alone.

### 20.2 One predicate, two readers, and the behaviour that changed

The engine's deload branch (`suggestProgression`) now asks `isStalled` over its own `comparableSessions`, so **Stalled is exactly when the engine deloads**: a test walks every prefix of the spike's three examples and checks mark, engine and predicate agree. The old test was "did any of the last three sessions beat the one before it", which a zig-zag passes forever.

**Behaviour change, as the owner approved:** 50 kg × 7 · 7 · 6 · 7 used to get *hold 50 × 8* and now gets *deload 45 × 6*. A second, smaller change follows from rule 1: the old rule could deload on the very session of a load jump (80 × 9, 80 × 9, then 82.5 × 6: no e1RM gain across the three), and that session is now an advance, so the engine holds. Every existing progression test still passes unchanged (`db/training-engine.test.mjs` §3's flat 100 × 6 · 6 · 6 deload, and the away test's real stall): neither pinned the zig-zag case, so none needed rewriting; §15 adds the cases that do.

Two seams stay deliberately outside the promise. A lift whose last session is more than 42 days old has no mark, while the engine still answers it; and a movement the engine progresses by reps or time ("Progress reps or time") can read Stalled with no deload to offer.

**After a deload, the rebuild is compared with itself (2026-10-21 review).** As first built, 100 × 6 @ 9 three times deloaded to 90, and then 90 × 6, 90 × 7, 90 × 8 each answered *deload 81 × 6* while the mark read Stalled: every rebuild session was compared with the heavier 100s. A load drop of at least `LOAD_DROP_FRACTION` (5%, half the deload; plate rounding and kg/lb drift sit far under it) now starts a **block** (`blockStart`). The drop session is judged against the block it dropped from, so the deload itself is no advance (and a lighter load for clearly more, rule 3, still is); every later session is judged only within its block, and `isStalled` needs `STALL_SESSIONS` sessions of the current block. The same squat now reads *hold 90 × 7* / Holding at the deload, then *hold 90 × 8* and *hold 90 × 9*, Progressing, with ADVANCED in History on 90 × 7 and 90 × 8. A rebuild that stalls for three sessions of its own deloads again. The spike's fourth worked example is this case; its first three are unchanged (no drop in any of them).

**The engine's window is home sessions (same review).** `progressionFor` used to take the last 12 sessions and then let the engine drop the away ones, while the mark reads every home session, so ten away sessions after a stall left the engine two home sessions (hold) beside a mark of Stalled. It now drops the away sessions first and keeps the last 12 home ones; the stall rule reads only the tail, so mark and engine answer over one series.

### 20.3 Where it shows (ink only, no accent, no signal colour)

- **Train hub row** (`app/exercise.tsx`): the mark in the label voice where the `+4%` token stood. VoiceOver: "Stalled." then the direction (`trendPhrase`), which is still computed. The hub reads eight sessions a movement; the mark is exact with five comparable ones, so it can differ from detail's only when four or more of the eight were away (the trend's own edge). `trainedExercises(db, today)` carries it as `overload`.
- **Exercise detail** (`app/exercise-detail.tsx`): one line heads the Trend, the mark then `overloadLineParts`: *Stalled · no new best in 3 sessions · next: 45 kg × 6*, *Holding · no new best last session*, *Progressing · last session +1 rep at 82.5 kg · next: 82.5 kg × 8*. "next" is the engine's own target put on real plates by `targetFigure` (`set-hints.ts`, the function the logger's grey load now uses too), omitted when the engine has no load step. The % direction lines stay under the chart. In **History**, a session that advanced says **ADVANCED** (`advancedSessionIds`), replacing PR.
- **Live logger** (`app/workout-live.tsx`): the per-set PR stamp and its "Set 3: best e1RM" line are gone. One block-level line, **Advanced · +1 rep at 82.5 kg**, appears when the movement's best done working set so far (across every block of it, ranked as Finish saves it) would advance on each of the last three logged home sessions (`liveAdvanceLines` → `liveAdvanceOf`). Drawn once per movement, on the block holding that set; nothing away, nothing in the editor, nothing with no earlier session to advance on. The history is read once per set of movements on screen, never per keystroke.
- **Records grid** and the **self-review's record line** are unchanged: records stay as facts.

### 20.4 What was deleted

`stampFor`, `TypedSet` / `TypedBlock`, `recordSessionIds`, `prSummaryParts` / `prSummary` (records.ts), `restampMovement` (set-hints.ts), the logger's `stampOf` / `RESTAMP_FIELDS` / restamp-on-delete / clear-on-Away, and `DraftSet.pr` / `prKinds`. A draft written by an older build resumes with those fields dropped (the parse was always lenient; `DRAFT_VERSION` stays 3). `kindsBeating`, `recordsBeaten`, `e1rmRecordOf` and the grid code stay.

### 20.5 The Coach

`get_training_recommendation`'s exercises carry `mark` (`progressing` / `holding` / `stalled`) and `sinceBest`, from `overloadMarkFrom`, the hub's and detail's own assembly. Omitted where there is no mark. Payload, not schema: the description and input schema are untouched, so `db/coach-eval.test.mjs` §6's ceilings did not move. The Coach decides what a stall means; the mark only says one happened. This branch leaves the recommendation's selection logic alone (a sibling branch changes it).

### 20.6 The auto-tick amendment (item 70)

Owner, 2026-10-21, answering §19.6: **a Training row whose name matches the finished workout wins over the earliest open row**; otherwise the earliest open row. `eligibleTrainingRows` (`training-tick.ts`) now lists the rows named for this session's saved workout first, then the unnamed rows, each in Home's order; a row named for a different workout is still never eligible. `trainingRowFor` and the tick read the same list, so the Coach's card and execute agree. The Coach's `log_workout` names no saved workout, so its card never names a named row (pinned in `db/coach-tools.test.mjs` §49) and its wording is unchanged.

### 20.7 Tests

- `db/training-engine.test.mjs` §15: the spike's three worked examples (the bench after a load jump: Progressing through S5, rule 1 at S4 where the old token read −4%, rule 2 at S5, the engine's 82.5 × 8; the zig-zag overhead press: Stalled at S3 and S4, the rebound beating S3 and not S2, the new deload to 45 × 6 against the old rule's hold; the Romanian deadlift: Stalled while the old PR rule would stamp a session-volume PR); mark ⇔ engine ⇔ `isStalled` on every prefix; Holding at one and at two-at-the-top; the grinder, the below-range jump, rule 3's "e1RM +6%", the equal set; the 42/43-day window; assisted, distance, no reps; an away session after a stall; reps alone; the live line and `liveAdvanceLines` (bench → row → bench, warm-up and open sets ignored, away and editing refused); the hub row and the engine through a real database. §10 and §13 lost the deleted functions' assertions.
- `db/training-engine.test.mjs` §16 (after a deload: the rebuild holds and progresses at 90, the mark Holding then Progressing, `blockStart`, the drop judged against its old block, History, mark ⇔ engine ⇔ `isStalled` on every prefix, a rebuild's own stall deloading to 81, a 2.5% drop not a block) and §17 (ten away sessions after a stall: the engine deloads as the mark reads Stalled).
- `db/exercise.test.mjs` §16 (the delete/Undo assertions without stamps, an old build's stamped draft resuming identical) and §18 (the named row winning over Zone 2, the fallback to the earliest unnamed row skipping a row named for another workout, a free session never taking a named row).
- `db/coach-tools.test.mjs` §49 (the Coach's free session skipping an earlier named row) and §50 (the zig-zag's `mark: stalled`, `sinceBest: 3` beside the deload; no mark on a lift with no history; description and schema untouched).
- `db/screens-render.test.mjs` §41: the hub row's Stalled and its VoiceOver line; detail's heading line, its place above the figure, and ADVANCED in History once a load jump lands; the logger's Advanced line, nothing on a rebound, away or in the editor; ink-only classes pinned from source. The screen walk's resumed-PR case now asserts an old stamped draft draws no PR line.

### 20.8 What only a phone can settle

- **Whether "Stalled" reads as information or as a scold** in the gym and on the hub, and whether Holding is understood as normal.
- **The Advanced line's timing**: it appears the moment a set ticks; whether that is a reward he notices mid-session or noise in the block's footer.
- **The deload change in practice**: a zig-zag now gets a 10% drop in the grey numbers. Whether that is the call he wants the first time it happens, or the Coach should be the one to say it.
- **The heading line's length** at 375pt: *Stalled · no new best in 3 sessions · next: 120 lb × 6* may wrap.
- **The hub row** with the mark in the label voice where a mono figure was: whether the column still scans.
