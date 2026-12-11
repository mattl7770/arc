/**
 * The one open Undo in food logging (owner, device, 2026-09-23: *"undo for
 * removing a food"*) — held in a module, not in a screen's state.
 *
 * ## Why a module
 *
 * Deleting a whole meal happens on the meal screen, which then closes: the
 * Undo has to be offered on the day list it returns to, and a pushed route
 * cannot reach another screen's component state. This is the listener-set
 * idiom `snooze-store.ts` uses for the same reason. Pure state and listeners —
 * no database, no native, no UI; what an Undo DOES arrives as closures, built
 * over the repository's own functions (src/lib/nutrition/undo-offers.ts).
 *
 * ## The window
 *
 * **Eight seconds** ({@link UNDO_WINDOW_MS}; owner, round 4 U1, 2026-12-11:
 * *"every Undo fades after 8 seconds, with a thin shrinking line"*). Until then
 * there was no timer at all, on the reading that an affordance you have to
 * race is worse than one that waits; on the phone a standing Undo row read as
 * clutter that never left. The offer is stamped with `expiresAt` when it is
 * offered and closes itself then (settled, like any close), and the row draws
 * the time left as a thin line shrinking to nothing
 * (src/components/ui/undo-countdown.tsx). A refused Undo gets a fresh eight
 * seconds, so its sentence can be read. The one Undo that does not fade is the
 * Coach's saved-at-once line, which never enters this slot (U2,
 * src/components/coach/saved-at-once-line.tsx).
 *
 * The next removal or combine still replaces the offer (settling the one
 * before it), and **the offer still closes when the screen showing it is left.**
 * The day list closes a list offer when it loses focus; the meal screen closes
 * an item offer when it does. Two reasons, both about what an Undo would
 * otherwise put back:
 *
 * - An item put back after a detour through the meal's other editors, or a
 *   revision, lands beside whatever replaced it — a meal nobody logged.
 * - A deleted meal's photo files are held on disk until the offer closes
 *   (src/lib/media/held-files.ts); an offer that outlived the visit would keep
 *   them for an Undo nobody is looking at.
 *
 * Only one offer exists at a time, which is what makes "Undo" unambiguous: it
 * always means the last thing removed.
 *
 * ## Beyond food logging (2026-09-25)
 *
 * Two more removals share the slot rather than growing a second one: a catalog
 * food deleted on Add food (`on: 'catalog'`, offered by undo-offers.ts) and a
 * capture deleted from the Log tab's record (`on: 'log'`, offered by
 * src/lib/log/capture-undo.ts). Both follow the same window — replaced by the
 * next removal, closed when their screen is left — and one slot keeps "Undo"
 * meaning the last thing removed anywhere. Neither holds files, so neither has
 * anything to settle.
 *
 * ## An Undo that cannot be done says so
 *
 * The repository refuses a put-back when the record moved in the meantime (a
 * revision drained on return to the foreground, a combined meal edited since).
 * A row that simply vanished on the tap would leave the owner unable to tell
 * whether it did anything, so the offer stays in its slot, REFUSED: the row
 * reads its `refusal` sentence and has no button, until the screen is left or
 * the next removal replaces it.
 */

import { fmtInt } from './format';

/** Where an offer is drawn. */
export type UndoScope =
  /** A day's meal list — the Eat tab (today), or that day in history. A
   *  deleted meal and a combine are offered here, under the day they belong
   *  to and no other. */
  | { on: 'list'; date: string }
  /** One meal's own screen — an item removed from it. */
  | { on: 'meal'; mealId: string }
  /** Add food, the catalog's screen — a catalog food deleted there
   *  (2026-09-25). One catalog, so no key. */
  | { on: 'catalog' }
  /** The Log tab's record of one day — a capture deleted from it (2026-09-25).
   *  Keyed by the logical day, like a meal list. */
  | { on: 'log'; date: string }
  /** A Training row a finished session ticked (item 70, 2026-10-21) — drawn
   *  on the two screens a logger returns to, Home and the Train hub. Keyed by
   *  the row's day, which is always today's. */
  | { on: 'training'; date: string };

export type UndoOffer = {
  scope: UndoScope;
  /** Ionicons glyph for the row — the thing acted on, as the water row draws
   *  a drop. The last six are the Log tab's: each capture's own glyph, the
   *  one its door tile or its row already draws. */
  icon:
    | 'restaurant-outline'
    | 'git-merge-outline'
    | 'water-outline'
    | 'scale-outline'
    | 'medkit-outline'
    | 'thermometer-outline'
    | 'pulse-outline'
    | 'reader-outline'
    /** The live logger's deleted set (round 3, 2026-10-21), which holds its
     *  Undo in the screen's own state (src/lib/exercise/set-hints.ts) — and
     *  the Training row a finished session ticked, which does enter this slot
     *  (src/lib/exercise/training-tick-offer.ts). */
    | 'barbell-outline';
  /** What was done, as the row says it: "Removed Greek yogurt". */
  said: string;
  /** The measured half, set in mono after it — "150 kcal" — or null. */
  figure: string | null;
  /** The whole instruction VoiceOver reads for the button. */
  spoken: string;
  /** What the row says instead once the Undo was tried and could not be done:
   *  "Could not put Greek yogurt back — the meal has changed since." */
  refusal: string;
  /** Put it back. Throwing means it could not be — the offer is settled. */
  undo: () => void;
  /** The window closed without an Undo: finish the removal (a meal's files). */
  settle: () => void;
  /** Set once the Undo was tried and refused; the row then reads `refusal`
   *  and offers nothing. Never set by a caller. */
  refused?: true;
  /** When the offer closes on its own (epoch ms). Stamped by `offerUndo`;
   *  never set by a caller. */
  expiresAt?: number;
};

/** What an Undo row draws — the words of an offer, without its scope or its
 *  closures. A logged removal's offer is one; so is the estimate review's
 *  draft removal (src/lib/nutrition/review-undo.ts), which lives in the
 *  screen's own state and never in this slot. */
export type UndoWords = Pick<UndoOffer, 'icon' | 'said' | 'figure' | 'spoken'> &
  Partial<Pick<UndoOffer, 'refusal' | 'refused' | 'expiresAt'>>;

/** How long every Undo stands before it fades (round 4 U1). */
export const UNDO_WINDOW_MS = 8_000;

/** The clock the slot's window runs on — injectable so the suites need not wait. */
export type UndoClock = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

const SYSTEM_CLOCK: UndoClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const handle = setTimeout(fn, ms);
    // Under node a pending window must not hold the process open.
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

let clock: UndoClock = SYSTEM_CLOCK;

/** Swap the clock (tests), or restore the system one with null. */
export function setUndoClock(next: UndoClock | null): void {
  clock = next ?? SYSTEM_CLOCK;
}

/**
 * The words for one food removed — "Removed Greek yogurt · 150 kcal", and
 * "Undo removing Greek yogurt" for VoiceOver. One function, so a logged item's
 * × on the meal screen and a draft row's × on the estimate review say it the
 * same way, word for word.
 */
export function removalWords(
  name: string,
  kcal: unknown
): Pick<UndoOffer, 'icon' | 'said' | 'figure' | 'spoken'> {
  return {
    icon: 'restaurant-outline',
    said: `Removed ${name}`,
    figure: typeof kcal === 'number' ? `${fmtInt(kcal)} kcal` : null,
    spoken: `Undo removing ${name}`,
  };
}

type Listener = () => void;

let current: UndoOffer | null = null;
let timer: unknown = null;
const listeners = new Set<Listener>();
const nothing = (): void => {};

function disarm(): void {
  if (timer !== null) clock.clearTimeout(timer);
  timer = null;
}

/** Stamp the offer's window and start it; the slot closes it when it runs out. */
function armed(offer: UndoOffer): UndoOffer {
  disarm();
  const stamped: UndoOffer = { ...offer, expiresAt: clock.now() + UNDO_WINDOW_MS };
  timer = clock.setTimeout(() => {
    timer = null;
    if (current === stamped) closeUndo();
  }, UNDO_WINDOW_MS);
  return stamped;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function settleQuietly(offer: UndoOffer | null): void {
  if (!offer) return;
  try {
    offer.settle();
  } catch (error) {
    // A settle is disk housekeeping; the sweep's orphan pass is its backstop.
    console.warn('[undo] settle failed', error);
  }
}

/** Re-render hook for anything drawing the offer; returns unsubscribe. */
export function subscribeUndo(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The open offer, or null. The same reference until it changes. */
export function currentUndo(): UndoOffer | null {
  return current;
}

/** Offer an Undo for what was just done — settling the one before it. */
export function offerUndo(offer: UndoOffer): void {
  const previous = current;
  current = armed(offer);
  settleQuietly(previous);
  emit();
}

/** Close the open offer without undoing it — when `match` accepts its scope,
 *  or unconditionally when no `match` is given. */
export function closeUndo(match?: (scope: UndoScope) => boolean): void {
  if (!current || (match && !match(current.scope))) return;
  const closing = current;
  current = null;
  disarm();
  settleQuietly(closing);
  emit();
}

/**
 * Take the Undo. True when it was put back; false when there was nothing to
 * undo, or it could not be done. A refused Undo is finished (settled), so
 * nothing is left held for a restore that will never happen — and it stays in
 * the slot, refused, so the row can say it could not.
 */
export function runUndo(): boolean {
  const offer = current;
  if (!offer || offer.refused) return false;
  try {
    offer.undo();
    current = null;
    disarm();
    emit();
    return true;
  } catch (error) {
    console.warn('[undo] could not put it back', error);
    settleQuietly(offer);
    current = armed({ ...offer, refused: true, undo: nothing, settle: nothing });
    emit();
    return false;
  }
}

/**
 * The offer a screen draws, or null: a list draws the offers for ITS day, a
 * meal screen the offers for ITS meal. `key` is the day (`YYYY-MM-DD`) for a
 * list, the meal's id for a meal screen. History keeps one screen across its
 * days, so without the day a meal deleted from Tuesday would be offered under
 * Wednesday, and its Undo would appear to do nothing. The Log tab is keyed by
 * its day the same way; Add food draws every catalog offer, and its key is
 * ignored.
 */
export function offerDrawnOn(
  offer: UndoOffer | null,
  on: UndoScope['on'],
  key: string
): UndoOffer | null {
  if (!offer) return null;
  const { scope } = offer;
  if (scope.on !== on) return null;
  switch (scope.on) {
    case 'list':
    case 'log':
    case 'training':
      return scope.date === key ? offer : null;
    case 'meal':
      return scope.mealId === key ? offer : null;
    case 'catalog':
      return offer;
  }
}

/** Scope matchers, so a screen asks one question the same way everywhere. */
export const onList = (scope: UndoScope): boolean => scope.on === 'list';
export const onMeal = (scope: UndoScope): boolean => scope.on === 'meal';
