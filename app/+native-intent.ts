import { isQuickLink, requestQuickLaunch } from '@/lib/log/quick-launch';

/**
 * Native-intent redirect (expo-router): a share delivered by expo-sharing's
 * experimental share-INTO-app extension wakes the app with an `expo-sharing`
 * deep link. Route it to the share chooser (app/share-choose.tsx, round 4 L9):
 * Food order goes to the meal estimate, Recipe to the import screen, and
 * whichever he picks consumes the payloads (src/lib/recipes/incoming-share.ts).
 * Every other system path passes through
 * untouched — except one.
 *
 * `arc://quick` (item 63, the quick-log box) is NOT navigated here. It is
 * queued behind the app lock (src/lib/log/quick-launch.ts) and null is
 * returned, which expo-router documents as "no redirection occurs and the app
 * stays on the current path" — routing it on arrival would land a cold, locked
 * start on expo-router's own `__root` stack (src/lib/notifications/taps.ts).
 *
 * `arc://log/screen-time?…` (a Shortcut's screen-time link) went to a screen
 * that was removed with screen time (round 4 K2, docs/screen-time.md). An old
 * automation that still opens it gets null too: the app opens where it was and
 * nothing is written, rather than a not-found screen.
 *
 * Pinned in db/recipe-import.test.mjs and db/log.test.mjs.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string | null {
  if (isQuickLink(path)) {
    requestQuickLaunch();
    return null;
  }
  if (/(^|\/)log\/screen-time(\?|$)/.test(path.replace(/^[a-z]+:\/\//i, '/'))) return null;
  // Round 4, L9: a share is a food order or a recipe, and he says which.
  return path.includes('expo-sharing') ? '/share-choose' : path;
}
