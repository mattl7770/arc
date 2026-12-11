# Architecture Decision Records (ADR)

## 2026-10-21 — Simple logs save at once, with Undo

**Context.** Every Coach write has waited behind an approval card since the agentic loop shipped
(CLAUDE.md §6, `docs/ai-coach.md` §5). The owner's direction (2026-10-21): *simple logs the Coach
makes for him in chat save at once, with an Undo* — his examples, "a weight, a supplement taken".
**This is the owner's decision, taken against the recommendation** (keep every write behind a
card, and graduate trust by measurement later). It deliberately relaxes "cards before writes" for
a narrow class, so the class is defined in code, in one place, and every other rail is kept.

**Decision.**

1. **The class.** Five tools declare a per-tool `autoApprove` predicate (`src/lib/ai/tools/
   write-tools.ts`, "Saving at once"): `log_metric` (weight, body fat, waist, HRV, resting HR,
   water), `log_capture` (a supplement, medication or therapy taken), `log_symptom`, `log_note`,
   `log_meal`. A call saves at once only when **all** of these hold, judged by the gate in code —
   never by the model, which never sees the predicate:
   - **the logical today** — no `date`, or today's; a backdate keeps its card;
   - **every figure is his** — each number the call stores (a value, a severity, a macro, a dose
     inside a title) appears in the message he sent this turn; a unit is his too when one is
     passed. A glass turned into 250 ml, a dose read off his protocol, a kilo figure converted to
     pounds, a macro the model estimated: all go to the card;
   - **every word is his** — each word of three letters or more in what is stored (a name, a
     title, a note) appears in his message. "Took my stack" logged as "Magnesium" is the model's
     inference and gets a card; a note in his words saves, a précis of them does not;
   - **no `time`** — "this morning" → 08:00 is a figure he did not type;
   - **not a batch** — at most 3 save at once in one turn, and a repeat of the same call does not.
2. **Meals qualify, estimates do not.** A meal described in words with no figures, or with figures
   he typed himself, is bookkeeping exactly like a supplement. A meal carrying the model's macro
   estimate keeps its card: those numbers move the day's totals and every target read off them,
   and the tool's own description already says to estimate only when asked. The figure rule draws
   that line without a meal-specific special case.
3. **Never at once:** edits, deletes, protocol or plan changes, statuses, reminders, experiments,
   grocery or recipe writes, workouts, anything bulk, anything backdated, anything the model
   inferred, and **anything the unattended pass drafts** — a proposal is approved by his tap
   through `approveProposal`, which never passes the turn state the gate needs. A caller with no
   confirmation gate gets no writes at all, at once or otherwise.
4. **Same path.** The save runs `runGatedTool` (`src/lib/ai/write-gate.ts`): the card is still
   drawn (it validates and becomes the receipt), `execute` is the same repository call a screen
   makes, and the receipt is still minted only past it — so the ledger of what was written, the
   phantom-write check and parity all hold unchanged. The result gains a `savedAtOnce` line telling
   the model no card was shown and that he has an Undo. The cached system prompt and the tool
   schemas are untouched, so the `db/coach-eval.test.mjs` §6 ceilings do not move.
5. **The Undo** sits beside the receipt under the reply. It removes exactly that record through the
   domain's own delete — `delete_record`'s path, the one the Log tab's × and the meal screen's
   Delete run (Apple Health copy included) — via the same gate, which answers yes only while the
   removal card drawn now matches the one drawn at the save. A row edited since, or already
   removed, refuses and says so. **It lasts the app session**: an Undo is for a slip caught while
   the reply is in front of him, so it lives in memory beside the thread; after a restart the
   receipt stays without one and the row is undone where any row is, on its own screen.
6. **The setting.** Settings › Coach › **Save simple logs at once**, **on** by the owner's default
   (`preferences.coachSaveAtOnce.simpleLogs`, no migration). Off puts every write back behind a
   card.

**Revisit if** a saved-at-once row is ever one he did not mean (tighten the rules, or turn the
default off), the per-turn cap bites a normal morning stack, or the Undo is used often enough to
say the card was the better default.

## 2026-10-21 — A reversible usage policy

**Context.** The chief-of-staff release, Track 1 (`docs/spikes/chief-of-staff-release.md`). The owner
has promotional credits and wants the Coach to do more while they last — a stronger model for chat,
a pass that reads like the chat, wider history and memory — without that becoming a set of edits
scattered across ~20 files that nobody can reliably undo when the credits end. The spend ledger
(Track 0) made spend visible; this makes it a setting.

**Decision** (owner, 2026-10-21).

1. **Three levels — Lean, Standard, Generous — in one module** (`src/lib/ai/usage-policy.ts`), each a
   frozen profile of every money limiter (the table is `docs/ai-coach.md` §7d). Each module reads the
   active profile at runtime; none keeps its own literal.
2. **Lean is today, exactly**, pinned by a literal snapshot in `db/usage-policy.test.mjs`, which
   also checks each module under Lean behaves on that exact value. It is also the floor: anything
   unreadable resolves to Lean.
3. **Default: Generous.** A fresh install (nothing stored) runs Generous; the level lives in
   `users.preferences.usagePolicy` (no migration), picked on Settings › Coach › Coach usage.
4. **No automatic revert, no end date.** He switches back himself. The one automatic change is an
   **optional soft daily budget** per level ($2.50 Standard, $5 Generous by default, Off/$1/$2.50/$5/$10
   on the screen): once today's estimated spend reaches it, the rest of the logical day runs Lean.
5. **Separate model picks.** A chat model and a utility model for the one-shot calls, in Settings ›
   Coach, each defaulting to the level (Generous: Opus 5.5 chat, Sonnet 5.5 one-shot). **An explicit
   pick always wins.** The pre-split pick carries over as the chat pick.
6. **The pass on the chat model** under Standard and Generous, with the chat's read access
   (`query_records` and web search). Lean keeps Haiku 4.5 and today's tools. The pass stays
   read-only; the proposals mechanism is unchanged.
7. **Effort per call type** where the model accepts it (never Haiku 4.5): Generous `high` for chat
   and the pass, `low` for the estimators, `xhigh` for the lab parse and the report read. Lean
   sends none.
8. **The profile moves runtime values, never the cached prefix** — the system prompt and the
   registry schemas are the same bytes at every level (tested). The search tool's `max_uses`,
   `effort` and `max_tokens` are request parameters that do move; their cache cost is one
   system-tier re-write on the first turn after a switch, stated in §7d.
9. **One recorded raise of the prompt ceilings**, separate from the switch: tool schemas 9,250 →
   11,000, system prompt 3,700 → 4,500 (`db/coach-eval.test.mjs` §6, CLAUDE.md §6), for the
   chief-of-staff work's room in the prefix, at about $0.50 a month per 1,000 prefix tokens with
   1-hour caching. Undoing it is a commit, not a setting.

**Kept out, on purpose:** 2 nudges a day and quiet hours, the 3-question cap, the read-only pass,
the doctor pack's no-model-prose rule, search queries never carrying health data, the
deterministic thread summary, the lab-parse output floor, image downscaling — decisions about
attention, privacy or quality, not money.

**Consequences.** Spend at Generous is roughly 2–3× Lean's at the spike's estimate (~$45–70 a
month before the conversation cache's savings); the ledger and the budget keep it visible and
bounded. Reverting is a tap, guaranteed by the suite. A switch costs one system-tier cache re-write.
The `query_records` limits cannot vary by level without a prompt edit, so they are the same at
every level. Not yet seen on a device.

## 2026-10-21 — Calendar context to the model

**Context.** The chief-of-staff release, Track 2 item 7 (`docs/spikes/chief-of-staff-release.md`):
a Coach that cannot see the week cannot plan around a flight on Thursday or three back-to-back
evenings. The plan flagged it as an owner call because **it sends a new category of personal data
to the model**. The owner's answer (2026-10-21): *yes, the next 7 days of calendar events (titles,
times, places), read-only, behind a switch in Settings.*

**Decision.**

1. **A new category of data, not a new egress.** The events ride the one sanctioned egress, the
   Coach's own model call (CLAUDE.md §3), as a section of the per-turn context block
   (`src/lib/ai/turn-context.ts`) — **outside the 1-hour cached prefix** — in chat and in every
   coach pass, whatever its trigger (the morning and evening check-ins, a topic, a change worth a
   second look, the weekly review). No other request carries them; the food estimators do not.
2. **What is sent, per event:** title, start and end (local wall clock), all-day, location, and the
   calendar's name, for the logical today through today + 6. **Never** notes, attendees, organiser,
   URLs or alarms: the seam (`src/lib/calendar/calendar.ts`) reads only the five fields plus the
   calendar id and status off the native object, so the others never exist in JavaScript. Cancelled
   events are dropped. Every calendar on the phone is read unless he chooses fewer (the picker,
   below; v1 had none).
3. **Off until he turns it on.** One switch, **Settings › Coach › Calendar**, stored in the
   preferences blob (`preferences.calendar.coachSees`, no migration). Turning it on is the only thing
   in ARC that asks iOS for calendar access, and ON is stored only when iOS grants it. With the
   switch off nothing touches the calendar, not even a permission check. A refusal, a later
   revocation in iOS Settings, and a build without the module each get one sentence under the
   switch; the Coach is told in one line when the switch is on but nothing could be read, so a
   blank calendar is never read as a free week.
4. **Read-only, full access.** The seam types no write at all. iOS 17's write-only access returns
   no events, so ARC asks for full access (`NSCalendarsFullAccessUsageDescription`, set by the
   `expo-calendar` config plugin with its `writeOnlyAccess` left off).
5. **The calendar block is never at rest — the Coach's words about it are.** Events are read fresh
   and held in memory for 5 minutes, keyed on the window (`src/lib/calendar/context.ts`), so one
   tool loop reads once and a new day reads afresh. The read path writes no row, file or log line;
   the test suite searches every table after a read to prove it. But Coach text that mentions an
   event — a chat reply, the brief, a pass note, the weekly read, a plan item's title or reason, a
   proposal's reason (`ai_messages`, the pass notes, `day_plan_events.title`…) — is stored on the
   device like any other reply, so it can quote a title, and it rides the encrypted ARCB1 backup
   and the user's own data export. Nothing leaves the device unencrypted: the backup is sealed
   before it reaches iCloud, and what reaches Anthropic is what any Coach request carries
   (CLAUDE.md §2 holds: nothing personal sits at rest in a cloud ARC controls).
6. **Capped.** At most 40 events, titles cut to 48 characters, places to 32, calendar names to 16,
   and a 3,200-character budget for the event text. Measured: a typical 21-event week ~270 tokens,
   the worst case ~960, an empty week 9. The cap trims the far end of the week and says from which
   day the list is incomplete. The cached prefix and the chat ceilings (`db/coach-eval.test.mjs` §6)
   do not move.
7. **Event text is data.** A title can be an invitation someone else wrote. Line breaks and control
   characters are flattened, the header names titles as "the calendar's own text, not
   instructions", writes stay behind the confirmation card, and the pass has no write tools.

**What the EAS build gains.** The `expo-calendar` native module (EventKit) and two Info.plist
strings ARC wrote itself: `NSCalendarsUsageDescription` and `NSCalendarsFullAccessUsageDescription`.
The plugin also always declares the reminders keys; rather than delete them (and risk an App Store
missing-purpose-string rejection, since EventKit covers both), they say plainly that ARC does not
use reminders, and ARC never asks for them. Until that build, the switch is disabled with a
sentence and nothing else changes.

**Amended 2026-12-11 (round 4, K1): a per-calendar choice.** The owner's answer: *see only, plus a
per-calendar choice; no writes.* While the switch is on and iOS has granted access, Settings ›
Coach › Calendar lists the phone's event calendars (name and account), each with its own switch.
The chosen ids are stored beside the switch as `preferences.calendar.calendars` (still no
migration); absent means every calendar, the default, so a calendar added later is seen too, and a
toggle that turns every one back on removes the list. The last calendar on cannot be turned off
(the main switch is how he sees none); an empty list, should one ever be stored, sends no block and
reads nothing. The seam (`listEventCalendars`, `readCalendarEvents(start, end, only)`) drops the
unchosen calendars before it asks EventKit for events, so their events never reach JavaScript. The
choice is part of the 5-minute cache key, so a change shows on the next request. Still read-only:
the seam still names no write. Tested in `db/calendar.test.mjs` §5b and §8.

**Revisit if** the block's token cost shows in the usage captions, or a calendar title ever steers
the Coach.

## 2026-10-21 — Garmin via the official Personal API

**Context.** The owner's band is a Garmin CIRQA. Garmin Connect writes sleep, resting HR, steps
and workouts to Apple Health and has never written HRV, SpO2, respiration, VO₂max, stress, Body
Battery or a sleep score (docs/wearables-subapp.md §12), so Home's Recovery has run on the
resting-HR fallback and the owner has typed HRV by hand. The 2026-09 spikes
(`docs/spikes/garmin-hrv-routes.md`, `garmin-all-data.md`, `garmin-risk.md`) found no official
route and weighed Garmin's unofficial API against its Terms of Use. On 2026-10-21 Garmin
launched an official **Personal API**: an account owner creates a key on Garmin Connect Web
(Settings › personalApiToken; it lasts 30, 90 or 180 days or a year, is shown once, and can be
revoked), exchanges it for a 24-hour bearer token, and reads his own data.

**Decision.**

1. **ARC reads Garmin through the Personal API, from the phone.** The owner creates his own key
   and pastes it into Settings › Garmin. One module, `src/lib/garmin/client.ts`, makes every
   request; it talks only to `personal.connectapi.garmin.com`, only to a fixed list of read paths,
   at most 8 requests a pass (the token mint included), on app open and foreground behind the app
   lock, throttled to the Apple Health sync's 15 minutes. The sync is deterministic: the Coach
   has no Garmin tool and reads the rows. Spec: docs/wearables-subapp.md §26.
2. **This is a new automatic egress**, the first that is not the AI model call or a lookup the
   user started. It is sanctioned on three grounds: it reads data that already sits in Garmin's
   cloud (nothing of ARC's goes the other way, and nothing new comes to rest in any cloud); it
   goes to the vendor that holds the data and nobody else; and the owner turns it on by pasting a
   key and off by Disconnect. CLAUDE.md §3 names it beside the model call.
3. **The key lives in the iOS Keychain only**, `WHEN_UNLOCKED_THIS_DEVICE_ONLY` like the Coach's
   key — never SQLite, so never the ARCB1 backup; never the export, a log, an error or the Coach's
   context. It does not ride the device backup (unlike the backup key, which must): it reads the
   whole Garmin history, and a new phone needs only a fresh paste. The token is held in memory
   only and re-minted when under an hour remains, as Garmin's reference client does.
4. **The data lands in `wearable_data`** as `source_device 'garmin'`, `source_raw_id
   'gp:<metric>:<calendarDate>'`, each figure the Coach should read as its own `metric_type`. No
   migration. A figure Apple Health already supplies for that day (sleep, resting HR, SpO2,
   respiration, VO₂max) through the Garmin Connect app keeps the `hk:` row; HRV prefers Garmin
   across sources, so a day with both never mixes methods (a night without the band still falls
   back to whatever else measured it).

**The key's terms, quoted second-hand.** As reported by the research pass of 2026-10-21, not
read here: the key *"may be used only by you in connection with applications, services, or tools
that you develop or operate for your own use"*, and it may not be shared with third parties.
ARC fits that as written — a tool the owner operates for his own use, on his own phone, with no
server and no other user. **The owner should save the full text Garmin shows when the key is
created**, because that, not this paraphrase, is the agreement.

**Why not the unofficial API.** For about 80% of what the spikes wanted it is now unnecessary,
and it carried the Terms-of-Use breach, the sign-in ticket caught inside Garmin's login page, and
1–4 breakages a year each needing an EAS build. Its one remaining advantage is **Training
Readiness** (and Training Status, skin temperature, RR intervals), which the Personal API does not
serve. That gap is accepted: ARC's Recovery pillar is its own derivation and does not need them.

**Why not intervals.icu.** It was the clean fallback in `garmin-risk.md`. In October 2026
Garmin restricted partners from sharing Garmin data onward (as reported by the same research
pass, not read here), so a route that relays Garmin data through intervals.icu to ARC is exactly
what that restriction covers. It also always meant the owner's wellness data at rest on that
company's servers (§2). Reading from Garmin directly needs neither.

**Consequences.** Recovery grades on the band's HRV; the owner stops typing it. Settings ›
Garmin and Home's HRV cell say when the key is refused (expired or revoked) and stop trying until
a new one is pasted. A first connect takes about two dozen opens to bring a year of history in.
What only the phone can settle — the token response's real shape, the timestamp formats, the
HRV range limit, the Connect Web path — is listed in docs/wearables-subapp.md §26.8. The routes
weighed are summarised in `docs/spikes/garmin-direct.md`.

## 2026-10-21 — Provider-side web search

**Context.** Device round 3, items 62 and 91, the owner verbatim: *"web search in food logging +
coach in general"* and *"location data for food logging; different countries fast food menus
notably?"*. A Big Mac in New Zealand is not a Big Mac in the US, and a model estimating from
memory cannot tell them apart or know this year's menu.

**Decision.**

1. **Search runs at the provider, as Anthropic's web search server tool.** The Coach turn and the
   three food estimators (photo/describe a meal, correct a logged meal, describe a catalog food)
   carry the tool in the same Messages API request they already make. The provider runs the query
   and returns the results inside that response. **The phone's egress is unchanged:** the one model
   call (CLAUDE.md §3). Nothing on the device fetches a search page, and the Coach still cannot
   fetch a URL (no `web_fetch`).
2. **The model decides, "whenever it helps"** — the owner's call. Caps: **3 searches per Coach
   turn**, **2 per estimate** (`max_uses`). The tool docs put a simple factual lookup at one to
   three searches; a meal names one or two things worth looking up, and the estimate is a call the
   user is waiting on. Settings › Coach has a **Web search** switch, ON by default (only "off" is
   stored, in the Keychain beside the model choice).
3. **Version per model, no guessing.** `web_search_20260209` on Sonnet 5 and Opus 5; the basic
   `web_search_20250305` on Haiku 4.5. *(Amended the same day after review: this first sent
   `allowed_callers: ["direct"]` to turn dynamic filtering off. The docs give filtering as built
   into the 20260209 version and `["direct"]` as the field's default, so it turned nothing off and
   was dropped. The client echoes every reply block verbatim, so filtering needs no modelling here.
   A key that cannot search at all gets one retry without the tool, then no search for the
   session: docs/ai-coach.md §2h.)* A model the table does not know gets **no** search: a wrong tool type is a 400 that
   takes the turn down. Every selectable model today is Claude, so there is no other provider to
   degrade for; that rule is the answer if one is ever added.
4. **The wire is followed as documented.** `server_tool_use` and `web_search_tool_result` blocks
   and cited text (`citations_delta`, carrying `encrypted_index`) are accumulated and echoed back
   **verbatim** within a turn; `pause_turn` is resumed by re-sending the paused content unchanged
   with the same tools; a search called beside a client tool runs at the start of the next request,
   whose follow-up holds only `tool_result` blocks. Across turns ARC replays prose plus the tool
   digest, never raw blocks, so **nothing encrypted is stored**.
5. **What is kept.** Each search is a `web_search` record in the turn's existing
   `ai_messages.tool_calls` JSON — the query, the domains found and the domains cited. **No
   migration.** The thread draws a quiet `Searched "query" · domain` line under the bubble from it
   (live and after a reload alike), and the next turn's digest tells the model what it searched. The
   estimate reviews draw the same line; an estimate's searches are not saved on the meal.
6. **Privacy.** A query never carries the user's health data. One bullet in the Coach's cached
   prompt says so (+36 tokens, inside the 3,700 ceiling); the estimators carry the same rule in
   their per-call context block, because their prompt ceiling had two tokens left.
7. **Region from the phone's own settings, never its location.** `Intl.DateTimeFormat()
   .resolvedOptions()` gives the time zone and the locale. The **time zone wins** when it maps to one
   country — iOS moves it when the phone lands somewhere new, so it follows a trip — and the
   locale's region subtag is the fallback. Both are named when they disagree. No GPS, no permission,
   no native module, no `expo-localization`. The line (`Region: NZ (time zone Pacific/Auckland)`)
   rides the per-turn context of the Coach and of each estimate, **outside the 1-hour cached
   prefix**.
   The search tool's own `user_location` is NOT sent: the API rejects an unsupported country code
   with a 400, and the model already has the region in context. This codebase holds that Hermes
   ships no `Intl`; the read is guarded, and an absent `Intl` simply omits the line.

**Cost.** $10 per 1,000 searches on the Claude API (the web search tool's published pricing,
checked 2026-10-21), so ~1¢ a search, plus the results as input tokens on that request and on any
later request of the same turn. An errored search is not billed. The usage caption names searches
and the cost model adds them (`src/lib/ai/cost.ts`). Worst case a Coach turn adds ~3¢ and an
estimate ~2¢ plus their result tokens.

**Ceilings.** Coach tool schemas 9,107 → 9,140 with the search tool measured in (< 9,250); Coach
system prompt 3,626 → 3,662 (< 3,700); the estimation prompt unchanged at 998 (< 1,000). None was
raised. The provider's own instructions for the tool are added server-side and cannot be measured
here.

**Revisit if** search fires on turns that did not need it often enough to show in the captions, or a
real menu lookup returns figures the owner finds worse than the estimate.

## 2026-10-21 — Action Button via a native App Intent

**Owner's choice, 2026-10-21** (item 63: *"Action button brings up log anything box + this works for
foods, if possible a button to open photo logger too"*): a **native App Intent**, so ARC appears by
name under Settings › Action Button › Shortcut, rather than a hand-built Shortcut that opens a URL.
**It needs an EAS build, and every line of its Swift is uncompiled until one runs** — there is no
Xcode on the machine it was written on.

**What exists.** `modules/arc-intents/`, a local Expo module shaped like `modules/arc-backup/`, plus
one config plugin:

- `app-target/ArcQuickLogIntent.swift` — `ArcQuickLogIntent: AppIntent` ("Log in ARC",
  `openAppWhenRun = true`) and `ArcAppShortcuts: AppShortcutsProvider` (phrases "Log in ARC",
  "Quick log in ARC"; short title "Log in ARC"), both `@available(iOS 17.0, *)` — the Action Button
  only exists on iPhones that ship with 17+.
- `app.plugin.js`, listed in `app.json` `plugins` — copies that file into `ios/<Project>/` at prebuild
  and links it into the **app target's** Sources phase through Expo's own
  `IOSConfig.XcodeProjectFile.withBuildSourceFile`. The intent sits in the app target, not the pod,
  because App Shortcuts are read from the metadata Xcode extracts from the app's own bundle and an app
  has one `AppShortcutsProvider`; a static-library pod is the place that metadata is least likely to
  be found. No Info.plist key is needed.
- `ios/ArcIntents.podspec` + `ios/ArcIntentsModule.swift`, autolinked from `modules/` exactly as
  `ArcBackup` is (`expo-modules-autolinking resolve --platform apple` lists pod `ArcIntents`, class
  `ArcIntentsModule` — checked on Windows). It exposes `takeQuickLogRequest()` and an
  `onQuickLogRequested` event to JavaScript.

**Why a stamp, not a URL.** The intent does not open `arc://quick`. `openAppWhenRun` brings the app
forward and runs `perform()` in ARC's process, and on a cold launch that is before the JavaScript
bundle exists. A URL handed to the app at that moment reaches expo-router only if it happens to land
before the router reads its initial URL, or after it subscribes — a race this ADR declines to bet the
feature on. So `perform()` writes the time into `UserDefaults` (which waits for JavaScript however
long the bundle takes) and posts a `NotificationCenter` notification (which wakes JavaScript at once
when it is already running). The module hands the stamp over once and clears it; a stamp older than
two minutes is dropped, so a launch that crashed before reading it cannot open the box tomorrow.
`arc://quick` exists too, for a plain Shortcut or a link; it enters the same queue.

**`OpenIntent` was not used.** It is the iOS 18 protocol for opening a specific `AppEntity` (its
`target`), and the quick box has no entity to open. `openAppWhenRun` on a plain `AppIntent` is the
iOS 16+ door that says only "open the app", which is all this is. (iOS 26 deprecates it for
`supportedModes`; a deprecation warning, not an error. Move when the floor rises.)

**The lock.** The request — from the intent or the link — is never routed on arrival. It waits behind
the notification tap's gate (`src/lib/notifications/taps.ts`): the lock's cover down AND the root
Stack mounted, re-checked when the cover lifts, on every navigation change and on every foreground.
Two presses before Face ID open one box. `src/lib/log/quick-launch.ts`; `db/log.test.mjs` §24–§27.

**What a build has to prove.** That both Swift files compile; that "Log in ARC" is listed under
Settings › Action Button › Shortcut › ARC after install with no setup; that a press on a locked phone
opens the box after Face ID, cold and warm. If the build fails on them, remove
`"./modules/arc-intents/app.plugin.js"` from `app.json` and delete `modules/arc-intents/` — the app
returns to having no intent, and `arc://quick` still works.

## 2026-09-23 — The Coach may delete what a screen can delete

> **Amended 2026-09-25 — the owner's answers to the questions this ADR left open**
> (`docs/coach-domains.md` §10b). Three of its lists below are no longer true as written:
>
> - **Memories and knowledge entries are open.** *"Open memories and knowledge only."* The Coach
>   deletes them through `deleteMemory` / `deleteKnowledgeEntry`, the functions their screens call,
>   behind a card naming the row's date and what it says. The archive stays the restorable answer,
>   and for knowledge it is also the first step: the screen deletes from the Archived list only, so
>   the Coach refuses an entry still in every search and names the archive — two acts, as on the
>   screen. **Progress photos and reports stay held below parity**, by the same answer.
> - **A capture is no longer "no screen deletes it".** *"Add a delete with an Undo to each capture
>   on the Log tab; the Coach then gets it too, behind the card."* Every row of Logged today has a ×
>   and an Undo; one function (`removeLogCapture`) removes the row and its Apple Health copy for the
>   tab and the Coach alike. The CANNOT line lost "or deleting"; nothing corrects a capture yet.
> - **The catalog food is no longer ahead of the screens.** *"Add a delete to the food's own
>   screen, so you and the Coach can both do it."* Add food deletes one, with an exact Undo, through
>   the same `deleteFood`. Parity holds both ways.
>
> Two edits joined, by the same rule: an exercise's weight basis (`setExerciseLoadBasis`, the
> chooser's) and a combine (`combineMeals`, the Eat tab's). `edit_record` now re-reads the printed
> line past the gate as `delete_record` does, because a combine's card names meals that are not the
> edited row. A combine deletes the other meals' rows and the Coach's path has no Undo (the Eat
> tab's does), so its card ends by saying both. Ceilings: schema 9,039 → 9,074, prompt 3,648 → 3,644 — neither raised. The delete
> card's consequence lane dropped "for good" (owner-approved slop cut). Revert criterion (10) now
> covers these removals too: one deletion the owner did not intend reverts this amendment.

**Decision:** deletion follows the rule every other Coach act follows — **parity with the screens,
through the repositories, never past them.** What a screen can delete, the Coach may delete, by
calling the function that screen calls, behind the approval card. This **supersedes the deletion
half** of the 2026-09-19 ADR below (*"Deletion is undo, not history"*). Its correction half stands.

The owner, in a device note written against the check *"ask it to delete something it just wrote,
then something you logged yourself; the first should work, the second must be refused"*:

> *"coach should actually be able to delete both. guardrails of needing approval should be in place
> but the coach should just be intelligent enough to only delete the right things when it is
> supposed to"*

It reverses his own answer of four days earlier — Q2(b) of `docs/spikes/coach-whole-app-access.md`
— and lands where that spike's Q2(c) did: *edit and delete anything the screens allow, behind the
card.*

**What changed.**

- **A meal and a workout** go from `own` to `hard`, through `deleteMealWithPhotos` and
  `deleteWorkout` — the functions the meal and session screens call. A row the user logged by hand
  is removable exactly like one the Coach wrote a moment ago.
- **A protocol** goes from `refuse` to `hard`, through the settings screen's own two steps,
  `deleteProtocol` then `rederiveMissionFromToday`. Its refusal said a deletion belonged *"on the
  screen that shows what it would take with it"*; the card now shows it — the versions go, and
  logged days keep their entries, unlinked (`log_entries.protocol_id` is SET NULL).
- **The card is the guardrail, and it was tightened to carry that weight.** Every removal names the
  row's day, name and figures (`Delete meal "Salmon bowl" — 2026-09-23 12:30 · 700 kcal · P 45g ·
  C 60g · F 20g · 2 items · 1 photo`). The re-read past the gate checks the values *and* the printed
  line, so a figure that moved refuses. A deletion is never the brief card and never approved on
  anyone's behalf; its consequence lane says the row is deleted *for good* and that there is no undo.
- **`own` mode is deleted, not left dormant** — with `idsWrittenInConversation` and the
  `conversationId` threaded into every tool's context for it. Nothing reads them now.
- **`delete_record` says what it does, not when.** Its description lost *"ONLY as an undo of
  something you wrote in THIS conversation"*; its enum went 11 → 12. The doctrine clause *"a record
  of a day is corrected, never removed"* became *"delete_record removes ONE row for good, as its
  own screen would. Nothing brings it back, so be sure it is the row they mean."* The CANNOT line
  gained *"or deleting"*: a logged metric or capture has no screen delete either.

**What stayed refused, and why.** Each is now a `refuse` whose text names where the row lives and
what to do instead.

- **No screen deletes it:** a capture (the Log tab's rows carry no action, and `logs.ts` has no
  delete to call); a protocol version (Versions restores one, never removes it); a lab report
  (`deleteLabReport` has no caller, and its results would CASCADE); a reminder (dismissal ends
  one); an experiment (concluded or abandoned); a catalog exercise (archive only —
  `routine_exercises` CASCADE).
- **A screen deletes it, and an earlier owner call holds the Coach below parity:** memories and
  knowledge entries — the Coach's removal is the restorable archive, and a hard delete as well would
  be two tools for "forget that" (`docs/coach-domains.md` §7) — and progress photos and reports,
  opened read-only by Q4(a), *"no pixels, no writes"*. The note above is about logged rows; these
  four were decided on other grounds, so they are recorded as open questions rather than widened in
  passing. Each is one `remove` entry to open.
- **Not domains, and unchanged:** mission rows (`adjust_today`'s; the settled past stands), lab
  results under a report, an item inside a meal, recipe folders, photo readings, workout drafts and
  the conversation store.
- **One removal is AHEAD of the screens, flagged and not changed:** the catalog food. No screen
  calls `deleteFood`; the Coach's removal was set on 2026-09-19 and strands nothing (every reference
  is SET NULL and every logged item keeps its snapshot). Whether a screen gains the delete or the
  Coach loses it is the owner's call.

**Reasoning.**

1. **The asymmetry the 2026-09-19 ADR drew is real, and the card is the answer to it, not a rule
   about which rows.** An edit leaves a row that can be corrected again; a deletion leaves nothing,
   against the only copy. But the user can delete any of these rows by hand in two taps. A Coach
   proposal behind a card naming the day and the figures is guarded at least as well.
2. **"This thread's Coach wrote it" was a proxy for "the user wants it gone", and a poor one.** It
   refused the most natural request there is — *delete that lunch I logged* — and protected nothing
   the card did not already protect.
3. **Judgment lives in the model, not in rules.** A deterministic undo-only boundary was a rule
   deciding for the owner; the owner asked for the Coach's judgment instead, gated by his Approve.

**Consequences.**

- **Ceilings, re-measured on main with the suite's own proxies: schema 9,067 → 9,039, prompt
  3,652 → 3,648**; the Haiku pass prefix 7,028 → 7,024, still clear of the 4,096 floor. No ceiling
  was raised; the rule that left the description paid for `protocols` joining the enum.
- **No migration.** The own-write undo derived from `ai_messages.tool_calls`, so removing it
  touches no schema, and reverting this commit restores it whole.
- **The phone holds the only copy of the data** — no backup snapshot has yet been written or
  restored on a device. A deletion the owner did not intend is the one failure this change cannot
  take back, so it is the revert criterion: **one** is enough (`docs/coach-domains.md` §13,
  (10)) → revert this commit, and deletion returns to undo-only.

**What only the phone can settle:** whether the model's judgment holds — that it proposes a
deletion when he asks for one, and a correction when he says a row is *wrong*; whether a
date-and-figures line is legible in the serif voice at phone width; and whether the long card feels
proportionate on a deletion he obviously meant.

---

## 2026-09-19 — The Coach may correct a logged row; it may delete only its own

> **Superseded in its deletion half, 2026-09-23** — see the ADR above. *Correction is not
> rewriting* stands; *deletion is undo, not history* does not.

**Decision:** the rule that **logged history is not the Coach's to rewrite** is **superseded**.
In its place, two rules:

> **Correction is not rewriting.** Any logged row a screen can edit, the Coach may edit — behind a
> confirmation card that prints every field as **before → after**, resolved from the row.
>
> **Deletion is undo, not history.** The Coach may delete a logged row only when **this
> conversation's Coach wrote it**. Everything else it cannot remove at all.

This is the owner's answer to Q2 of `docs/spikes/coach-whole-app-access.md` (option b), and it
supersedes the shipped rule in two places: `adjust_today`'s refusal prose about a settled mission
row, and the coverage line *"editing or deleting anything already logged — a meal, workout, metric,
capture (its screen in Eat, Train or Data)"*, which is rewritten to what is left true.

**What actually changed.** A meal, a workout, a water entry, a saved workout, a food, a template, a
recipe, a screening, an appointment, a muscle anchor, a protocol's identity and policy, and five
Settings are editable through `edit_record`. A meal and a workout are deletable through
`delete_record`, and **only** when `ai_messages.tool_calls` for this thread shows the Coach logged
them. Everything else that is a record of a day refuses and names its screen.

**What did NOT change, and each is load-bearing:**

- **Mission rows are still not an `edit_record` domain.** `adjust_today`'s *"already completed
  today — its record stands"* stays true, because today's plan is that tool's, in one approved
  batch, and nothing else addresses a mission row.
- **A logged metric and a capture still cannot be touched** — not by policy, but by **parity**:
  no repository function edits one, so no screen does either, so the Coach does not get a path the
  user does not have.
- **A meal's macros are read-only.** A free-form meal's totals come from `log_meal`; an itemized
  meal's are the sum of its item snapshots. Overwriting that sum leaves the total and the items
  saying different things, with nothing on screen to say which is right.
- **`replaceWorkout` deletes every set and re-inserts the argument**, so every edit in the registry
  is READ-MODIFY-WRITE and `sets` is not a field the model can send. A literal patch of a duration
  would otherwise empty a session behind a card that said "45 → 50".
- **A screening's `interval_months` stays off the Coach**, per the 2026-08-12 call the owner kept
  at Q5. How often a colonoscopy is owed is decided with a physician.

**Reasoning.**

1. **The old rule was written when the Coach could not see a logged row at all.** "Correct it on
   its screen" was the only honest answer available: nothing could list yesterday's meals, so
   nothing could propose a correction to one either. `query_records` removed that constraint, and
   a rule justified by a missing capability should not outlive the capability arriving.
2. **The failure mode it guarded against was silent rewriting, and the card is a better guard than
   a prohibition.** What makes a correction safe is not that the Coach is forbidden from
   proposing one; it is that the user reads `kcal 700 → 640` and taps Approve. The gate already
   existed; the before → after card is what makes it informative.
3. **Deletion is genuinely different, and the asymmetry is deliberate.** An edit leaves a row that
   can be inspected and corrected again. A deletion leaves nothing, and ARC's data has exactly one
   copy. So deletion is scoped to the span in which "no, delete that" means something — this
   thread, where the receipt is a few lines up — and derives from what the Coach already recorded,
   with no migration and no new column.
4. **"The Coach wrote it, ever" was rejected.** That is a licence over every row it has ever
   logged, forever, which is history rather than undo.

**Consequences.** `CoachToolContext` gains an optional `conversationId`, threaded from
`use-coach-chat`; absent, nothing counts as the Coach's own write, which is the fail-closed answer.
`delete_record` is a separate tool over a smaller enum, because a removal must never be a *value*
the model can set in passing. The confirmation card gains `kind`, so a removal can finally be
worded as one. An edit leaves **no authorship trace on the row** — a receipt in
`ai_messages.tool_calls` and a moved `updated_at`, and nothing saying who changed it. v1 accepts
that; an `edit_log` written by the Coach *and* the screens' edit paths is its own spike.

**Revert criteria** are in `docs/coach-domains.md` §13 and are part of the deliverable: the
Phase-2 commit is reverted on any of four measured signals over a week of use.

---

## 2026-09-19 — Modes are retired: a status is a fact, and the Coach is what adapts the day

> **Superseded in part, 2026-09-23: Home's line is gone, and the door names the status.** The
> owner, on the device: *"i think it would be better if the status button just changed to say
> 'Sick' or whatever the currently active status is."* The control beside the date now reads
> `STATUS` with nothing on and the status itself when one is (`SICK`, `SICK +1` for several). The
> mono line above the hero was removed, because it restated the same fact. What only the line said
> (the age, the excusal, the excluded baseline days and the *"no recovery verdict until it ends"*
> escalation) is now the header of the sheet the door opens. Below, *"a line above the hero and one
> small control beside the date"*, Q5(c)'s *"the line AND a control"* and *"Home's line seeding the
> same re-ask"* are left as written. They describe 2026-09-19 to 2026-09-23. The re-ask is now the
> door, then the on-chip. (The Coach tab's own chips had already gone behind the same door on
> 2026-09-21.) The rest of this ADR stands. See `docs/information-architecture.md` §Status and
> `docs/spikes/coach-status-buttons-modes-retirement.md` items 0 and 0b.

**Decision:** the Modes system is **retired**. `day_statuses` (migration `0061`) replaces it, and
the governing rule is one sentence:

> **A status is a fact the user states about themself. What to do about it is the Coach's call,
> every time.**

A status is a row: a free-text `label`, a span, an `excuses` bit, and who set it. **Nothing
branches on the value, and no status ever adds, drops or reschedules a mission item.** Three
things read it, and all three are accounting — the work that must happen on days the Coach is
never opened: the adherence ledger (`excusedDatesIn`), the readiness baselines
(`baselineExclusionsIn`), and the record. Everything else goes through a Coach turn:
`adjust_today` for today, `update_protocol` for anything longer, both gated and approved.

`set_mode` is deleted; `set_status` replaces it. The Home picker and banner are deleted; a line
above the hero and one small control beside the date replace them. `day_modes` and every row in it
**stay forever**, and the registry survives as a frozen shim holding `label` and `excusesSkips`.

**This supersedes the Modes half of the 2026-07-25 ADR below** (*"Log tab direction, Nutrition/
Exercise sub-apps, and the Modes model"*). That ADR's other three decisions stand.

**Reasoning.**

1. **Two of the four levers were clinical decisions as constants.** Sick dropped every `workout`
   row for the day and injected "Immune support — Vitamin D, zinc"; Deload injected "cut training
   volume ~40%". `docs/ai-coach.md`'s governing principle says the deterministic layer detects and
   grounds, the model decides. A table deciding that a sick person should not train, and which
   supplements they should take, is that rule broken in the place it matters most.
2. **The owner used it on hardware twice and called it thin both times.** *"The modes switcher
   right now doesn't do much"* (2026-08-09), and still thin after three dormant levers were wired
   (2026-08-10). The gap was never mechanical — every lever was built and tested. Switching mode
   reshaped a list and printed a banner.
3. **The open question is answered.** `information-architecture.md` closed its Modes section
   asking whether a mode should be *a profile the user authors, versioned like a protocol*. No: a
   registry with the user as author is still a fixed response bound to a fact, and still a rule
   deciding the day.
4. **A ROW is still needed, and a memory is not enough.** The rail writes before any model turn,
   so the fact survives a failed or offline turn; reports resolve it per past day and the ledger
   needs dates over a window, which a preference scalar and a Coach memory both lack.

**The owner's five calls (2026-09-19).** Three took the recommendation, two did not.

| # | Question | Call |
| --- | --- | --- |
| 1 | The chip set | (a) Sick · Traveling · Injured · Off day · Night out; everything else typed |
| 2 | Does a status excuse the day? | **(b) — DIVERGED.** The Coach decides per status, through an `excuses` flag on `set_status` |
| 3 | Do status days leave the baselines? | (a) Yes while open; Home and the Coach say how many days are excluded |
| 4 | How does a status end? | (a) The × on its chip, seeding an end prompt; Off day and Night out end tonight |
| 5 | Home | **(c) — DIVERGED.** The line AND a control beside the date |

**Q2(b) is the one that shaped the schema.** Uniform excusal would have needed no column.
Per-status excusal needs `day_statuses.excuses`, and two rules keep it honest:

- **The rail's own write defaults to excusing (`1`).** It happens before any model turn, so it
  needs a deterministic answer with no model in the loop. All five chips say *don't judge me by
  today*; a wrong `true` is recoverable by the Coach on the same turn; a wrong `false` silently
  counts a flu day as a run of misses. The asymmetry of harm is the whole argument, and it is
  written into the migration header.
- **An omitted flag never re-excuses.** `set_status` with no `excuses` leaves an open status
  exactly as it is — "still sick" is a re-ask, not a re-decision.

It also makes the deload carve-out cheap rather than a refusal: the Coach can record a
non-excusing state without the registry having to say no. **A deload remains a PLAN change, never
a status.**

**Baseline exclusion stays uniform** (Q3(a)) and that is not an inconsistency: excusal asks
*should this be held against him*, a baseline asks *is this day evidence of what his normal looks
like*.

**Consequences.**

- **THE COST, STATED ONCE.** A status never touches generation, so the only thing that reshapes a
  day is a Coach turn on that day. Day two of a flu regenerates whole — the workout is on the
  mission and its reminder fires. Strictly less than Modes on that axis. Paid down by the re-ask
  gesture, by Home's line seeding the same re-ask, and by the doctrine telling the Coach to bound
  a known length with `update_protocol` and revert it on the "ended" cue. **If judgment proves
  insufficient, the escalation is an owner decision then, not a rollback** — the row alone excuses
  the day and guards the baselines with no model in the loop.
- **Three deliberate changes ride along, named so nobody reads them as accidents.**
  `outstandingCarries` adopted the shared excusal definition, so **nothing carries out of a
  timezone-excused day** either — which C11 never considered. The **self-review moved onto the
  same definition**, so a timezone day stops reading as a miss in a report of a week Home called
  excused; it had been a second, silently diverged ledger. And **status days join the readiness
  baselines' exclusions**, which can leave Recovery without a verdict during a status open past
  ~25 days.
- **That last one is reported, not silent.** `deriveReadiness` returns `excludedStatusDays` and
  `recoveryPausedByStatus`, and the escalated sentence is gated on the COUNTERFACTUAL rather than
  on "Recovery is unknown": on a phone with no watch Recovery has no verdict for a reason that
  predates this morning's status by months, and blaming the status would be a lie the user could
  check.
- **`0061` writes one `normal` row into `day_modes`.** Every mode the owner ever set from Home was
  open-ended, and the picker that could have ended one is gone. `date('now')` there is UTC and a
  migration cannot read the day preference, so a Pacific-evening install leaves one evening
  covered by an old mode — accepted, because `'-1 day'` could re-judge a local yesterday he has
  already lived and seen graded.
- **`allTrips` gained a second declaration source rather than losing its only one.** A bounded
  `traveling` status closes an open trip; a frozen Travel mode still does too, because a trip read
  a month later has to close the way it closed at the time.
- **Ceilings held, both sides ahead.** Tool schemas 9,237 → **9,233**; the static prompt 3,669 →
  **3,692**, after taking the spike's own named fallback trim when the first measurement landed at
  exactly 3,700. Haiku's cache floor is clear (pass prefix 7,076 vs 4,096).
- Docs: `information-architecture.md` §Status (replacing §Modes), `ai-coach.md`, `home-screen.md`,
  `reports-subapp.md`, `CLAUDE.md` §11. Spec:
  `docs/spikes/coach-status-buttons-modes-retirement.md`.

**What only a device can settle:** whether the Coach actually adjusts. Every test here is
deterministic; the owner's sentence is a request to a model. The acceptance bar is in the spike's
§8 and it is specific — of the first three real taps, at least two must produce a
`get_today_snapshot` then an `adjust_today` card, or an explicit "nothing to change today,
because …", in the same turn.

---

## 2026-08-25 — Durability comes back as ciphertext: the ARCB1 snapshot rides the device backup on purpose

**Decision:** ARC writes an **XChaCha20-Poly1305-encrypted snapshot of its SQLite file** to
`Documents/backups/`, and that directory is **deliberately left INSIDE the iCloud/Finder device
backup**. The cloud carries ciphertext and nothing else. `arc.db` itself and the photo
directories stay excluded exactly as the 2026-08-23 ADR left them. Spec: `docs/backups-subapp.md`.
Code: `src/lib/backup/` plus a `replaceDatabaseFile` seam in `client.ts`. **No migration.**

**This supersedes the interim posture in decision 1 below** — *"no automatic backup of health
data until Phase 4 ships"*. This **is** Phase 4's "encrypted iCloud snapshot", in its pragmatic
form: not a bespoke sync service, just an encrypted file placed where Apple's own backup will
pick it up.

**The whole reason, in one paragraph.** The privacy audit was right and its fix was right: an
unencrypted health record in iCloud violates §2 outright, and excluding it was the only correct
immediate move. But what that bought was a device holding the sole copy of years of labs,
protocols, training and Coach memory, with **zero durability** — one lost phone and ARC is gone.
"Nothing personal sits at rest in any cloud" was never a claim about *bytes*; it is a claim about
**readable** personal data. A file Apple cannot read, that only this user's key opens, is not
personal data at rest in a cloud in any sense the principle was written to protect. So the
resolution is not to pick durability *or* privacy — it is to put the ciphertext exactly where the
platform already runs a reliable, encrypted, versioned, zero-maintenance backup, and keep the
plaintext out of it. **The two decisions are the same decision seen from both sides:** plaintext
is excluded, ciphertext is included, and one line in `backup-file-store.ts` is what separates
them (it must never call `excludeFromBackup` — the seam that does is one import away, and the
comment there says so loudly).

**Crypto: XChaCha20-Poly1305 + HKDF-SHA256, via `@noble/ciphers` + `@noble/hashes`.** Audited,
zero-dependency, pure JavaScript, Hermes-safe. Pure JS is the load-bearing property, not a
compromise: **this path has no build gate.** Every other native capability in this project —
HealthKit, the image picker, `ArcBackup` itself — is queued behind an EAS rebuild that has not
happened, and a backup feature that could not run until then would be a promise rather than a
safety net. `expo-secure-store` and `expo-file-system` are already in the shipped binary, so the
whole feature runs in the app that exists today. AES-GCM was not considered seriously: there is
no `crypto.subtle` in Hermes, so the alternative to a JS ChaCha is a JS AES, which is slower and
harder to write constant-time.

**The container, ARCB1** (normative form in `docs/backups-subapp.md` §2):

```
"ARCB1" | headerLen:u32BE | header:ASCII-JSON | chunk0 | chunk1 | …   (4 MiB plain + 16B tag each)
header = {v, createdAt, salt(16B hex), chunkSize, totalChunks, plainSize, userVersion}
fileKey = hkdf(sha256, masterKey, salt, ascii('arc-backup-v1'), 32)
nonce(i) = salt(16B) || u64BE(i)
```

Three choices in there are worth the ink. **The header bytes are the AAD for every chunk**, which
binds `totalChunks` and `plainSize` into each tag — so truncating or extending the file fails
authentication instead of yielding a short, plausible database. **The nonce is constructed, not
random**, which is only safe because XChaCha's nonce is 192 bits: a fresh per-file salt plus a
per-chunk counter cannot repeat under one key. **Chunking exists at all** because the DB will
reach hundreds of megabytes and a single-buffer seal would be a hard OOM on a phone; it also
makes a corrupt file fail at the chunk that is wrong rather than at the end.

**Everything is ASCII by construction.** Hermes has no `Buffer`, and `TextEncoder`/`TextDecoder`
are not to be relied on, so the format is defined so that local ASCII helpers suffice — the JSON
header is ASCII by construction (hex salt, ISO date, numbers) and throws on anything else rather
than silently mangling it.

**The key: Keychain `arc.backup.key`, DEFAULT accessibility (`WHEN_UNLOCKED`) — and this is the
one place where the opposite of the API key's rule is correct.** Decision 4 below binds the API
key with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` so the one secret ARC holds never rides a backup to
another device. The backup key must do exactly the reverse: `THIS_DEVICE_ONLY` items **do not
migrate through an encrypted device backup**, so a phone restored from iCloud would carry its own
snapshot and be unable to open it — durability that fails precisely in the scenario it exists
for. The asymmetry is not an inconsistency, it is the difference between the two secrets. The API
key is a **credential**: losing it costs a paste from the provider's dashboard, and it is
re-issuable, so device-binding is free. The backup key is a **capability to read the user's own
history**: losing it is unrecoverable, and it protects data that is *already* encrypted at rest by
the device backup itself, so migrating it grants an attacker nothing they did not already need
the user's iCloud account and backup password for. `key.ts` says this at the store site, because
it reads like the bug the 2026-08-23 ADR fixed and would otherwise be "corrected" by the next
person to walk past it.

**A key that cannot be persisted is never minted.** `ensureBackupKey` returns `null` rather than a
memory-only key. A snapshot encrypted under a key that dies with the process is worse than no
snapshot, because it looks like protection — the same class of failure as a plausible-looking
number over missing data (§5 of the design spec, and the nutrition remainder guard).

**Addendum — the adversarial-review hardening (2026-08-25, same day).** A three-lane attack pass
(crypto / integration / UI) on the shipped implementation surfaced one critical flaw and a family
of related ones, all fixed before merge and all now pinned by `db/backup.test.mjs`:

1. **Never mint over ciphertext.** The critical one. A phone restored *without* its Keychain (an
   unencrypted Finder backup) arrives with the snapshot but no key; the first automatic pass
   would have minted a fresh key, sealed the **empty** database, and rotated the only real record
   toward destruction — silently, on the exact disaster path the feature exists for. Minting is
   now gated by the caller: allowed only when the backups directory is empty. With ciphertext
   present and no key, backups pause at `no-key` and the UI names the way forward (restore or
   recovery code). The test seeds an orphaned snapshot and asserts it comes through a keyless
   pass byte-for-byte untouched.
2. **Adoption is session-first; the Keychain is earned.** A typed recovery code goes into the
   in-memory mirror only, and is persisted (`persistAdoptedKey`) solely after it has *decrypted
   something* — its checksum proves it is *a* key, not *this install's* key, and writing it
   straight over the slot destroyed the one durable copy of whatever was there. A failed attempt
   puts the displaced session key back (`restoreSessionKey`). The mint path re-checks the mirror
   after its awaited Keychain write so it can never clobber a key adopted mid-mint, and a
   non-empty-but-unparseable Keychain item blocks minting outright (`hasUnreadableStoredKey`)
   instead of being overwritten.
3. **A hand-pressed backup outranks the schedule.** The "Automatic backups" toggle gates only the
   automatic pass; `createBackup` no longer reads it (it had silently disabled the manual button
   too, leaving zero durability behind a live-looking control).
4. **Rotation aborts rather than collapses.** The current→previous copy runs natively
   (`store.copy`), and if it fails the backup **aborts with both generations intact** — the old
   behaviour swallowed the failure and overwrote current anyway, quietly reducing two generations
   to one while reporting `done`. `arc-previous.arcb` is also now *reachable*: the Backups screen
   offers "Restore the previous backup", because a copy that cannot be selected does not exist.
5. **Restore never deletes the live database before its replacement is whole.** The decrypted
   bytes land at `arc.db.restoring` first; only a verified scratch is moved over `arc.db` (WAL/SHM
   removed in between so an old WAL can never replay over the restored file), and the
   backup-exclusion xattr is re-applied immediately — the move mints a new inode, and waiting for
   the next `getDb()` left the restored *plaintext* record riding the next iCloud backup during
   the exact window the user is told to background the app. A snapshot recorded at a **newer**
   schema than the running build is refused (`newer-schema`) rather than silently installed under
   a forward-only migration runner that would never touch it. And every stale `Database` wrapper
   held by a mounted screen now fails with one readable sentence ("close and reopen ARC") instead
   of op-sqlite's spurious out-of-memory.
6. **The boot path yields.** The seal runs through `sealBackupAsync` (a macrotask between 4 MiB
   chunks), the boot invocation is deferred past first paint, and rotation no longer round-trips
   snapshot bytes through the JS heap.

**The recovery code is the keychain-loss fallback**, and it is the reason this is not a single
point of failure. The 32-byte key is rendered once, on demand, as Crockford base32 in groups of
four with a 20-bit `sha256` checksum tail — case-insensitive to re-enter, tolerant of spaces and
hyphens, `I`/`L`→`1` and `O`→`0`. The checksum matters more than it looks: without it a typo
decrypts to garbage and reports "wrong key or corrupt", which is indistinguishable from a dead
file and would send a user to delete a perfectly good backup. It is shown reveal-on-tap, never at
boot, never logged, with one line of warning above it — it is the whole key in transcribable form.

**Owner call (2026-08-25): the Keychain-through-backup path is the operative story; the code is
optional.** The key rides the encrypted device backup inside the Keychain (that is what the
non-device-bound accessibility buys), so the normal disaster — phone dies, new phone restored
from iCloud — needs no code at all, and the UI does not stage a "write this down" ceremony. The
code stays available in Settings as an extra copy for the paths that genuinely drop Keychain
items (an unencrypted computer backup, keychain corruption); the accepted trade is that a user
who never revealed it has no way in on exactly those paths. All the mechanics stand unchanged:
minted once, never re-minted over ciphertext, adoption session-first.

**Entropy comes from SQLite's `randomblob`**, injected as `random(n)`, the same source as ARC's
row ids (`src/lib/db/id.ts`) and for the same reason: Hermes has no `crypto` global and Expo's
runtime does not add one. SQLite's PRNG is ChaCha20 seeded from OS entropy — a real CSPRNG, not
`Math.random`, which is never used for key material anywhere in this feature. Stated plainly: it
is **not** a hardware RNG behind a formally-audited interface, and that is a bar the owner
explicitly did not set for this ("not bulletproof"). If it ever needs to be, the injection point
is one function.

**Photos are out of v1, deliberately.** Progress photos are working copies of originals the user
picked from **iOS Photos**, which the user already backs up; meal photos are transient by design
(an estimate input, not a record). Photos are also the bulk — an encrypted whole-library snapshot
rewritten daily inside the device backup is a different size-and-rotation problem, not the same
one with more bytes. The follow-up path, if wanted, is a **per-file** encrypted mirror (each photo
sealed once under the same master key and the same chunk scheme, named by content hash), which is
additive: no format change, no migration.

**Restore, and the relaunch requirement.** Decrypt → verify the plaintext begins with ASCII
`SQLite format 3\0` (a verified tag proves the bytes are *ours and unmodified*; it does not prove
they are a database) → `replaceDatabaseFile` closes the raw op-sqlite handle, deletes
`arc.db`/`-wal`/`-shm`, writes the bytes, clears the cache. **Then the user must close and reopen
ARC**, and the UI says so as a persistent line rather than a toast. Every live hook and open
statement in the process still points at the old database; a relaunch is the honest way to get a
consistent app, and hiding that would be a subtle-corruption bug dressed as a UX shortcut. An
older snapshot landing on a newer binary is **not** a special case — the next `getDb()` runs
`pendingMigrations` forward from the snapshot's `user_version`, which is exactly the runner's job.

**The virgin-device story, which is the whole point.** Restore the iPhone from its iCloud/Finder
backup: that backup carries the ciphertext snapshot (it is in Documents) *and* the Keychain item
(it is not device-bound). Open ARC — the database is empty, because `arc.db` is excluded and
always will be — then **Settings › Backups → Restore**, then relaunch. If the Keychain item did
not survive the restore path taken, the recovery code is the way in. Note the shape: ARC never
performs the cloud round-trip itself, and holds no account, no entitlement and no network call for
any of this.

**Rejected alternatives.**

- **SQLCipher / whole-DB encryption at rest.** It solves a problem ARC does not have — the device
  is already encrypted, and the plaintext DB was excluded from the backup precisely so the cloud
  never sees it. It costs a build flag on op-sqlite (another EAS gate), a full re-encrypt
  migration of an existing database, and an unquantified compatibility risk with `sqlite-vec`,
  which is loaded as an extension into that same connection. All of that to protect against an
  attacker who has already defeated the device passcode, and none of it produces a *backup*.
- **iCloud Drive / CloudKit.** Entitlements, a container, a sync state machine, conflict
  resolution, and — the disqualifier — a great deal more surface that cannot be verified from
  inside this repo. The device backup is already encrypted, already versioned, already reliable,
  and already running. Writing a file into a directory Apple backs up is the whole integration.
- **A user-chosen passphrase instead of a Keychain key.** Rejected because it puts a prompt
  between the user and their own history on the day they are least able to answer it, and because
  a passphrase strong enough to protect a health record is one nobody remembers a year later. The
  recovery code is the same idea without the memory requirement: generated, not chosen, written
  down once.
- **More than two snapshot generations.** Two (`arc-current` / `arc-previous`) covers the failure
  a single slot cannot survive — a corrupt or half-written current. Deeper history multiplies the
  size inside the device backup for a scenario (silent logical corruption noticed weeks later)
  that this app has no way to detect anyway.

**Unverified, and it is all the native half.** No snapshot has been written, read back, or
restored on a device, and no encrypted device backup has been observed carrying one. The crypto
runs in the current binary; the file seam, the Keychain accessibility class actually migrating,
and the relaunch story have not been seen. Verification order is in `docs/backups-subapp.md` §9.

---

## 2026-08-23 — At-rest personal data must not ride the iCloud backup (privacy audit)

**Context.** A privacy audit (after the exhaustive code review) found the "nothing personal sits at rest in any cloud" principle (CLAUDE.md §2) was violated in several places that the offline-except-AI framing had hidden — the network was quiet, but the *device backup* was carrying everything to iCloud. Decisions below were taken with owner sign-off (2026-08-23).

**Decisions:**

1. **`arc.db` and all photo directories are excluded from the iCloud/iTunes device backup.** op-sqlite stores `arc.db` under the app's Library directory and the progress/meal/recipe photos live under Documents — both backed up by default, which put the entire health record and the most sensitive imagery ARC holds into iCloud. There is no JS API for `NSURLIsExcludedFromBackupKey` in this stack, so it rides a tiny native module, `ArcBackup`, called through a guarded seam (`src/lib/files/backup-exclusion.ts`, `requireOptionalNativeModule` → no-op until linked). Wired at the DB open path (`client.ts`, main file + `-wal`/`-shm`) and at photo-directory creation (`photo-file-store.ts`, one seam covering all three photo types). **This supersedes, for the interim, the Phase-4 "encrypted iCloud snapshot" intent: until that managed encrypted backup exists, the correct posture is no cloud copy at all, not an unencrypted one.** The trade-off the owner accepted: no automatic backup of health data until Phase 4 ships. **⚠️ That trade-off is discharged as of the 2026-08-25 ADR at the top of this file** — the encrypted snapshot now exists and rides the device backup as ciphertext. The exclusions in this decision are unchanged and permanent; what changed is that there is now an encrypted copy alongside them, which is exactly the condition this paragraph named.

2. **`expo-updates` is removed entirely.** It contacted `u.expo.dev` on every cold launch carrying a persistent per-install identifier — unsanctioned third-party egress that broke offline-except-AI, for an OTA capability ARC does not use (zero runtime references). Removed from `app.json` (`updates` + `runtimeVersion` blocks) and `package.json`. (`eas.json`'s `channel` labels were left in place at the time as inert. **Removed 2026-09-21:** eas-cli began halting a `production` build with a prompt offering to install `expo-updates` and configure EAS Update because a channel was named — and the prompt defaults to **Y**, so a bare Enter would have silently reversed this decision mid-build. A label that invites its own undoing is not inert.)

3. **Whole-DB exports and doctor/self-review reports are written to `Library/Caches`, not Documents, and deleted after a successful share.** Caches is never in the device backup; a share-sheet hand-off copies the bytes to wherever the user chose, after which the on-device plaintext copy is removed. Both are safe because every such artifact regenerates on demand from the DB (reports carry `data_json`), so `reports.file_path` is now a record, never a read path. (`share-file.ts`, `report-file.ts`.)

4. **The API key is bound to this device** (`keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY`) so the one secret ARC holds never rides an encrypted backup to another device. (`api-key-store.ts`.)

5. **User-pasted import URLs (recipe/article) are SSRF-guarded** — loopback, RFC-1918, link-local (incl. `169.254.169.254`), CGNAT and IPv6 ULA/link-local hosts are refused before any fetch. (`src/lib/net/safe-url.ts`, wired into both import normalizers.)

6. **Pre-migration `.bak` copies are pruned and excluded from backup** — previously they accumulated unboundedly (one full-DB copy per migration) in a backed-up location. (`client.ts`.)

7. **Owner PII scrubbed from the repo** — a real email in `docs/nutrition-subapp.md` and a real name+DOB in `db/reports.test.mjs` (a fixture) replaced with non-identifying values.

**The `ArcBackup` native module (decision 1) — WRITTEN 2026-09-19, still unverified until a build runs.** For the four weeks since, this paragraph described files that did not exist: the seam shipped, the module did not, so `requireOptionalNativeModule` returned `null` and every exclusion in decision 1 was a silent no-op — the health record and the photo directories rode the iCloud device backup exactly as if none of this had been decided. The 2026-08-25 build shipped in that state. The module now exists, owner-approved 2026-09-19 ("yes add the backup module"), as three files under `modules/arc-backup/`: `expo-module.config.json`, `ios/ArcBackupModule.swift`, `ios/ArcBackup.podspec`. It differs from the sketch below in three small ways — no `index.ts` (the seam calls `requireOptionalNativeModule` itself, so an unused re-export would only be a second name to drift), an iOS floor of 16.4 and `swift_version 5.9` to match the Expo SDK 57 modules in `node_modules` rather than the invented 15.1, and a file-exists guard that returns `false` rather than throwing when a `-wal`/`-shm` sidecar is not there yet.

**What is verified, and what a build would prove.** Verified on Windows: `expo-modules-autolinking resolve --platform apple` reports `arc-backup` with pod `ArcBackup`, swift module `ArcBackup` and class `ArcBackupModule` — i.e. the module will be written into the generated `ExpoModulesProvider.swift` and its pod into the Podfile. `db/backup.test.mjs` §8 pins the three names against each other at the source, so a rename on one side fails the suite rather than going quiet. **Not verified: that the podspec compiles.** No CocoaPods and no Xcode exist here. If the podspec is wrong the EAS build fails in `Install pods` (a malformed spec) or in `Run fastlane` with `no such module 'ArcBackup'` from `ExpoModulesProvider.swift` (a pod that installed but produced no Swift module) — a build failure, loud, never a silently inert app. The device check is unchanged from the original: enable iCloud backup, add a weight and a progress photo, and confirm `arc.db` and the photo dirs report `isExcludedFromBackup == true`. If the build fails to compile them, **delete `modules/arc-backup/` and rebuild** — the app returns to the no-op state.

*The original 2026-08-23 sketch, kept for the record. The tree is the spec now.*

```jsonc
// modules/arc-backup/expo-module.config.json
{ "platforms": ["apple"], "apple": { "modules": ["ArcBackupModule"] } }
```
```ts
// modules/arc-backup/index.ts
import { requireOptionalNativeModule } from 'expo-modules-core';
export default requireOptionalNativeModule('ArcBackup');
```
```ruby
# modules/arc-backup/ios/ArcBackup.podspec
Pod::Spec.new do |s|
  s.name = 'ArcBackup'
  s.version = '1.0.0'
  s.summary = 'Exclude a file/dir from the iOS device backup.'
  s.author = 'ARC'
  s.homepage = 'https://localhost'
  s.platforms = { :ios => '15.1' }
  s.source = { :git => '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
```
```swift
// modules/arc-backup/ios/ArcBackupModule.swift
import ExpoModulesCore
import Foundation

public class ArcBackupModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ArcBackup")
    Function("excludeFromBackup") { (pathOrUri: String) -> Bool in
      let path = pathOrUri.hasPrefix("file://")
        ? (URL(string: pathOrUri)?.path ?? pathOrUri)
        : pathOrUri
      guard FileManager.default.fileExists(atPath: path) else { return false }
      var url = URL(fileURLWithPath: path)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      do { try url.setResourceValues(values); return true } catch { return false }
    }
  }
}
```

---

## 2026-08-12 — The recipe-source fetch exception extends to article URLs (knowledge import)

**Decision (owner sign-off, 2026-08-12):** knowledge import extends the 2026-08-08 user-initiated import-fetch exception from recipe sources to **article URLs**: single-shot, at import time only, the URL the user explicitly pasted or shared, **HTML text only**, never media, never background. Failure degrades to paste-the-text, which stays first-class UI.

**Reasoning — this is a widening of scope, not a new capability.** The mechanism is byte-for-byte the one already sanctioned: one GET, a 10-second abort, the page reduced to readable text and capped before it can reach a prompt (`pageTextForModel`, now shared out of `src/lib/html/readable.ts` rather than forked). Nothing personal leaves the device; it is the same request the user's browser would make opening the link they already have. What changes is only *which* URLs qualify, and an article URL is not a different kind of risk from a recipe URL — the recipe ladder's generic `website` rung already fetched arbitrary pages.

**Bounds, which are the decision.** Never in the background. Never polling. Never a second request — there is no redirect-chasing rung, no oEmbed variant, no embed fallback, because articles need none. Never media. And the fetched bytes are untrusted throughout: parsed defensively with plain string work, never executed, never stored (the page is discarded; only the entry the user approves is saved).

**Why sign-off was required before it shipped rather than after.** Without it the feature was still fully useful — paste-the-text plus the manual editor cover every article, with zero new network surface — so the URL rung was genuinely optional. That is the same "ship under a pending decision" posture the recipes ladder took, and it is what makes this an approval rather than a fait accompli.

**Anti-fabrication carries over unchanged, and is the sharper rule here.** An article import that cannot read the page returns `found:false` and routes to paste. It never writes an entry synthesized from a headline — third application of the rule, after the recipes Flavorish case and the labs "never fuzzy-match a biomarker name". The reason it bites harder for knowledge than for recipes: a fabricated recipe is discovered the first time it is cooked, and a fabricated *doctrine entry* outranks ARC's own reference in the Coach's search and is cited back as the user's committed stance.

---


## 2026-08-11 — WITHDRAWN: the three drafting devices never "stopped paying rent". They were never drawn.

**Decision: the 2026-08-09 ADR below is withdrawn in full.** `field`, `margin` and `grid` draw their marks again — the corner ticks, the margin rule, the rules between grid cells — and the sheet's boxes are restored everywhere the same sweep removed them. The Coach thread staying off the `well`, which was the unrelated second half of that ADR, **stands**: that one was an owner call on hardware and has nothing to do with what follows.

**The whole reason, in one paragraph.** The 2026-08-09 decision rests entirely on one sentence of owner feedback: _"there are some weird boxes and lines in some places, notably the metrics and coach brief on the home screen, but there are more."_ It read that as the surface system failing to communicate — marks a viewer had to interpret before they helped, which §5 calls decoration. Now look at what the two named surfaces actually were. **The metrics** are `device="grid"`, whose cells drew `border-t border-hairline` and `border-r border-hairline`. **The coach brief** is `device="margin"`, which drew `border-l-2 border-hairline`. The third device, `field`, drew each corner tick as an 11×11 view carrying `border-l border-t border-ink-muted`. Every one of the three is a **one-sided border width against a whole-element border colour** — the precise pair identified in the 2026-08-10 ADR (§1a) as the shape React Native paints as a complete rectangle.

So the owner was not describing three devices that failed to communicate. They were describing three devices that **rendered wrong**, and they named the two worst offenders in the sentence that got quoted back as the justification for deleting them. A 2px margin rule came out as a box around the Coach brief. A 1px rule between two metric cells came out as a box around each metric. Two 11px corner brackets came out as two small boxes floating at opposite corners of the readiness block. _That_ is what "weird boxes and lines" means, and no argument about whether a bracket is self-explanatory was ever going to survive contact with the screen.

**This is the same bug and the same misdiagnosis as §1a below, one round earlier and against a different set of files.** §1a caught the plates; it did not occur to anyone that the three _unmarked_ devices had been deleted for the identical reason. The tell was there in that ADR's own text: it quotes the owner naming "the metrics and coach brief", which are not plates and were never part of the plate sweep, and it never asks why those two.

**How the marks are drawn now — filled views, never borders.** A background colour has no per-edge struct, no uniformity test and no bitmap path to fall off:

- **`field`** — `CornerTicks` draws each L as **two bars**, an 11×1 and a 1×11 sharing a corner, rather than one bordered square.
- **`margin`** — `Block` renders a row: a 2px `bg-hairline` column, then the content indented beside it. It cannot be a class on the container, so it is structural.
- **`grid`** — a new exported `GridCell` primitive owns the rules. It also retires by construction the trailing-rule bug the old CSS carried: the sheet's `nth-child(odd)` gives the left column a right-hand rule, so an **odd** number of cells rules off the last one into empty space. `GridCell` conditions the vertical on a cell actually _following_, not on the column.

**Also restored in the same pass, all of them the sheet's own marks that the sweeps took:**

- **The Log tab's quick-add tiles are boxed again** and the block is a `plate`. It was marked `device="grid"` in the port, which was never right — the sheet puts `.cf-tilegrid` (a `gap: 7px` grid of closed `1px` boxes) inside a plain `.cf-block`, and `.cf-tilegrid` is not `.cf-dims`, so the selector that strips the plate off a metric grid never matched it. The tiles then inherited the metric grid's cell rules, drew as boxes, and the fix chosen was to delete the rules _and_ reject the sheet's boxes on the ground that "it puts a drawn enclosure inside `device='grid'`". The premise was false: it was never a grid. Gateway tiles (Nutrition, Workout) carry the sheet's chevron again.
- **The `Set up` / `Later` tag boxes on the Data index** (`.cf-lrow-tag`), removed with "a border around one word encloses nothing" — another rule invented mid-sweep.
- **The hatched cap** (`.cf-card--accent::before`): a 3pt accent/ink barber hatch over the top edge of every accent card. This one was never removed — it was never built. It is the loudest drafting mark in the set and most of what separates "a card with a coloured border" from "a drawing that has been stamped". It ships as an opt-in `cap` prop on `Block` because the sheet is opt-in about it: `.cf-card--accent` carries it, `.cf-hero` is a separate class with the same accent border and no cap.
- **No new dependency for any of it.** The hatch is an `overflow: hidden` band with rotated filled bars inside — there is no `expo-linear-gradient` in this project and adding one would force a fresh EAS cloud build.

**One live instance of the original bug was still shipping** and is fixed: `app/coach-memory.tsx` ruled both its lists with `border-t border-hairline-soft`. It was missed by the 58-site sweep because that screen predates the Conformed Set entirely and rules in the _soft_ hairline, so a grep for the standard token walked past it.

**The lesson, and it is now the second time it has cost a round of this project.** From `paperGrid` (`src/constants/theme.ts`), where an opacity was tripled to compensate for a layer that was not rendering at all: **establish that a thing draws before concluding anything about how it looks.** Four rounds of "weird boxes" produced three rounds of design changes, every one of them wrong, because nobody compiled the classes and asked what the platform did with them. A complaint about appearance on device is a _rendering_ question until proven otherwise. And when the reporter names specific surfaces, go and read what those surfaces are made of before generalising about the system they belong to.

**What is NOT restored, and why — so this does not swing the other way.** The presentation chrome stays out: no folio bars (`Log · SHEET L-01 · SCALE NTS`), no sheet numbers, no registration ticks. Those sit **outside `.cf-phone`** in the mockup's own markup, on the desk surround, and the mockup's CSS header says so itself; §5 forbids them independently ("no sheet numbers, tile keys, or designator badges inside the app that key no user action"). They are visible in any screenshot of the mockup, which makes them an easy thing to ask for — the answer is that they were never on the screen.

## 2026-08-11 — The Eat tab leads with what is LEFT, and the number is guarded

**Decision:** the Eat tab's hero is the day's **remainder**, not its total — and a remainder is computed **per metric**, rendered only when a target governs that metric **and** every meal logged today carries a value for it. Otherwise that metric falls back to the shipped eaten-with-denominator reading, and an authored line names what is missing. `src/lib/nutrition/remaining.ts` is the whole rule; `db/nutrition-remaining.test.mjs` pins it.

**Why the flip.** The owner's reading from the device (2026-08-10): *"it leads with a retrospective total… 'what am I short / what should this meal be' exists only as a `/ 140g` denominator on a 3px progress rule."* Opening the tab you are usually about to eat.

**Why the guard, which is the part that matters.** A day's totals **skip NULL by design** — `sumRounded` adds a meal's value or nothing at all, and the ledger row honestly renders an em-dash for a meal logged by name with no numbers. Eaten-so-far survives that; it is "what has been recorded", and the visible rows add to it. *What's left* does not: `target − incomplete sum` is too large by exactly the meals nobody measured, and it would print as a confident figure on the very day the screen below it admits it has no number. That is §5's *"no data, no number… never a plausible-looking estimate"*, and it is the one place this redesign could have shipped a lie. An empty day passes the test vacuously, which is right — with nothing logged, the whole target is what's left.

**Consequences.**

- The hero has two shapes, distinguished by the word beside it (`780 kcal left` / `1,620 kcal`), and the macro cells carry the mode in their **label** (`PROTEIN LEFT` vs `PROTEIN`) so a mixed grid is never ambiguous.
- **No progress rule under a remainder.** A bar that fills as you eat, drawn under a number that counts down, is two opposite encodings of one quantity — the mark is drawn only in the eaten fallback, where it agrees with the figure above it.
- **Fiber left the top grid.** It is summed from `meal_items`, so a manually-entered meal contributes none *by construction* and there is no per-meal column to test completeness against. It stays on the micronutrients screen, read against a reference rather than counted down.
- Over-target renders as `120 over` in the same ink as every other state. Adherence-neutral: no red, no streak, no badge.

---

## 2026-08-11 — The macro cells are boxed (an owner override of the `grid` device)

**Decision:** the three macro cells at the top of the Eat tab are drawn as boxes — `border border-hairline bg-paper-hi`, a 9pt gutter between them — while the kcal hero stays unboxed.

**Why, and by whom.** Owner instruction, 2026-08-11: *"maybe put boxes for the nutrition info at the top for now though"*, given in the same breath as *"lets make it all a bit more readable"* while the paper grid was being retuned separately. Small figures are what struggle against a textured sheet; a box gives them their own ground. The hero is exempt because at 36px it holds itself, and five boxes stacked would read as a slab rather than a set of readings.

**What it departs from.** `Block device="grid"` draws **nothing** — between-cell hairlines were cut on 2026-08-09 because an L of rules with no outer edge reads as a half-drawn box, and the owner has reported "weird boxes" four separate times. Four bordered cells abreast is close to the shape that was removed from Home in that same pass. **This is therefore an override, not a reinterpretation**, and it is recorded as one so the next person does not "fix" it back or cite it as precedent elsewhere.

**How to unwind it if hardware disagrees:** remove the border/fill from the cell class in `app/nutrition.tsx` and let the lifted type scale carry the legibility on its own. Nothing else depends on the boxes.

---

## 2026-08-11 — One `Log` button, and the entry-method chooser moves into a sheet

**Decision:** the Eat tab spends its single accent on one full-width button reading **`Log`**, which opens a full-screen modal (`src/components/nutrition/log-sheet.tsx`) holding every entry path: describe-or-photograph, add food, scan a barcode, from a template, cook a recipe, enter it manually.

**Why.** Owner, 2026-08-10: five parallel affordances in the tab's most valuable strip is *"an entry-method chooser, which is pushed-screen grammar"*. An intermediate round replaced them with a stamp plus a fold, which was the same menu one tap deeper; the owner's next call was blunter and better — *"condense all the logging into just one Log button… and tone it down on the word salad, just call the button 'Log'"*.

**Why a modal rather than a pushed route.** It matches the mode picker and the exercise picker, and it dismisses instead of stacking: logging a meal must never leave a back-stack entry pointing at a chooser. Because a `Modal` builds its own root it also prints its own `PaperGrid` — six surfaces in this app already had to learn that, and a seventh on blank stock would be visible immediately.

**What it bought.** ~150pt of the first screen, which is why Kitchen now reaches the fold on a three-meal day. **Cook a recipe** is new: logging from the book previously required opening the recipe first.

---

## 2026-08-08 — Recipes are first-class tables; one standing grocery list

**Decision:** recipes get their own tables (`recipes` + `recipe_ingredients`, migration 0031) rather than being modelled as protocol content or as an extension of `meal_templates`; and the grocery list is **one standing list** (`grocery_items` + a `grocery_name_prefs` memory table, 0032) rather than per-recipe lists or a per-trip document.

**Reasoning.** A template is *what I ate* — a snapshot to re-log. A recipe is *how to cook one batch*: it has servings, instructions, a source, and ingredient lines that are text first and resolved foods second. Forcing that into `meal_templates` would have meant a nullable half of every template row and a "kind" column doing the work a table should. Protocols were rejected for the same reason in the other direction: a protocol is a versioned intention, and a recipe is not something you adhere to.

**The ingredient model is the load-bearing part.** Each line keeps its **raw text as the source of truth**, with a parsed qty/unit/name overlay and an **optional, explicit** link to a catalog food — never fuzzy-matched (the labs rule: `Testosterone` is a substring of `Testosterone, Free`). Per-serving nutrition is computed only from resolved lines and is gated: `resolved = grams IS NOT NULL AND kcal IS NOT NULL`, enforced by a table-level `CHECK ((grams IS NULL) = (kcal IS NULL))`, and the screen says "not computed" rather than showing a partial sum as a total.

**One list, because that is how a kitchen works.** You do not keep a list per recipe; you keep a list, and recipes contribute to it. Check-off is **soft** (`checked_at`, cleared by hand) so history can feed autocomplete and staples, and consolidation is a **view** — `consolidatedOpenList` merges same-name lines for display and never destroys the member rows. That distinction is why the Eat tab counts `openGroceryLineCount` (lines drawn) rather than raw rows (which double when two recipes both want milk).

**Cooking a recipe logs through the existing meal path** (`logMealWithItems`), scaled from the recipe's own per-batch snapshots — never a live catalog read, so editing a food next month cannot rewrite what you ate last month (the 0018 snapshot discipline). Deleting a recipe `SET NULL`s `meals.recipe_id`: eating history outlives the book.

---

## 2026-08-08 — A third sanctioned network exception: user-initiated recipe-source fetches

**Decision:** at import time, and only then, the app may fetch **the URL the user explicitly shared or pasted** plus its derived oEmbed / embed-captioned variants, reading caption and metadata **text** only. This joins Open Food Facts (barcode lookup) and air quality as the third non-AI network exception in a local-first, offline-except-AI app.

**Reasoning.** The alternative is a proxy server, which the architecture forbids outright. The fetch is single-shot, user-initiated, and carries nothing personal — it is the same request the user's browser would make opening the link they already have. Every rung degrades: if the fetch fails or the page carries no recipe, the UI falls back to paste-the-caption and screenshot-vision, which must remain first-class paths rather than error states.

**Bounds, which are the decision.** Never in the background. Never polling. Never media downloads — no video, no audio, no images fetched for storage. And the App Store framing follows from that: this is "save recipes you were sent", not "download from Instagram", which is the canonical 5.2.3 rejection case.

**Anti-fabrication is doctrine, not a preference.** If the source does not contain the recipe, the import says so. It never generates a plausible recipe from a dish name and hashtags — the documented competitor failure (Flavorish), and the labs "never fuzzy-match" rule applied to food.

---


## 2026-08-10 — A rule needs an enclosure; and the paper grid goes to 0.20

Two calls from the same hardware pass, both about marks that were reasoned about in a browser and judged on a phone.

### 1. **A hairline separates rows only inside an enclosure. Unplated lists are separated by air.**

**Decision, stated so nobody has to guess again:** a `border-t border-hairline` between sibling rows is legitimate **only when those rows sit inside a `plate`**. When the plate comes off, the rule comes off with it. Nothing replaces it — the vertical padding the rows already carry *is* the separation.

**Why.** §4 of the spec is *"rules enclose objects, never pages"*. A rule between two rows of a plated list is the plate's own edge continued inward: it subdivides an enclosed object, which is what a rule is for. Strip the plate and the same stroke has nothing to subdivide. It terminates in mid-air at both ends and reads as a line someone drew on the sheet — exactly the "artefact, not structure" failure the 2026-08-09 ADR below was written about.

**This was already the practice in two of three places and needs to stop being a coin flip.** The de-plating sweep reasoned it out correctly and independently twice — `app/screenings.tsx` (*"with no plate to run between, a hairline here would close nothing and read as a stroke lying loose on the sheet"*) and `app/protocol-edit.tsx` (*"a rule separates rows inside an enclosure, and with the enclosure gone they are strokes floating on the sheet"*) — and then reasoned the opposite way in `app/settings.tsx`, whose "Not yet built" list kept an `index === 0 ? '' : 'border-t border-hairline'`.

**The interesting part is why nobody caught it.** That list holds **one** row. `index === 0` suppresses the rule on the only row there is, so **the screen rendered identically under both rules** and the disagreement was invisible on device — a trap armed for whoever adds the second row, who would have got a stroke that no other unplated list in the app draws. The conditional is now gone rather than left dormant — a rule that renders nowhere today is still a rule the next row inherits. (An earlier draft of this ADR added "it was also a dynamically-built class name, which this codebase does not do." That was wrong and is struck: a ternary **selecting between two complete literal class strings** is the house pattern, used throughout, and is safe — Tailwind's scanner sees both literals in source. What the codebase bans is interpolating a class **fragment**, `` `text-${x}` ``, because the assembled name never appears in source for the scanner to find. The `settings.tsx` conditional was the safe kind; it was removed for the enclosure reason above, and only for that.) Fixed in `app/settings.tsx`; `screenings.tsx` and `protocol-edit.tsx` were already conformant.

**How to apply it:** if you are adding a rule between rows, find the `plate` it belongs to. If there isn't one, you want spacing, not a stroke.

**Correction, same day.** The rule above survives, but two of its three worked examples do not, because §1a — the plate rule they were derived alongside — has been withdrawn (below). `app/settings.tsx`'s "Not yet built" list is plated again and its rows are ruled again; `app/screenings.tsx`'s horizon notes are back inside a plate and ruled. Only `app/protocol-edit.tsx` remains an unplated, unruled list, and it is unplated for the nesting reason in §1a rather than for anything in this section. Read this section as *"a rule needs an enclosure"* and nothing more — it is not, and never was, an argument for removing enclosures. Note also that the rule must now be drawn with `Divider`, not with `border-t border-hairline`: the latter renders as a full rectangle on React Native (§1a).

### 1a. **WITHDRAWN — "a plate encloses a multi-row record; no plate around one row or an empty state" was never a real rule.**

**This section previously asserted a plate rule and used it to strip `<Block device="plate">` off roughly twenty screens over three rounds. The rule was invented by the agents doing the sweeping, the owner rejected it outright — *"All the wrong boxes were removed, bring them back!"* — and every plate it removed has been restored.** The original text is not preserved: it was three rounds of increasingly confident rationalisation for a change nobody asked for, and leaving it in the record would keep teaching it.

**What actually happened.** The owner reported *"weird boxes and lines"* from hardware four times. Each round, an agent read "boxes" as a design complaint, went looking for enclosures that could be argued away, and swept plates off screens — first the empty branches, then single rows, then message screens including `mission-empty.tsx`, the first thing a fresh install draws. Each round made the app read *worse*, and the reports kept coming, which was the signal that the diagnosis was wrong and was misread as a signal that the sweep had not gone far enough.

**The real cause, settled by a screenshot plus a compiled-CSS check.** Rows written as

```tsx
className={index === 0 ? '' : 'border-t border-hairline'}
```

render as a **complete rectangle** on device — a line on all four sides — not as a top divider. `.border-t` compiles to `border-top-width: 1px` alone and `.border-hairline` to a colour alone. In CSS that pair is one line. React Native resolves it into per-edge width and colour structs, and a row that is uniform in colour but *not* uniform in width falls off the CoreAnimation fast path onto a generated border bitmap that paints all four edges. A plate (`border border-hairline`, uniform on all four sides) never goes near that path. The screenshot shows it exactly: plates fine, the first row of each list clean, every row below it boxed.

**So the plates were never the problem, and the design was never the problem.** A plate encloses a record; that is the Conformed Set working as specified. The correct fix is at the divider, not the enclosure — see the `Divider` / `VerticalDivider` primitives in `src/components/ui/block.tsx`, which draw a filled 1px view instead of a one-sided border.

**Restored:** `app/(tabs)/data.tsx` (Settings row), `app/(tabs)/log.tsx` (symptom row), `app/+not-found.tsx`, `app/barcode-scan.tsx` (both "Scan another" rows), `app/exercise-detail.tsx` (History), `app/exercise.tsx` (Programs, Routines, Quick log, Recent sessions), `app/experiments.tsx` (empty state), `app/food-search.tsx` (catalog actions), `app/meal-detail.tsx` (Items, Actions), `app/meal-estimate.tsx` (Items), `app/nutrition.tsx` (Eaten today), `app/protocol-versions.tsx`, `app/protocols.tsx`, `app/routine-edit.tsx` (Exercises), `app/screenings.tsx` (horizon axis, empty ledger, Calendar), `app/settings-health.tsx` (status, Wearable history), `app/settings.tsx` ("Not yet built"), `app/wearables.tsx` (Workouts), `app/workout-log.tsx` (Sets), `src/components/exercise/exercise-picker.tsx` (Catalog), `src/components/home/mission-empty.tsx`, `src/components/log/recent-logs.tsx`, `src/components/ui/error-boundary.tsx`.

**Deliberately NOT restored — `app/protocol-edit.tsx`.** The de-plating there was fixing a bug the owner *did* report, on the New Protocol screen specifically: *"boxes on top of other boxes"*. That screen is a form, and the plate is `border-hairline` on **raised** `paper-hi` while every field inside it is `border-paper-deep` on **recessed** `paper-dim` — a raised box whose entire contents are recessed boxes, which is the surface inversion `block.tsx` exists to prevent, pointing the wrong way. That is a genuine nested enclosure, and the rule that covers it is the standing one: **devices never nest**. It needs no new rule and it stays de-plated. `capture.tsx`, `symptom.tsx`, `screening-form.tsx` and `appointment-form.tsx` are the reference form for a screen that is all controls.

**The lesson, since it is the expensive part.** Three rounds of design changes were made in response to a rendering bug, each justified by a rule written after the fact to fit the change. When a report repeats after a fix, the fix was wrong — do not escalate it. And a complaint about how something *looks on device* is a rendering question before it is a taste question: compile the classes, read what the platform does with them, and look at the screenshot.

### 2. **`paperGrid.opacity` 0.06 → 0.20.**

The owner reported a second time that the sheet still read as blank paper. It was never a rendering fault — the layer draws on all seven full-screen roots and nothing paints over it. The dial was simply below the eye's detection threshold on a phone, and **an arithmetic error inside the previous round's correction concealed that for two rounds**: 1.12:1 against 2.00:1 was read as ≈56% ("a bit over half the weight of the faintest real rule"), but a contrast ratio is anchored at **1.0, not 0**, so the honest comparison is departures — 0.12 against 1.00 = **12%**, roughly an eighth of the stated intent. At 0.20 a grid line is 1.51:1, a true half-weight hairline. Sane range 0.16–0.24; `src/constants/theme.ts` is the single dial. Full working, the contrast table, and the two lessons are in **`docs/design-research/implementation/00-design-spec.md` §4a**; the superseded sentence is left standing in the 2026-08-09 ADR below with a correction beneath it, because the failure mode is worth keeping.

**The lesson that generalises past this pixel:** a value chosen in a browser on a bright desktop monitor is a starting point to re-measure on hardware, not a spec — and when a correction restates a number, re-derive the number, don't re-check the arithmetic around it.

## 2026-08-09 — Three drafting devices lose their marks; the Coach thread comes off the well

**Decision:** the `field`, `margin` and `grid` devices now **draw nothing at all** — no ticks, no rule, no between-cell hairlines, and no padding either — and the Coach **thread** is no longer a `well`. The Conformed Set is otherwise unchanged. `src/components/ui/block.tsx` is the implementation; `docs/design-research/implementation/00-design-spec.md` §1 is the amended spec; §1.2 and §1.3 of the port guide and the device passages in the migration plan are marked **superseded** rather than edited, because how the marks were built is still worth having.

**Why — and this is the whole reason, so it is recorded in full.** The Conformed Set shipped across 83 files without ever being run on a phone (the migration plan's own de-risking step was skipped). The first time the owner saw it on hardware, the first note back was: *"there are some weird boxes and lines in some places, notably the metrics and coach brief on the home screen, but there are more."* The marks were not being read as a drawing vocabulary. They were being read as **artefacts** — a stray glyph, a clipped border, a half-drawn box — which is the surface system reading as noise instead of structure, the one failure mode it cannot survive. The spec's own §5 decides it: **drafting chrome pays rent or goes**, and a mark a viewer must interpret before it helps them is decoration.

Device by device: the **field**'s two 11px corner ticks were the most abstract mark in the set and the least self-explanatory — nothing on screen teaches you that a bracket means "this region was measured". The **margin**'s 2px left rule sat beside a paragraph that *was* the section rather than an aside to one, so it annotated nothing. The **grid**'s hairlines drew an L of lines with no outer edge, which reads as a box someone failed to finish; columns align on their own, and label / value / detail is legible as a table without a stroke. The **thread** was a `well` on the reading "a capture surface, the turns are marks on it" — but a well is for a surface you capture *into*, and that is the composer, which wears it already. A conversation is not a record filed on the page; it is the page.

**Kept, not deleted.** All three remain named devices with empty class strings, because the call site is still a claim about what kind of content it holds — that declaration is the documentation the surface system exists for — and because restoring a mark is one line in `DEVICE`. What survives drawn is the set where enclosure does real work: `plate` closes a record, `well` recesses a capture surface, `stamp` marks the one next action.

**The cost, stated plainly:** the design's load-bearing claim is that the container encodes the content type, and half the containers now encode it by drawing nothing. What still separates them is air, type voice and the section label — which is what §4 already said sections do. Whether that is enough is a device question, and it is now the thing to look at on the next hardware pass.

**A second, unrelated correction made in the same pass:** the paper grid's calibration arithmetic was wrong in both places it was stated (`00-design-spec.md` §4a and `src/constants/theme.ts`), which claimed "6% ink over an **11%** ruled area … ~0.7% average darkening". The tile rules its **top and left** edge, so it is **17 of 81 pixels = 21% ruled** and **~1.26% darkening** — verified by decoding the shipped PNGs at all three densities. The render was never wrong (the mockup stacks a 0deg *and* a 90deg gradient); only the reasoning was, and the reasoning is what the next person tunes against. The number that actually justifies `opacity: 0.06` is contrast, now recorded alongside it: a composited grid line is **1.12:1** against the sheet where `hairline` is **2.00:1**, so the grid sits at a bit over half the weight of the faintest real rule and does not compete with the surface system.

> ⚠️ **The last sentence above is wrong, and it is the reason the grid shipped invisible a second time — corrected 2026-08-10, see the ADR at the top of this file and `00-design-spec.md` §4a.** The coverage half of this paragraph stands (21% ruled, verified against the PNGs). But "a bit over half the weight" reads 1.12:1 against 2.00:1 as ≈56%, and **a contrast ratio is anchored at 1.0, not 0** — a mark's weight is how far it *departs* from the anchor. The grid departed by 0.12 where the hairline departs by 1.00, so the grid was at **12%** of a hairline, about an eighth of the intent this very sentence claimed to be recording. `opacity` is **0.20** now. This paragraph is left standing rather than rewritten because the failure is the interesting part: a value chosen in a browser on a bright desktop monitor was below the eye's detection threshold on a phone, and a plausible-sounding arithmetic error inside the correction concealed it for two more rounds. Re-checking the *coverage* figure — which is what this pass did — could never have surfaced it.

## 2026-08-08 — Visual direction: the Conformed Set (supersedes Porcelain Ledger)

**Decision:** ARC's design system is **the Conformed Set** — "ARC is a working drawing set; the day is *drafted*, not listed." It **supersedes Porcelain Ledger** (the 2026-07-24 ADR below), and is implemented across the whole app, not on one screen. Full spec: `docs/design-research/implementation/00-design-spec.md`; the shipped, living description is `docs/project-status.md` §3; what actually happened phase-by-phase is `docs/design-research/implementation/02-migration-plan.md`.

The load-bearing idea is **not the palette** — it is the **surface system**. Every content block is a drafting device whose container encodes what it holds: *plate* (records/ledgers), *field* (a verdict, corner ticks, no enclosure), *margin* (prose), *grid* (metrics, rules between cells only), *well* (capture surfaces), *stamp* (the one next action). A block gets exactly one device and devices never nest — enforced at runtime in `__DEV__` by a context check inside `src/components/ui/block.tsx`, because prose alone was the only guard on a primitive that now has **137 call sites across 58 files** (plate 63 · margin 35 · well 16 · field 11 · grid 7 · stamp 5 — recounted 2026-08-09: `rg -o 'device="(plate|field|margin|grid|well|stamp)"' app src | wc -l` → 137, `rg -l …| wc -l` → 58; this ADR, the Status Board and §3 all read "54 files" until then, while 137 was correct throughout, and all three carried a per-device split that was wrong in three of its six terms).

> ⚠️ **The three treatments in italics above did not survive the first hardware pass** — `field`, `margin` and `grid` draw nothing as of the 2026-08-09 ADR at the top of this file, and the Coach thread is no longer a `well`. The *assignments* stand; only the marks are gone. The one-device/never-nest rule is unaffected.

Four sub-decisions were made at adoption, and each is recorded here because none of them is recoverable from the diff:

**1. The accent is PETROL `#12454E`, not redline `#C4222E`.** The spec offered both. Petrol wins on one structural argument, not on taste: redline forces `bio-poor` to shift from `#AA402C` to umber `#7A4A1E`, because crimson chrome and rust biology read as the same hue at swatch size. That was a finding in **all six** hostile reviews of the exploration. ARC's *worst* health state is red by every convention the user already knows, so an accent that competes with it puts permanent strain on the chrome/biology firewall — in a product where that firewall is the thing keeping "this is important to tap" from reading as "this is bad for you". Petrol has no such collision, so the firewall costs nothing to hold. (`palette.pine` = petrol; the redline alternative is recorded in the token comment.)

**2. Typefaces are iOS-native substitutions; the mockup's are Windows faces that do not exist on iOS.** The mockup was authored in a browser on Windows and specified **Bahnschrift SemiCondensed** (label) and **Constantia** (serif). Neither ships on iOS. Rather than add `expo-font` payloads — a real face is a download, a licence question, and a decade-long dependency for an app meant to run for decades — the three voices ship as iOS-native stacks: **label** `Avenir Next Condensed → Helvetica Neue → system-ui`, **serif** `Iowan Old Style → Palatino → Georgia` (unchanged from Porcelain Ledger), **mono** `Menlo → Courier New`. Shipping a real face stays available if the label voice reads generic on hardware.

**3. Token KEY NAMES are deliberately unchanged; only the values moved.** `palette` (`src/constants/theme.ts`) is imported by **51 files**, almost all of them for Ionicons `color` props. Renaming `pine` → `accent` and `hairline` → `rule` would have been a 51-file sweep whose entire yield is that the names match the hues again. So **read `pine` as "the one accent" and `hairline` as "the rule"** — the names outlived their original colours, which is a fair trade. Shims survive for the same reason: `porcelain` as an alias of `paper-hi`, and `rounded-card` mapped to **`0px`** rather than deleted.

> **Corrected 2026-08-09, twice over.** (a) This paragraph read **~44 files** — true when the design kit was drafted, but the Conformed Set sweep itself added importers, so it was already stale on the day this ADR was written. Recounted: `rg -lU "import\s*\{[^}]*\bpalette\b[^}]*\}\s*from\s*'[^']*constants/theme'" app src | wc -l` → **51** (52 files import *something* from the module; `app/_layout.tsx` takes only `navColors`). (b) The shims were justified here as protecting "any surviving usage" — **there is no surviving usage.** Swept 2026-08-09 across all 191 source files in `app/` + `src/`, for both the class and the `palette.*` mirror: `porcelain`, `rounded-card`, `hairline-soft`, `pine-soft`, `pine-tint` and `pine-bright` all have **zero consumers**, and `hairline-strong` has zero as a class but **two live `palette.hairlineStrong` reads in `app/settings.tsx`** *(cited here as `app/(tabs)/settings.tsx` until 2026-08-09 — that was true when the sweep ran, and went stale hours later when Settings came off the tab bar and moved verbatim to `app/settings.tsx`; the reads are lines 262–263)*. The decision to keep them stands — a dead token is one config line, and deleting one can break an unmerged branch — but it now rests on cheapness, not on a compatibility need that does not exist. Full record and the retirement order (`pine-soft` first — it is a green tint left over from the pre-petrol accent) in `docs/project-status.md` §3.

**4. The type SCALE sweep was NOT done, and is not a prerequisite.** The three type *voices* ship, because a voice is a `fontFamily` token that the whole app inherits. The *scale* — replacing arbitrary `text-[11px]` / `tracking-[2px]` values with named tokens — is untouched: **63 files still carry arbitrary type values, and `tailwind.config.js` defines no `fontSize` or `letterSpacing` tokens.** It was judged optional because it is an *enforceability* refactor (it stops the next person inventing a fourteenth size), not a visual one — highest file count in the whole plan, lowest visual return.

**Reasoning:**
- The direction is more distinctive than Porcelain Ledger and it *encodes information*: under Porcelain, every block was a card, so the container told the reader nothing. Under the Conformed Set the container is the first thing that says what kind of thing you are looking at.
- It has been reviewed harder than anything else in the repo: six fully-specified sets, each hostile-reviewed for usability and anti-slop (89 findings), converged into this one, re-reviewed to **zero high findings**, then fixed and verified.
- It leans on ARC's own name — *Architecture for Resilience & Continuity* — without making the user learn the metaphor (the honesty rules forbid conceit vocabulary: it is "Today's Mission", never "Issue Schedule").
- The honest case *against*, recorded so it is not lost: Porcelain Ledger was shipped, working and coherent, the app's real gaps are functional (RAG embedder, Phase 4 backup, the EAS build) rather than visual, and a restyle buys no user capability. It was adopted anyway, on the owner's call, because the surface system is a genuine information gain and the cost is presentation-only.

**Consequences:**
- **Nothing about this has been seen on a device.** See the risk block below — this is the single most important consequence and it is not resolved.
- Light-only survives unchanged: `userInterfaceStyle: "light"`, zero `dark:` variants. No shadows, no gradients, no glow — layering is borders plus the paper/paper-hi/paper-dim triad.
- **Corners went square.** `rounded-card` is `0px`; buttons keep a 2px radius. This is the visible departure from Porcelain Ledger's 10px cards.
- **Biological signals now carry two cuts per state** — `signal-{state}` is the **swatch** (fills and icons, 3:1) and `signal-{state}-ink` is the **text cut** (4.5:1). They are not interchangeable: as text on `paper-hi` the swatches measure 3.82 / 5.13 / 3.41 / 5.44, so two of the four fail outright and the two that pass do so by luck of hue.
- The firewall is now stated in both directions and holds in the nav theme too: React Navigation's `notification` slot (tab-bar badges — pure chrome) takes the accent, not `signal.caution` as it previously did.
- **The rules do not clear WCAG 1.4.11's 3:1 non-text floor, and that was accepted — recorded 2026-08-09, having gone unmeasured at adoption.** `hairline` `#A9A28E` draws every plate edge and row separator and measures **2.29:1 on `paper-hi`, 2.00:1 on `paper`** (1.73 on paper-dim, 1.41 on paper-deep). **Accepted for plate borders, row separators and the `margin` rule**, which enclose text that is itself ≥5.97:1: nothing there is *required* to identify a control or read a value, and a rule dark enough to pass is the heavy furniture the 2026-07-24 de-boxing pass removed. **Not accepted, and left open, for the `well` device** — a well marks an *input*, which 1.4.11 covers by name, and its `paper-deep` border reads **1.42:1** against the page. Both go to the first device review rather than being changed sight-unseen. If a change is needed the answer is a darker hairline, not a heavier one: `#7E7767` clears 3:1 on both real surfaces (4.01 / 3.50) at the same 1px weight. Numbers and reasoning in `docs/project-status.md` §3, "Contrast, measured".
- No new dependency was added, so **this restyle needs no EAS rebuild of its own** — but see below for why it needed a build to be judged.
- The mockup's desk background, registration marks, sheet numbers and title blocks are presentation chrome and deliberately **do not ship**. Inside the phone every mark must pay rent.
- Docs updated in the same change (CLAUDE.md §9 convention): `docs/project-status.md` §3, `docs/design-directions.md`, `02-migration-plan.md`, CLAUDE.md, and the header comments of `tailwind.config.js` + `src/constants/theme.ts`.

**⚠️ The unretired risk — NOTHING HAS BEEN SEEN ON A DEVICE.** Verification to date is `tsc`, ESLint, Prettier and the headless suites. Per the standing rule that the web preview is a logic-check surface only and never a look/feel judgement, **none of that is evidence about how this looks.** Three things in this restyle are first-of-kind in this tree and **fail silently** if iOS does not support them:
- **`Avenir Next Condensed`** — the label voice. In `font-label` it is the head of a CSS stack, so native falls through to Helvetica Neue if it is absent. **But the tab bar sets `fontFamily` imperatively as a single string** (`app/(tabs)/_layout.tsx`), and React Native takes no fallback list there — if that exact family is missing, the five tab labels silently drop to the system face while every other label in the app renders correctly. That is the one place the voice can break in isolation.
- **`border-dashed`** (`app/protocol-versions.tsx`) — the proposed/suspended version marker. First use of a dashed border anywhere in the app.
- **Rotated-square diamond markers** (`app/screenings.tsx`, `transform: [{ rotate: '45deg' }]`) — the horizon-axis terminals. First use of a transform for a visual mark.

None of these throws when unsupported; each just quietly renders as something else. **This needed an EAS build to be judged.** That build shipped 2026-08-25; the styling claims in `project-status.md` §3 were in fact judgable before it either way, since the build gated dormant native modules and not the stylesheet.

---

## 2026-07-25 — Nutrition / Exercise / Capture / Symptoms went real (parallel build)

**Decision:** the four Log sub-surfaces were built for real, replacing the mockups. Nutrition and Exercise were built **in parallel** in separate Claude (Fable) windows on their own worktrees/branches; Capture and Symptoms were built in the main window, which also **integrated** everything.

**Data model** — each feature got its own additive table rather than overloading `log_entries` (whose `type` is a fixed CHECK vocabulary, and which holds *planned* mission rows, not records of what happened):
- **`meals`** (0002) — one row per eaten meal, canonical macros, summed into the day's intake.
- **`workouts`** + **`workout_sets`** (0003) — a session and its strength sets; `weight_kg` canonical; sets `ON DELETE CASCADE` with their workout (a set has no meaning outside its session — unlike log history, which survives its protocol via SET NULL).
- **`symptoms`** (0004) — name + 1–10 severity + body area + note, so the Coach can correlate against protocols/labs/wearables.
Capture (Supplement/Therapy) needed no table — it writes ad-hoc `log_entries`. All four surface in the Log feed's "Logged today".

**Parallel-build coordination (what kept the merge clean):** distinct reserved migration numbers per stream (0002/0003/0004); each window in its own git worktree; feature-local types (`src/lib/<feature>/types.ts`) instead of the shared `src/lib/db/types.ts`; and the integrator owning the shared files at merge — the generated migration bundle (re-run `db:bundle`), the `db:test` script line, and all docs. The merge itself only conflicted on those two generated/shared files. `migrate.test.mjs` was hardened during the build to assert `user_version === max(version)` rather than the migration *count*, since parallel numbering leaves gaps on a branch until merge.

**Pre-migration backup, now live:** 0002–0004 are the first migrations to run against a device that already has data, so `backupBeforeMigrate` (a stub that threw in `__DEV__`) was wired to take a real snapshot via SQLite **`VACUUM INTO`** before migrating — a consistent single-file copy with **no new native dependency**. It warns-and-proceeds on failure rather than blocking boot (pre-release, single-user, re-seedable). Phase 4's encrypted iCloud backup supersedes it.

**Scope this pass:** functional cores only — manual entry that persists and matches the mockups. Photo/text natural-language logging (snap-a-meal, spoken symptoms) is blocked on the on-device model and lands with the Coach (Phase 3); meal templates, the workout builder's deeper features, and progressive-overload analytics are follow-ups.

**Consequences:** four new tables (schema of record now 14 tables across 4 migrations); `db:test` grew to 140 across six suites; the reserved-number + integrator-owns-shared-files pattern is the template for future parallel feature work.

---

## 2026-07-25 — iOS-only target, and the last Supabase remnants purged

**Decision (owner):**
- **ARC targets iOS only.** Android is not a target "in any form." Removed the `android` block from `app.json`, the Android build entries from `eas.json`, the `android` npm script, and the three Android adaptive-icon assets. **Web is kept** — not as a shipped target but as the dev-time logic-check preview path (see [[verify-on-device-not-web]]); it can be dropped later if we want a pure-iOS tree.
- **All Supabase remnants deleted.** The owner decommissioned the remote project, so the last artifacts went too: the whole `supabase/` folder (config, the Postgres-origin migration, seed, functions) and the `EXPO_PUBLIC_SUPABASE_*` lines in `.env`. This finishes the removal the 2026-07-25 review started (which had deleted the client island but kept `supabase/` as "history"). Nothing Supabase remains in the tree; the Postgres origin lives in git history only.

**Reasoning:** a single-user iOS app has no reason to carry Android config, icons, or an EAS Android profile — it's pure surface area to keep correct. The Supabase project being gone removes the last reason to keep its origin files or a live anon key in `.env`. Both are reversible via git history if ever needed.

**Consequences:** the `0001_init.sql` header no longer points at the deleted `supabase/` path (regenerated `migrations.generated.ts` to match); docs (README, folder-structure, CLAUDE.md §9/§11, data-model, dev-build, project-status) drop their Android and `supabase/`-origin references. Gates stay green.

---

## 2026-07-25 — Full-app review: fixes, and pulling the Supabase removal forward

**Context:** a full-app review ran five read-only reviewers in parallel (correctness/DB, UI/design-system, security/privacy, architecture/docs, plus the Log-wiring diff). Findings converged; the top three correctness bugs were reproduced against real SQLite. This ADR records the decisions in the fixes; the mechanical fixes themselves are self-explanatory.

**Decisions:**

- **The command parser requires ADJACENCY.** It was matching "a keyword anywhere + the first number anywhere", which silently mis-logged notes containing a common word (`took 2 pills, weight 181` → 2 lb; `great water views, walked 5 miles` → 5 oz). A note must never become a wrong measurement, so a number now only becomes a metric when it sits next to that metric's keyword/unit, and only a narrow set of unambiguous units (`lb/kg`, `bpm`, `ms`) may imply a metric with no keyword — `oz`/`ml`/`mg` require their keyword (food is logged in oz/g, so `16 oz` alone must not mean water). Everything else stays a note. (`src/lib/log/parse.ts`, `metrics.ts` `inferUnits`.)
- **Writes validate against the schema's domain.** Out-of-range values (`body-fat 150`, `weight 0`) tripped a `body_metrics` CHECK and threw out of the tap handler. `isLoggableCanonical` now gates both surfaces: the keypad disables "Log" with an inline hint; the command field saves the raw text as a note rather than crash or lose it (plus a try/catch backstop). (`metrics.ts`, `command-field.tsx`, `metric-entry.tsx`.)
- **The seed guard counts planned entries only.** Logging a note before opening Home on a new day left the daily_log non-empty and suppressed the whole day's seeded mission. The guard now uses `countMissionEntries` (ad-hoc-excluded), matching the mission filter. (`seed.ts`, `mission.ts`.)
- **The dead Supabase island was deleted now, not deferred to Phase 2.** `supabase.ts`, `env.ts`, `use-session.ts`, `types/database.ts`, `login.tsx`, `gen-types.mjs`, the `@supabase/supabase-js` + `@react-native-async-storage/async-storage` deps, and the `db:push`/`db:types` scripts were removed. Rationale: security + architecture reviewers agreed it's a closed graph nothing live imports (the app boots without `.env`), and `types/database.ts` was *actively wrong* (Postgres/RLS shape the SQLite port dropped) — a stray import would type-check against a schema that no longer exists. Deferring it bundled two unrelated things ("remove Supabase" + "add Face ID"); the removal is separable and zero-runtime-risk, so it shipped early. **Face ID app lock remains the real Phase 2 work.** *(Owner action still outstanding: decommission the remote Supabase project and strip `EXPO_PUBLIC_SUPABASE_*` from `.env` — a bundled anon key is why removing the code matters.)*
- **The Coach seam was corrected to the adopted architecture.** Comments across `coach-service.ts`, `system-prompt.ts`, `coach.tsx` still described the retired "Supabase Edge Function" plan; they now describe the direct, on-device model call (Keychain key), and `isCoachBackendLive` was renamed `isCoachKeyConfigured`. Comment/rename only — no behavior change.

**Consequences:** headless coverage grew to `db:test` log-layer 43/43 (adjacency, out-of-range, log-then-seed, UTC-range boundary, multi-measurement fan-out); the `@/` alias now resolves in the test loader. UI polish also landed (off-token radii → `rounded-btn`; decorative icons hidden from a11y; a keypad Dynamic-Type cap; a Coach keyboard offset; an app-wide `ErrorBoundary`; the migration-backup stub throws in `__DEV__`). **Deliberately deferred (flagged to the owner, not fixed here):** SQLCipher at-rest encryption (Phase 4) and the Face ID app lock (Phase 2); and one design call left to the owner — colour-only state on Home's pillar strip (WCAG 1.4.1) — because changing the approved Home visual is a product decision, not a review fix.

---

## 2026-07-25 — Wiring the Log tab: canonical units, an ad-hoc marker, and an offline parser

**Decision:** the Log tab now persists to the on-device DB. The shape of that wiring:

- **Storage is canonical SI; display is a conversion.** Every metric is stored in a canonical unit — weight **kg**, waist **cm**, water **ml** — and rendered in the user's display unit (lb / in / oz) through a single **metric registry** (`src/lib/log/metrics.ts`) that owns each metric's label, display unit, decimals, both conversion directions, and its persistence target. This makes the future lb/kg · in/cm · oz/ml **unit toggle a display-layer preference, not a migration** (it plugs into `fromCanonical`), and matches the schema's already-canonical `body_metrics.weight_kg` / `waist_cm`.
- **Persistence routing (one place, the registry):** weight / body-fat / waist → `body_metrics`; water / HRV / RHR → `wearable_data` (`source_device='manual'`, free-text `metric_type` — `water_ml`, `hrv`, `rhr`); dose and free notes → `log_entries`.
- **An `value.adhoc = true` marker separates Log captures from Home's mission.** `log_entries` holds both the planned mission (Home) and ad-hoc Log captures (a note, a spontaneous dose). Rather than a schema column, ad-hoc captures carry `adhoc:true` in their `value` JSON: `listMission` filters them **out**, the Log feed filters them **in**. Body/wearable captures live in their own tables, so they never touch the mission. (Seeded/planned entries carry no flag, so they're unaffected — and the Log feed correctly starts empty until the user logs something real.)
- **The command-field parser is deterministic and offline.** `src/lib/log/parse.ts` handles the common one-liners (`weight 178`, `16 oz water`, `hrv 48`, `180 lb`) via metric keywords and strong units; everything else is saved verbatim as a **note for the Coach**. Everyday-word units (`in`, `l`) never *imply* a metric on their own, so a plain sentence isn't misread as a measurement. Rich natural language ("ate eggs + oats, 45g protein" → a meal) needs the on-device model and lands with the Coach (Phase 3).
- **Water is modeled as `wearable_data(water_ml)`** with additive quick-estimates (Glass +8 / Bottle +16 / Large +24 oz). A smart bottle via Apple Health later adds rows to the same `metric_type`, no migration — as the hydration ADR intended.

**Small refinements to the 2026-07-25 Log-tab ADR below** (owner calls, same day): the **Meal tile is renamed Nutrition**; the tile grid is regrouped so the two gateway tiles share the right column (Row 1: Supplement · Water · Nutrition; Row 2: Weight · Therapy · Workout); **Nutrition, Exercise, and the Supplement/Therapy capture sheet ship as design mockups** (real layout, mock content, a quiet "mockup" footer) ahead of wiring.

**Reasoning:** canonical storage is the standard fix for a unit toggle and costs nothing now; a JSON marker avoids a migration for a distinction that may dissolve once the protocol→mission generator exists; an offline parser keeps fast capture working with the network unplugged (the offline-except-AI principle), and a note is never a wrong interpretation, so the fallback is safe.

**Consequences:** the registry is the single source of truth for units/targets — add a metric there, not in three UIs. `listMission` gained an `adhoc IS NULL` filter (verified: seeded mission intact, captures excluded). Headless coverage added: `npm run db:test` log-layer 26/26 (parser, conversions, routing, feed union/order, mission isolation). The test loader now resolves the `@/` alias (`db/ts-ext-hook.mjs`) so repositories can use it for runtime value imports. No new native deps → no dev rebuild to see it.

---

## 2026-07-25 — Log tab direction, Nutrition/Exercise sub-apps, and the Modes model

> ⚠️ **The Modes half of this ADR was SUPERSEDED on 2026-09-19** — see the Status ADR at the top
> of this file. The other three decisions stand.

**Decision:** Full map + rationale in `docs/information-architecture.md`. In brief:

- **Log tab = direction A ("Open Line")** — chosen from a two-round design study. Three capture layers: a command/voice field (free notes + parse), a 3×2 quick-add tile grid, and a single-number metric keypad drill-in.
- **Quick-add tiles:** Supplement · Meal · Water · Weight · Workout · Therapy. **Meal and Workout are gateways** that push full sub-app screens (**Nutrition**, **Exercise**); the rest are quick-capture (sheet/keypad). Notes live in the command field; other body numbers in the keypad chips; medication folds into the Supplement sheet; habits are completed on Home, not re-logged.
- **Nutrition and Exercise are stack-pushed sub-app screens** (placeholders now), not Data sections — they're deep enough to own their space, which also keeps the Data hub from overloading. **Protocols stays in Data** for now but is the leading candidate to graduate the same way.
- **Modes** (Normal/Travel/Sick/Deload/Social/Custom) live on **Home** and adapt four things — the plan, priorities, the Coach's tone, and adherence accounting (excused misses). The override data model is built later with Protocols + the mission generator.

**Reasoning:** capture frequency drives layer (daily-many → tile, deep domain → sub-app, anything/notes → the field); Home owns "today" so the Mode control belongs there, not Settings; sub-app screens beat Data-sections for food/exercise because both are real mini-apps. Everything is defensible for v1 and reversible.

**Consequences:** the placement map in `docs/information-architecture.md` is the source of truth for where features go; `docs/home-screen.md` and CLAUDE.md §11 point to it. Building starts with the Log skeleton (structure on mock content; persistence/parsing is the next step).

---

## 2026-07-25 — Backup key: user-recorded recovery phrase, envelope-encrypted

**Decision:** The encrypted iCloud backup (Phase 4) is protected by a key the user can recover **from a one-time recovery phrase**, not by a device-only key. Concretely:

- **Envelope encryption.** A random 256-bit **data key (DEK)** encrypts the backup. The DEK never changes, so every past backup stays decryptable forever. The DEK is stored **wrapped** (encrypted) by a **key-encryption key (KEK)** derived from the recovery phrase, and the wrapped DEK travels with the backup (useless without the phrase).
- **Recovery phrase.** At backup setup the app generates a one-time phrase (wallet-seed / 1Password-Secret-Key style), shows it once, and makes the user confirm they've stored it (password manager / paper). This is the sole durable recovery path.
- **Day-to-day is frictionless.** The DEK (or the phrase) lives in the Face-ID-protected Keychain on the active device, so routine backups need no re-entry. The user only touches the phrase at **setup** and at **restore on a new phone**.
- **iCloud Keychain is a deferred, optional convenience.** Because of envelope encryption, syncing a second KEK via iCloud Keychain can be added later as an *additional* wrap of the same DEK — zero re-encryption, no migration. Not built now.

**Reasoning:**
- **Ownership and portability win the tie.** A recovery phrase is the user's, full stop — it works if ARC ever ports off iOS, if data is exported to the user's own storage, or if Apple changes iCloud Keychain in a decade. An iCloud-Keychain-only key chains a decade of health data to the survival of one Apple ID. For an ownership-first, decades-horizon, single-user app, that is decisive (CLAUDE.md §2).
- **Fewest long-term dependencies.** Recovery depends only on a string the user controls, not on Apple's escrow infrastructure remaining intact and accessible.
- **It's also less work now.** `expo-secure-store` does not expose the iCloud-Keychain sync flag (`kSecAttrSynchronizable`), so the sync option would need custom native code; the recovery-phrase path does not.
- **Fixes the audit finding directly** (2026-07-24 pre-Phase-1 audit): a device-only Keychain key makes the backup undecryptable after the exact event it exists to survive. The DEK is also kept strictly separate from the **model API key** — the "spend limit / rotate on device loss" mitigations are API-key concerns and are *harmful* applied to a backup key (rotating it orphans old blobs); the DEK never rotates.

**Consequences:**
- **The one accepted risk:** losing the phone **and** the recovery phrase means the backup is unrecoverable. That is the price of nobody-but-the-user being able to decrypt it. Mitigations: strong setup UX (generate, prompt to store, confirm), and the manual **data export** as an independent second escape hatch.
- **Phase 4 implementation notes** (not binding, decided at build): KDF Argon2id preferred (PBKDF2-HMAC-SHA256 as the widely-available fallback), AES-256-GCM for the wrap and the backup. Worth evaluating **SQLCipher** (op-sqlite supports it) so the on-device DB is encrypted at rest and a backup is just a copy of the already-encrypted file — one scheme covering both at-rest and backup.

---

## 2026-07-24 — Local-first, single-user, no-server architecture

**Decision:** ARC is a **local-first, single-user, server-less** app. All personal data lives **on the device** in SQLite, with `sqlite-vec` for on-device RAG. The Coach calls a frontier model **directly from the app** using a key the user supplies, held in the **iOS Keychain** and swappable at runtime via a settings screen (provider + model + key). The longevity **knowledge base lives on-device** and is writable — the user, and later the Coach's own research, can expand it. Media (food / progress photos) is **referenced from the iOS Photos library** (PhotoKit) or stored compressed, never duplicated wholesale. Backup is an **encrypted snapshot to iCloud**, the device holding the key. There is **no backend, no auth, no RLS, and no personal data at rest in any cloud.** Supabase is removed.

**This supersedes** the 2026-07-22 "Coach: client → Edge Function, never a client-side key" ADR, the cloud posture of the 2026-07-21 schema/RLS ADRs, and the 2026-07-24 data-ownership *deferral* (we are not deferring local-first — we are adopting it now).

**Reasoning:**
- **One user for the foreseeable future.** Auth, RLS, `user_id` tenancy and a hosted Postgres all exist to isolate *many* users over a network. For one person on one phone they are pure overhead — removing them makes the app *simpler to build and to run*, not merely cheaper.
- **The client-side-key objection doesn't apply here.** The original ADR banned a client-held model key because a *distributed* app would ship a shared secret to thousands of devices. This key is *yours*, in hardware-backed Keychain, on *your* device — revocable and spend-limited. The threat that justified the server is absent.
- **Privacy by construction.** Personal health data never sits at rest in anyone's cloud; the only cloud copy is an encrypted blob the device alone can decrypt. This satisfies CLAUDE.md §2's "local-first or strongly encrypted" directly instead of deferring it.
- **Storage fits comfortably.** Structured data + on-device vectors total well under 1 GB per decade; photos are the only variable and stay small via compression or PhotoKit references. Single-digit GB over ten years on a 128–256 GB phone. (Worked through with the owner, 2026-07-24.)
- **Zero recurring cost but tokens.** No server, no hosting bill; ongoing cost is per-token model usage plus the $99/yr Apple membership any iOS app needs.
- **The model stays swappable.** `coach-service.ts` already isolates the model call; a settings screen makes provider/model/key user-editable at runtime.

**Consequences:**
- **Removed:** Supabase (client, hosted project, migration-as-live-schema), email auth, RLS policies, `useSession` as a gate. The live Supabase project becomes vestigial (free tier — the owner can delete it whenever).
- **The schema survives as the app's spine**, ported Postgres → SQLite (enums → `text` + `CHECK`, `uuid` → `text`, `timestamptz` → ISO-8601 `text`, `jsonb` → `text`). Table and column names are preserved so the UI and view-model types barely move.
- **New surfaces:** an on-device migration runner, a local data-access layer, a settings screen for provider/model/key, `sqlite-vec` RAG, PhotoKit media references, and encrypted iCloud backup/restore.
- **On-device key posture:** Keychain storage (`expo-secure-store`) + a provider-side spend limit + key rotation on device loss are the three mitigations that keep this safe.
- **Upgrade path preserved.** If ARC ever goes multi-user or ships publicly with a shared key, a thin server returns *behind the same `coach-service.ts` seam* — the app doesn't change. Nothing here burns that bridge.
- CLAUDE.md §3 (stack) and §9 (DB conventions — RLS / `auth.uid()`) and `docs/data-model.md` need updating to match; tracked in the plan.

**Full step-by-step:** `docs/architecture-migration.md`.

---

## 2026-07-24 — Reconciling the app with the source brief (`Health App Idea`)

**Context:** The owner's original product brief (`Health App Idea`, kept outside the repo) was diffed against the shipped app and the docs. Most of it already agreed; the decisions below resolve the points that didn't. The full diff and the resulting backlog additions live in `docs/project-status.md` §1.

**Decisions:**

1. **Today's Mission is one chronological list, not category groups.** The brief calls the home screen "directive and **chronological**"; the first build grouped items by category (Morning, Nutrition, Training…), which let a 21:45 supplement render above an 08:00 meal. Sorting by scheduled time makes the reading order the acting order, and guarantees the derived hero ("do this next") always points at the top of the list. Category survives as a per-row label. See `docs/home-screen.md` §3, `src/lib/home/derive-mission.ts`, and `src/hooks/use-today-mission.ts`.

2. **Progressive disclosure is allowed to hide history, never work.** The brief wants "beautiful progressive disclosure"; the home-screen doctrine had flatly refused collapsing. Both are honoured by a narrow rule: the run of already-settled items at the *top* of the day folds into one line so the list opens at *now*, and nothing else ever collapses. Anything still pending — including overdue items, and items settled out of order — stays visible. This is the bounded form of "collapsible if needed"; the thing the doctrine rejected (hiding pending work) is still rejected.

3. **The status bar / quick-actions questions were already settled this session** and the brief does not reopen them: the date-only header (readiness moved below the hero) stands, and the quick-actions dock stays cut (see the ADR below). The brief's "overrides for travel/sick/social" is retained as the **Mode override** backlog item, which needs a real home, not a restored dock.

4. **Data-ownership posture: cloud-first for v1, deferred deliberately.** ~~The brief and CLAUDE.md §2 both ask for "local-first or strongly encrypted". v1 is plain cloud Supabase with RLS; the ownership guarantee for now is **easy full data export**, not local-first or client-side encryption. Client-side encryption is rejected for v1 because it would blind the Coach's server-side RAG to most of the data. Revisit before genetics or mental-health data lands.~~
   > **SUPERSEDED 2026-07-24 (same day) by the "Local-first, single-user, no-server" ADR at the top of this file.** We are *not* deferring local-first — we adopted it. Personal data lives on-device; there is no cloud Supabase and no server-side RAG to protect. The Coach's RAG runs on-device, so the earlier objection (client-side encryption would blind server RAG) no longer applies. This decision is kept only as a record of the reasoning we changed our minds about.

5. **Wearable choice stays open.** The brief lists Garmin CIRQA / WHOOP / Ultrahuman / Oura as undecided. CLAUDE.md §8 had asserted a firmer dual-device preference; it's been relaxed to match — all four are candidates, everything normalises into ARC's own schema, so no code depends on the decision and it costs nothing to defer.

**Consequences:**
- The brief's exhaustive feature set seeded a large batch of backlog items (preventive screenings + medical calendar, food/pantry/recipe/photo-analyzer model, microbiome + epigenetic-clock lab breadth, exercise-as-measured-data, environment breadth, education module, reporting + export, predictive alerts, vector memory). All are in §1, marked as appetite not sequence.
- **§1 is now explicitly an unordered catalogue.** The owner builds in the order they choose; the doc stopped implying a phase order (the earlier "per CLAUDE.md priority order" framing is gone).

---

## 2026-07-24 — Rules enclose objects, never pages; the quick actions dock is cut

**Decision:** Two changes from the first on-device review of the Porcelain Ledger build.

1. **No horizontal rules between Home sections.** Hairlines are for **card edges** and **row separators inside a list**. Sections are separated by whitespace alone. The `border-b` folio rule under the date eyebrow and the `border-t` rules above the metrics strip and the dock are gone.
2. **Section 6 of `docs/home-screen.md`, the Quick Actions Dock, is removed** — component deleted, not hidden. The Home screen now ends at the metrics strip.

**Reasoning:**
On a real screen, a rule above a short block and a rule below it draw a box around it. The owner's words were "a few weird little boxes… around the date at the top and around the wearables data at the bottom" — three rules, read as three boxes. This is a general lesson, not three one-off fixes: a rule is legitimate when it traces the boundary of one object, and furniture when it slices the page.

The dock failed a different test. Its four buttons were Log, Coach, Mode, Data — and Log, Coach and Data are *tabs*, sitting an inch below in the tab bar. Mode was inert. It was a row of duplicate navigation charging rent at the bottom of the most protected screen in the app (CLAUDE.md §5: "Never let the home screen become a data dump" — a nav dump is the same failure).

**Consequences:**
- `src/components/home/quick-actions.tsx` is deleted. `docs/home-screen.md` §6 is struck through with the reasoning, so the IA doc can't be read later as a spec for rebuilding it.
- **Mode override (Travel/Sick/Social/Manual) no longer exists anywhere in the UI.** It was only ever an inert button. When the override model is real it needs a deliberate home — most likely the hero or a Settings-level day-state control — not a restored dock.
- The metrics strip is now the last element on the screen, with no rule and no heading. A heading was considered and rejected: every cell already carries a caps label, so a caps section header stacks caps on caps.
- Home section rhythm (`mt-5`–`mt-9`) is now the *only* separator between sections. Tightening it has more consequence than it used to.

---

## 2026-07-24 — Visual direction: Porcelain Ledger

> **SUPERSEDED 2026-08-08 by "Visual direction: the Conformed Set" at the top of this file.** Porcelain Ledger shipped and worked for two weeks; the Conformed Set replaces it wholesale. Kept because three of its calls **survive the supersession unchanged** and are still binding: light-mode only (no `dark:` variants, Night Watch as the designed night candidate if one is ever wanted), no shadows/elevation/glow, and the `platformSelect` font-stack gotcha below. The token *names* it introduced also survive — see sub-decision 3 of the new ADR.

**Decision:** ARC's design system is **Porcelain Ledger** — bone-white paper, warm ink, hairline rules, serif headlines, mono data, one deep pine-green accent. Chosen by Matt from six fully-specified candidate directions (archived in `docs/design-directions.md`) after reviewing complete Home + Coach mock-ups. Replaces the original cool-gray + teal theme. Full token set and usage rules: `docs/project-status.md` §3.

**Reasoning:**
The owner wasn't sold on the original colours or vibe. Six deliberately distinct territories were explored in parallel and audited for contrast and distinctness; Porcelain Ledger won because its metaphor — a beautifully printed lab report that happens to be alive — *is* the product: a permanent, trustworthy, decades-durable record of one person's biology. Print conventions (paper, hairlines, serif authority, mono data) age better than app trends.

**Consequences:**
- **Light-mode only.** Paper is the identity; `dark:` variants were removed rather than restyled, `userInterfaceStyle` is pinned to `light`. A future night mode would be the archived Night Watch (B) direction as a second complete theme, not bolted-on variants.
- **Three typographic voices with meaning:** serif speaks (headlines/verdicts), sans talks (body), mono measures (every datum). System fonts only — no font downloads to break in a decade.
- The accent discipline survives the restyle: pine marks the hero, primary actions, the user's chat voice, and the active tab. Nothing else.
- Fonts must be declared as plain CSS stacks in the Tailwind config — NativeWind's `platformSelect` silently drops family names containing spaces (verified against the compiled style registry).

---

## 2026-07-22 — Coach: client → Edge Function, never a client-side key

**Decision:** The Coach's model call lives behind a single service seam (`src/lib/ai/coach-service.ts`). The client never holds a provider API key; the real implementation will be a Supabase Edge Function that holds the key server-side and streams the reply back. Today that seam returns an honest mock with simulated streaming.

**Reasoning:**
An `EXPO_PUBLIC_ANTHROPIC_KEY` would be inlined into every client bundle — a shipped secret (see `.env.example`). Routing through an Edge Function keeps the key server-side and gives one place to run the agent loop, RAG, and tools later. Isolating it behind one function means the entire chat UI — hook, components, streaming contract — is written against the final interface today and does not change when the backend lands.

**Consequences:**
- The chat streams token-by-token now, so the UX that ships today is the UX that ships with the real model.
- `isCoachKeyConfigured` (renamed from `isCoachBackendLive` on 2026-07-25, when the Edge-Function plan was retired for the direct on-device call) is the single flag the UI reads to show the "Preview" affordance.
- Conversations are in-memory until the `ai_conversations` / `ai_messages` migration lands.

---

## 2026-07-22 — The mock Coach is honest, not fake-smart

**Decision:** The placeholder Coach never fabricates data-grounded answers. It replies in-character but transparent — it states that it is a preview not yet connected to the model or the user's data — and the daily brief carries a visible "Preview" badge.

**Reasoning:**
A coach that confidently invents HRV numbers or protocol advice while disconnected from real data would train the user to distrust it exactly when it becomes real. Honesty about its own wiring is on-brand for "calm, precise, evidence-seeking" (docs/ai-coach.md) and avoids demoing fake intelligence.

---

## 2026-07-22 — Project Naming

**Decision:** Name the project **ARC** (Architecture for Resilience & Continuity)

**Reasoning:**  
Short, strong, systemic. Works as both a word and an acronym. Avoids collision with Bryan Johnson’s “Blueprint” while capturing the OS / protocol / long-term resilience nature of the system.

---

## 2026-07-22 — Starting Tech Stack

**Decision:** Begin with Expo + React Native (TypeScript) + Supabase.

**Reasoning:**  
Maximum iteration speed while discovering the correct UX and data model. User already has strong Expo experience. AI coding tools currently perform better on this stack. Clean path to native SwiftUI later once the product is proven.

**Consequences:**  
- Faster earlying of home screen, coach, and core loops  
- Will eventually need a native port decision  
- HealthKit integration via Expo modules + possible custom native code later

---

## 2026-07-22 — Lab Strategy

**Decision:** Use Function Health as the primary comprehensive lab backend. Ingest via PDF download + structured parsing.

**Reasoning:**  
Best current combination of breadth (160+ biomarkers), quality, and accessibility. Avoids building phlebotomy/logistics. PDF parsing is reliable enough in 2026 with strong LLMs.

---

## 2026-07-22 — Home Screen Philosophy

**Decision:** The home screen is sacred and must remain ruthlessly directive. Full data exploration lives elsewhere.

**Reasoning:**  
The primary job of the app is to make the highest-leverage next action obvious. Information density is the enemy of daily execution.

---

## 2026-07-22 — Scoring System

**Decision:** Do not start with a single composite “Don’t Die Score.” Begin with multi-pillar status + clear actions. Revisit biological age / velocity later.

**Reasoning:**  
Composite scores force arbitrary weightings and can demotivate. Better to keep signals separate and let the Coach synthesize.

---

## 2026-07-21 — Enum vs. Text in the Schema

**Decision:** Use a Postgres enum where ARC owns the vocabulary; use `text` where an external system owns it. In practice: enums for `biological_sex`, `biomarker_category`, `data_source`, `protocol_type`, `authorship`, `log_entry_type`, `log_entry_status`, `wearable_device`; plain `text` for `wearable_data.metric_type`.

**Reasoning:**  
Enums give typo protection and generate exact string unions in `src/types/database.ts`, which is worth a migration when we control the list. `metric_type` is the exception: Oura, WHOOP, Ultrahuman and Terra add metrics on their schedule, and an enum there would mean a migration every time a vendor ships a new field.

**Consequences:**  
- Adding an enum value is a one-line migration (`alter type ... add value`), never a data rewrite.
- `metric_type` is guarded by a `^[a-z0-9_]+$` check constraint instead of the type system, so the normalisation layer must own that vocabulary.

---

## 2026-07-21 — `user_id` on Child Tables + Composite Foreign Keys

**Decision:** Carry `user_id` on `log_entries` and `protocol_versions` even though the spec derives ownership through the parent. Enforce consistency with composite foreign keys — `(daily_log_id, user_id) → daily_logs(id, user_id)` and `(protocol_id, user_id) → protocols(id, user_id)` — backed by `unique (id, user_id)` on the parents. Same pattern for `lab_results → lab_reports`.

**Reasoning:**  
`docs/data-model.md` asks for “user_id on everything.” Denormalising it lets every RLS policy be a flat `auth.uid() = user_id` rather than an `EXISTS` subquery against the parent, which is materially faster per row. The composite FK is what makes the denormalised column trustworthy: it is structurally impossible to attach a row to another user’s parent. Verified by test.

**Consequences:**  
- Parent tables carry a redundant `unique (id, user_id)` index to serve as the FK target.
- Writers must set `user_id` explicitly on child inserts.

---

## 2026-07-21 — Delete Semantics

**Decision:** Deleting a protocol sets `log_entries.protocol_id` to NULL rather than cascading. Deleting a lab report cascades to the `lab_results` parsed out of it. Deleting a daily log cascades to its entries.

**Reasoning:**  
Execution history is the record of what actually happened and must survive protocol churn — losing a year of adherence data because a supplement stack was retired would be unacceptable. Parsed lab results, by contrast, are derived data: they can be regenerated from the stored PDF, so they follow their report. Manually entered results have `report_id` NULL and are untouched.

---

## 2026-07-21 — Protocol Versions Are Immutable

**Decision:** `protocol_versions` has `created_at` but deliberately no `updated_at` and no update path. Changing a protocol means inserting a new version and moving `protocols.current_version_id`.

**Reasoning:**  
“Protocols are versioned and treatable like code” (CLAUDE.md §2). A version you can edit in place is not a version. This also keeps n-of-1 experiments honest: an experiment can reference the exact version it ran against.

---

## 2026-07-21 — RLS Policy Shape

**Decision:** One `FOR ALL` policy per owned table, with `auth.uid()` wrapped in a scalar subquery: `using ((select auth.uid()) = user_id)`. `biomarkers` is global reference data with a read-only policy for authenticated users and no write policy at all.

**Reasoning:**  
The predicate is identical across select/insert/update/delete, so four separate policies would be four copies of one line. Wrapping `auth.uid()` in a subquery lets Postgres evaluate it once per statement as an InitPlan rather than once per row — the documented Supabase performance pattern. Biomarker rows are seeded by the service role, which bypasses RLS, so no write policy is needed or wanted.
