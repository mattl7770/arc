/**
 * The app-wide "data changed" event (round 4, F2).
 *
 * Several writers run in the FOREGROUND with no screen of their own: the Apple
 * Health sync, the Garmin sync, the offline estimate queue's drain and the
 * encrypted backup, all started from app/_layout.tsx. A screen that is already
 * open when one of them lands never loses focus, so `useFocusEffect` alone
 * left it reading what was there before: a meal estimated offline stayed
 * "pending" on the Eat tab until he left the tab and came back.
 *
 * This is the smallest thing that closes that: a writer says *something
 * changed* and names itself, and every open screen that cares re-reads. It
 * carries no payload on purpose. Every reader re-reads synchronously from
 * SQLite (op-sqlite is synchronous and the reads are indexed), so "what
 * changed" would only be a second copy of the database for a reader to trust
 * instead of the first.
 *
 * Pure and free of react-native, so the headless suites can import it (the
 * estimate queue, which fires it, runs in db/nutrition-v2.test.mjs). The React
 * half is src/hooks/use-live-reload.ts.
 */

/** Who wrote. For logs and tests; no reader branches on it. */
export type DataChangeSource = 'health' | 'garmin' | 'estimate-queue' | 'backup';

type Listener = (source: DataChangeSource) => void;
const listeners = new Set<Listener>();

/** Listen for foreground writes; returns the unsubscribe. */
export function subscribeDataChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Tell every open screen to re-read. Never throws: a listener that fails is a
 * screen that re-reads on its next focus instead, and a writer that has
 * already written must not be failed by a reader.
 */
export function emitDataChanged(source: DataChangeSource): void {
  for (const listener of [...listeners]) {
    try {
      listener(source);
    } catch (error) {
      console.warn('[data-changed] a listener failed', error);
    }
  }
}
