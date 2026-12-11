/**
 * The Calendar switch in Settings › Coach (2026-10-21, docs/decisions.md
 * "Calendar context to the model"): whether the Coach may see the next 7 days
 * of the phone's calendar events.
 *
 * **Off** unless he turned it on (`=== true`, the caffeine cut-off's reading:
 * a new category of personal data reaching the model is his choice, never a
 * default). One boolean in the preferences blob, so no migration.
 *
 * Beside it, since round 4 (K1, 2026-12-11), the ids of the calendars he chose
 * (absent = every calendar).
 *
 * These are the ONLY calendar-related things ARC ever writes to the database. The
 * events themselves are read fresh from iOS and held in memory for a few
 * minutes (src/lib/calendar/context.ts); no row, cache table or log line ever
 * holds a title, a time or a place.
 */
import type { Database } from '../database';
import { getOrCreateUser } from './user';

const PREF_KEY = 'calendar';

function parsePreferences(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // a corrupt blob reads as defaults
  }
  return {};
}

/** Whether the Coach may read the calendar. */
export function getCalendarContextOn(db: Database): boolean {
  const section = parsePreferences(getOrCreateUser(db).preferences)[PREF_KEY];
  return (
    !!section &&
    typeof section === 'object' &&
    !Array.isArray(section) &&
    (section as Record<string, unknown>).coachSees === true
  );
}

function sectionOf(preferences: Record<string, unknown>): Record<string, unknown> {
  const section = preferences[PREF_KEY];
  return section && typeof section === 'object' && !Array.isArray(section)
    ? { ...(section as Record<string, unknown>) }
    : {};
}

function writeSection(db: Database, patch: Record<string, unknown>): void {
  const user = getOrCreateUser(db);
  const preferences = parsePreferences(user.preferences);
  const section = { ...sectionOf(preferences), ...patch };
  for (const key of Object.keys(section)) if (section[key] === undefined) delete section[key];
  preferences[PREF_KEY] = section;
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(preferences), user.id]);
}

/**
 * Write the switch, preserving every other preference (the calendar choice
 * included, so turning it off and on again keeps it); returns what is stored.
 */
export function setCalendarContextOn(db: Database, on: boolean): boolean {
  writeSection(db, { coachSees: on === true });
  return on === true;
}

/**
 * Which calendars the Coach may see (round 4 K1, 2026-12-11): the ids he chose
 * in Settings › Coach › Calendar, or **null for every calendar**, the default.
 * Stored beside the switch as `preferences.calendar.calendars`. An empty list
 * is a real answer (none), though the picker never lets the last one go; a
 * malformed value reads as the default.
 */
export function getCalendarChoice(db: Database): string[] | null {
  const raw = sectionOf(parsePreferences(getOrCreateUser(db).preferences)).calendars;
  if (!Array.isArray(raw) || !raw.every((id) => typeof id === 'string')) return null;
  return [...new Set(raw as string[])];
}

/** Store the choice (null = every calendar); returns what is stored. */
export function setCalendarChoice(db: Database, ids: readonly string[] | null): string[] | null {
  const next = ids === null ? null : [...new Set(ids)];
  writeSection(db, { calendars: next ?? undefined });
  return next;
}
