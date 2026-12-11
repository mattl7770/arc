-- ============================================================================
-- ARC 0071 — coach_nudges.about: what a nudge is about, so it can be settled
--
-- Round 4, item C4 (owner, 2026-12-11): *"Each nudge names what it is about
-- (workout / meal / protocol row) and is cancelled when that is done."*
--
-- 0064 left this open on purpose (docs/ai-coach.md › Coach notifications,
-- decision 4): the pass had no stable handle for a mission row, and a link
-- guessed from a title would be code guessing. The smart-day block (0067) now
-- gives every pass tags it can name (m1 a row, w1 a saved workout, r1 a
-- reminder), so a NUDGE line can carry `ABOUT <tag>` or `ABOUT <kind>` and code
-- resolves it to a stable target here. Whether the thing is DONE is a fact
-- (a meal row exists, the row is ticked), not a judgment, so code settles it:
-- a pending nudge whose target is done is cancelled before it buzzes
-- (src/lib/db/repositories/coach-nudges.ts `settleNudges`).
--
-- ── THE VALUES ──
--
--   NULL                 about nothing code can settle (every row before 0071)
--   'workout'            any session logged on the nudge's day after it was planned
--   'meal'               any meal logged on that day after it was planned
--   'weight'             a weigh-in on that day after it was planned
--   'water'              water logged on that day after it was planned
--   'routine:<id>'       a session of that saved workout on that day
--   'item:<id>'          that protocol item's mission row on that day, ticked
--                        or skipped (stable across days, so a nudge for
--                        tomorrow can name the item it will be about)
--   'row:<id>'           that mission row (a one-off with no protocol item),
--                        ticked, skipped or deleted
--   'reminder:<id>'      that reminder, completed or turned off
--
-- The ids are not foreign keys: a target that disappears settles the nudge
-- (or, for an item, simply never comes due), and the nudge row itself must
-- outlive whatever it was about, like the rest of its history.
--
-- Conventions per CLAUDE.md §9: enum vocabulary as text + CHECK; the prefixed
-- forms are shape-checked with GLOB. Numbered 0071 by reservation for round 4;
-- the merger renumbers if needed (forward-only runner).
-- ============================================================================

ALTER TABLE coach_nudges ADD COLUMN about text CHECK (
  about IS NULL
  OR about IN ('workout', 'meal', 'weight', 'water')
  OR about GLOB 'routine:?*'
  OR about GLOB 'item:?*'
  OR about GLOB 'row:?*'
  OR about GLOB 'reminder:?*'
);
