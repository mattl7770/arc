import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { dayParts, nextDayRollover, todayISODate, type DayParts } from '@/lib/db/date';

/**
 * Slack added to the rollover timer, so it fires just PAST the boundary rather
 * than on it: a timer that wakes a few milliseconds early would re-read the day
 * that is ending and then wait a whole day for the next one.
 */
const ROLLOVER_SLACK_MS = 1_000;

/**
 * Today — the LOGICAL day — as printable parts, for a header that names it.
 *
 * The day is `todayISODate()`, the same one the mission, the log and every
 * write use, so under the "Day starts at" boundary the label at 00:30 still
 * names the day the user is living in rather than the calendar's next one.
 *
 * A bare `todayISODate()` in render would be right only as of the last
 * incidental render — a tab left idle across the boundary would keep the old
 * day — so this is state, refreshed when the day can actually change:
 *
 *  - at the next boundary ({@link nextDayRollover}), re-armed each time;
 *  - when the app returns to the foreground — which also covers a background
 *    span that swallowed the timer, and a timezone change, since the boundary
 *    moves with the zone;
 *  - when the screen regains focus — which is how a change to "Day starts at"
 *    in Settings reaches the header on the way back.
 *
 * **It follows the phone, in both directions** (owner, round 4 T1). This used
 * to be forward-only, so after a westbound flight (Auckland to Los Angeles) the
 * header kept naming the Auckland date until Los Angeles caught up, while Eat,
 * which reads `todayISODate()` fresh, had already moved back a day. The mission
 * under it follows the phone the same way (use-today-mission.ts), so the two
 * still agree. The persisted run-once cursors (the Coach pass, the weekly
 * review, the backup throttle) keep `forwardCursor`: they answer "has this
 * already run", not "what day is it".
 */
export function useLogicalToday(): DayParts {
  const [date, setDate] = useState(() => todayISODate());

  const refresh = useCallback(() => {
    setDate(todayISODate());
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      if (timer !== undefined) clearTimeout(timer);
      const now = new Date();
      timer = setTimeout(
        () => {
          refresh();
          arm();
        },
        Math.max(0, nextDayRollover(now).getTime() - now.getTime()) + ROLLOVER_SLACK_MS
      );
    };
    arm();

    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      refresh();
      // Re-armed, not just re-read: the pending timer was computed in the zone
      // and under the boundary of when it was set.
      arm();
    });

    return () => {
      if (timer !== undefined) clearTimeout(timer);
      sub.remove();
    };
  }, [refresh]);

  useFocusEffect(refresh);

  return useMemo(() => dayParts(date), [date]);
}
