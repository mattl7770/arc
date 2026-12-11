/**
 * Which day a food write lands on (round 4, E4).
 *
 * The Eat tab became a day view: ‹ Today › arrows step back through past days,
 * and every way of logging from it (Photo, Describe, the Log sheet's rows,
 * a template, a recipe) writes to the day in view. The day travels to those
 * screens as a `date` route param; this file is how each one reads it back.
 *
 * Three rules, all here so the screens cannot drift:
 *
 * - **Never the future.** A param past the logical today, or one that is not a
 *   `YYYY-MM-DD` at all, reads as today. The arrows stop at today too
 *   (`DayPicker` with `latest: today`), so this is the backstop.
 * - **Today writes the clock; a past day writes no time.** A meal logged now
 *   for today was eaten about now. A meal logged now for Tuesday was not eaten
 *   at this clock time on Tuesday, and stamping one would invent a fact; an
 *   untimed meal sorts last on its day and its time is one field away on the
 *   meal screen.
 * - **No param means today**, so every caller outside the Eat tab (the Coach,
 *   the quick-log box, a recipe opened from the book) behaves exactly as before.
 *
 * Pure: `today` and `now` are passed in by the screens (`todayISODate()`).
 */
import { clockFromISO } from '@/lib/db/date';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The day a write lands on: the param when it names today or a past day,
 *  else today. */
export function logDayFromParam(param: unknown, today: string): string {
  const raw = Array.isArray(param) ? param[0] : param;
  if (typeof raw !== 'string' || !ISO_DATE.test(raw)) return today;
  return raw > today ? today : raw;
}

/** The meal's time: the clock for today, none for a past day. */
export function logTimeFor(date: string, today: string, now: Date): string | null {
  return date === today ? clockFromISO(now.toISOString()) : null;
}

/** The params to carry a day to a logging screen: nothing for today, so a
 *  route opened on today is the same route it always was. */
export function logDayParams(date: string, today: string): { date?: string } {
  return date === today ? {} : { date };
}
