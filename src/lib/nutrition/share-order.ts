/**
 * A delivery order shared into ARC (round 4, L9; the owner: "share an order —
 * screenshot, confirmation text, receipt — to ARC from the share sheet ->
 * meal estimate, restaurant looked up").
 *
 * Until round 4 every share went to recipe import. A share now lands on a small
 * chooser (app/share-choose.tsx): Food order or Recipe. These are its pure
 * parts, pinned by db/recipe-import.test.mjs:
 *
 * - {@link looksLikeFoodOrder}: which button the chooser offers FIRST. A hint,
 *   never a decision: both buttons are always there, and he taps one.
 * - {@link orderDescription} / {@link ORDER_PHOTO_CONTEXT}: the words the meal
 *   estimate runs with, so the model treats the share as an order and looks
 *   the restaurant up (the estimator's own rule since L1: a named restaurant,
 *   chain or brand MUST be searched before it is priced).
 */
import type { RecipeImportShare } from '@/lib/recipes/share-payload';

/** Words an order confirmation or receipt carries and a recipe rarely does. */
const ORDER_WORDS =
  /\b(order(ed)?|delivery|delivered|receipt|subtotal|total|uber ?eats|doordash|grubhub|deliveroo|menulog|postmates|instacart|courier|pickup|pick-up|tip)\b/i;

/**
 * Whether a share reads like a food order, to put Food order first. Text is
 * read for order words; a link is an order link when its host is a delivery
 * service's; a photo or a video says nothing either way (false: recipe import
 * stays first, as it always was).
 */
export function looksLikeFoodOrder(share: RecipeImportShare | null): boolean {
  if (!share) return false;
  if (share.kind === 'text') return ORDER_WORDS.test(share.text);
  if (share.kind === 'url') {
    return /(ubereats|doordash|grubhub|deliveroo|menulog|postmates|instacart)\./i.test(share.url);
  }
  return false;
}

/** A pasted order runs to a few hundred characters; a receipt dump is capped. */
export const ORDER_TEXT_MAX = 2000;

/** The words a shared order's TEXT (or link) is estimated from. */
export function orderDescription(text: string): string {
  const body = text.replace(/\s+/g, ' ').trim().slice(0, ORDER_TEXT_MAX);
  return `A food delivery order I shared. Look up the restaurant and price each item from its published menu: ${body}`;
}

/** The context a shared order SCREENSHOT is estimated with. */
export const ORDER_PHOTO_CONTEXT =
  'This is a screenshot of a food delivery order or receipt, not a photo of the food. Look up the restaurant and price each item from its published menu.';
