import { useFocusEffect } from 'expo-router';
import { useEffect } from 'react';
import { AppState } from 'react-native';

import { subscribeDataChanged } from '@/lib/events/data-changed';

/**
 * Re-read a screen whenever what it shows may have moved (round 4, F2):
 *
 *   - on focus, as every tab already did (`useFocusEffect`);
 *   - on a return to the FOREGROUND, which is not a focus change: a tab left
 *     open overnight came back showing yesterday until he switched tabs;
 *   - on the app-wide data-changed event (src/lib/events/data-changed.ts), which
 *     the foreground writers in app/_layout.tsx fire: a Health or Garmin sync
 *     landing, a queued estimate draining, a backup finishing.
 *
 * `reload` must be stable (a `useCallback`); every caller's already is. The
 * reads behind it are synchronous and indexed, so re-reading a tab that is not
 * in front costs a few queries and buys a tab that is right when he turns to it.
 */
export function useLiveReload(reload: () => void): void {
  useFocusEffect(reload);
  useEffect(() => {
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') reload();
    });
    const unsubscribe = subscribeDataChanged(() => reload());
    return () => {
      appState.remove();
      unsubscribe();
    };
  }, [reload]);
}
