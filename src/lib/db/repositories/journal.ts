/**
 * The Journal (round 4, C9, 2026-12-11): the day notes, read across days.
 *
 * NOT a new kind of record. A journal entry IS a Log-tab note: written by
 * `logNote` (a `log_entries` row of type `note`, marked `adhoc`), listed by the
 * Log feed on its day, corrected and removed through the same capture paths,
 * and read by the Coach wherever it reads notes (the `captures` domain, the
 * history search, the RAG day corpus). That is the owner's decision in one
 * line: "the Coach reads it as it reads notes". A separate table would have
 * needed a second read path for every one of those, and would have split one
 * kind of writing into two places.
 *
 * What this module adds is the one read the app never had: every note, newest
 * day first, so a screen can show them as a journal rather than one day at a
 * time.
 */
import type { Database } from '../database';
import { clockFromISO } from '../date';
import { logNote } from './logs';

export type JournalEntry = {
  /** The `log_entries` id — the Log feed's id for the same row. */
  id: string;
  /** The logical day the note belongs to (`daily_logs.date`). */
  date: string;
  /** HH:MM, when it was written (local clock), as the Log tab prints it. */
  time: string;
  text: string;
};

export type JournalDay = { date: string; entries: JournalEntry[] };

/** How many notes the screen reads at once. A journal is read recent-first. */
export const JOURNAL_PAGE = 200;

/** Every note, newest day first and newest first within a day. */
export function listJournal(db: Database, limit: number = JOURNAL_PAGE): JournalEntry[] {
  return db
    .all<{ id: string; date: string; title: string; created_at: string }>(
      `SELECT le.id, dl.date, le.title, le.created_at
         FROM log_entries le
         JOIN daily_logs dl ON dl.id = le.daily_log_id
        WHERE le.type = 'note' AND json_extract(le.value, '$.adhoc') = 1
        ORDER BY dl.date DESC, le.created_at DESC, le.rowid DESC
        LIMIT ?`,
      [limit]
    )
    .map((r) => ({ id: r.id, date: r.date, time: clockFromISO(r.created_at), text: r.title }));
}

/** The same notes, grouped by day (input order kept). Pure. */
export function groupJournal(entries: readonly JournalEntry[]): JournalDay[] {
  const days: JournalDay[] = [];
  for (const entry of entries) {
    const last = days[days.length - 1];
    if (last && last.date === entry.date) last.entries.push(entry);
    else days.push({ date: entry.date, entries: [entry] });
  }
  return days;
}

/**
 * Write one entry for `date` — `logNote`, so it is a note like any other.
 * Blank text writes nothing and returns null. Line breaks are kept: a journal
 * entry is the one note that is meant to run to paragraphs.
 */
export function writeJournalEntry(db: Database, date: string, text: string): string | null {
  const body = text.trim();
  if (body.length === 0) return null;
  return logNote(db, date, body);
}
