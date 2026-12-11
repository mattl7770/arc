-- ============================================================================
-- ARC 0073 — meals.name_typed: whether the owner typed this meal's name
--
-- Round 4, L6 (owner, 2026-12-11): "adding a food should rename the meal".
-- A meal's name is now rewritten whenever its contents change (an add, a scan
-- session, a combine): by the model when a model call is already running for
-- that change, else by a local rule over the items ("Burger, fries & shake",
-- "Protein bar + 2 more"; src/lib/nutrition/meal-name.ts). The one exception
-- is the point of this column: A NAME HE TYPED IS NEVER TOUCHED.
--
--   1  he typed it, or chose it: the manual form's Meal field, a rename on the
--      meal screen, the scanner's Meal name field, a name typed for a combine,
--      a saved meal's or a recipe's own name
--   0  the app or the model made it up: an estimate's title, the first
--      product's name, a day part, a placeholder
--
-- Existing rows take 0: which of them he typed is not recorded anywhere, and
-- the rule only ever runs when he next changes what a meal holds — at which
-- point the name is visibly rewritten on the screen he is looking at, and the
-- rename field is one tap away (and then sets 1 for good).
--
-- No index: nothing filters on it. Read only by refreshMealName
-- (src/lib/db/repositories/nutrition.ts).
-- ============================================================================

ALTER TABLE meals ADD COLUMN name_typed integer NOT NULL DEFAULT 0
  CHECK (name_typed IN (0, 1));
