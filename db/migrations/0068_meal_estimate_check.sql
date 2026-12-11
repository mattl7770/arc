-- ============================================================================
-- 0068 — a meal the offline queue filled in waits for him to check it
-- (round 4, L7).
--
-- The owner's decision: *"Offline-queued meal lands on its own with a 'check'
-- mark until opened; any question the estimator would have asked waits on the
-- meal."* The drain already APPLIES a queued estimate (estimate-queue.ts §2),
-- but it threw away the clarifying questions the model returned, and nothing
-- told him a meal had filled itself in while he was not looking.
--
-- One nullable column on `meals`, as the brief prefers over a new table:
--
--   estimate_check  NULL on every ordinary meal. Set by the drain when a
--                   queued estimate lands: JSON `{"seen": false, "questions":
--                   [...]}` — the questions in the estimator's own shape
--                   (EstimateQuestion, src/lib/nutrition/estimate.ts).
--                   `seen` false draws the check mark on the meal's row;
--                   opening the meal sets it true. The questions stay until
--                   he answers them (the Adjust screen) or dismisses them,
--                   and then the column goes back to NULL.
--
-- JSON text guarded by json_valid, per CLAUDE.md §9. A combine deletes the
-- absorbed rows and the column goes with them; the kept meal keeps its own.
-- Forward-only; head was 0067. Run `npm run db:bundle` after this file changes.
-- ============================================================================

ALTER TABLE meals ADD COLUMN estimate_check text
  CHECK (estimate_check IS NULL OR json_valid(estimate_check));
