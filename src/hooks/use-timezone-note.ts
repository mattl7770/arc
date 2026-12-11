import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { timezoneHomeLine } from '@/lib/db/repositories/day-meta';

/**
 * Home's timezone line (D4) — *"Timezone changed (UTC−8 → UTC+1). Today is 15
 * hours long."* — or `null`, which is what it returns on every day but one.
 *
 * Same shape as use-statuses / use-readiness: a synchronous first read in the
 * useState initializer (op-sqlite is sync) and a re-read on focus, and since
 * round 4 (T1, Home follows the phone at once) on foreground as well. A landing
 * while ARC is resident and already on Home does not move focus, so focus alone
 * left the line missing until he changed tabs.
 *
 * The foreground re-read waits one tick: React runs a child's effects before
 * its parent's, so this listener is registered ahead of the observer's in
 * app/_layout.tsx and would otherwise read before the row is written.
 *
 * Fails to `null` rather than throwing. A line about the calendar is the least
 * important thing on this screen, and Home is the screen that must always
 * render.
 */
function read(): string | null {
  try {
    return timezoneHomeLine(getDb(), todayISODate());
  } catch {
    return null;
  }
}

export function useTimezoneNote(): string | null {
  const [line, setLine] = useState<string | null>(read);
  const reload = useCallback(() => setLine(read()), []);
  useFocusEffect(reload);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(reload, 0);
    });
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      sub.remove();
    };
  }, [reload]);
  return line;
}
