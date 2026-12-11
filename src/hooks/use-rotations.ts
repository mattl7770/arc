import { useMemo } from 'react';

import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { rotationsToday, type RotationToday } from '@/lib/db/repositories/rotations';

/**
 * Today's rotations (round 4), re-read whenever the mission's items change —
 * a pick re-derives the day, which hands the mission new rows, so the two
 * never disagree within a render. A read that throws reads as none: a
 * rotation line is never worth breaking Home for.
 */
export function useRotationsToday(items: readonly unknown[]): RotationToday[] {
  return useMemo(() => {
    void items; // the trigger: a new array means the day was re-read
    try {
      return rotationsToday(getDb(), todayISODate());
    } catch {
      return [];
    }
  }, [items]);
}
