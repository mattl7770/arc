/**
 * The user profile + preferences data layer.
 *
 * ARC is single-user, so `users` is a one-row profile (no auth, no user_id
 * tenancy — see the 2026-07-24 local-first ADR). This repo owns reading/creating
 * that row and reading/writing the `preferences` JSON blob. Unit preferences are
 * display-only (storage stays canonical SI), so nothing here converts values —
 * it just records the user's chosen units for the render layer to honour.
 *
 * Depends only on the {@link Database} interface — never op-sqlite — so the same
 * code runs on device and against node:sqlite in db/user.test.mjs.
 */
import type { Database } from '../database';
import { normalizeDayStartsAt } from '../date';
import { newId } from '../id';
import type { BiologicalSex, UserRow } from '../types';
import type {
  AppLockPreferences,
  GoalDirection,
  Preferences,
  UnitPreferences,
} from '@/lib/user/types';
import { normalizeCutoffHours } from '@/lib/nutrition/caffeine-cutoff';
import { normalizeHomes, type TimezoneHome } from '@/lib/timezone/homes';
import {
  DEFAULT_GOAL_DIRECTION,
  DEFAULT_UNIT_PREFERENCES,
  GOAL_DIRECTIONS,
} from '@/lib/user/types';

/**
 * The single profile row, creating a default one on first access. Deterministic
 * pick (oldest, then id) so a stray second row can never make this flip-flop.
 */
export function getOrCreateUser(db: Database): UserRow {
  const existing = db.get<UserRow>('SELECT * FROM users ORDER BY created_at, id LIMIT 1');
  if (existing) return existing;
  const id = newId(db);
  db.run('INSERT INTO users (id) VALUES (?)', [id]);
  // Read back so the caller gets the DB-applied defaults (timezone, preferences,
  // timestamps), not a hand-built partial.
  const created = db.get<UserRow>('SELECT * FROM users WHERE id = ?', [id]);
  if (!created) throw new Error('user row vanished immediately after insert');
  return created;
}

export interface ProfileUpdate {
  fullName?: string | null;
  dateOfBirth?: string | null;
  biologicalSex?: BiologicalSex | null;
  timezone?: string;
}

/**
 * Patch the profile. Only the keys present in `update` change; the rest keep
 * their current values. The DB CHECKs (biological_sex vocabulary, date_of_birth
 * shape) still guard bad input, and the AFTER UPDATE trigger restamps updated_at.
 */
export function updateProfile(db: Database, update: ProfileUpdate): void {
  const user = getOrCreateUser(db);
  const fullName = update.fullName !== undefined ? update.fullName : user.full_name;
  const dob = update.dateOfBirth !== undefined ? update.dateOfBirth : user.date_of_birth;
  const sex = update.biologicalSex !== undefined ? update.biologicalSex : user.biological_sex;
  const tz = update.timezone !== undefined ? update.timezone : user.timezone;
  db.run(
    `UPDATE users SET full_name = ?, date_of_birth = ?, biological_sex = ?, timezone = ? WHERE id = ?`,
    [fullName, dob, sex, tz, user.id]
  );
}

/** Parse the preferences column into a plain object, tolerant of junk/empty. */
function parseObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through to an empty object — a corrupt blob reads as defaults
  }
  return {};
}

/** One stored unit choice, or the default when absent/unrecognised. */
function pickUnit<K extends keyof UnitPreferences>(
  units: Record<string, unknown>,
  key: K,
  allowed: readonly UnitPreferences[K][]
): UnitPreferences[K] {
  const value = units[key];
  return allowed.includes(value as UnitPreferences[K])
    ? (value as UnitPreferences[K])
    : DEFAULT_UNIT_PREFERENCES[key];
}

function readUnits(obj: Record<string, unknown>): UnitPreferences {
  const raw = readSection(obj, 'units');
  return {
    weight: pickUnit(raw, 'weight', ['lb', 'kg']),
    distance: pickUnit(raw, 'distance', ['mi', 'km']),
    volume: pickUnit(raw, 'volume', ['oz', 'ml']),
    length: pickUnit(raw, 'length', ['in', 'cm']),
    temperature: pickUnit(raw, 'temperature', ['F', 'C']),
  };
}

/** One nested preference object (`units`, `appLock`, …), or {} when absent/junk. */
function readSection(obj: Record<string, unknown>, key: string): Record<string, unknown> {
  const raw = obj[key];
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function readAppLock(obj: Record<string, unknown>): AppLockPreferences {
  // Strict `=== true` so a corrupt/foreign value can only ever read as
  // disabled — the lock never turns itself on by accident.
  return { enabled: readSection(obj, 'appLock').enabled === true };
}

/** The user's preferences, normalised (every field present) from the JSON blob. */
export function getPreferences(db: Database): Preferences {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  return { units: readUnits(obj), appLock: readAppLock(obj) };
}

/**
 * Whether Apple Health ingestion is enabled (Settings › Apple Health). A user
 * choice, so it lives in the preferences blob beside units — machine cursor
 * state (last-synced) lives in `health_sync_state` (0021) instead.
 */
export function isHealthSyncEnabled(db: Database): boolean {
  const obj = parseObject(getOrCreateUser(db).preferences);
  const health =
    obj.health && typeof obj.health === 'object' && !Array.isArray(obj.health)
      ? (obj.health as Record<string, unknown>)
      : {};
  return health.syncEnabled === true;
}

/** Flip the Apple Health toggle, preserving unrelated preference keys. */
export function setHealthSyncEnabled(db: Database, enabled: boolean): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const health =
    obj.health && typeof obj.health === 'object' && !Array.isArray(obj.health)
      ? (obj.health as Record<string, unknown>)
      : {};
  obj.health = { ...health, syncEnabled: enabled };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}

/**
 * Whether automatic encrypted backups are enabled (Settings › Backups).
 *
 * **Default ON**, and the `!== false` is what says so: a safety net that has to
 * be switched on is a safety net most people find out about on the day they
 * needed it. This is the opposite reading from the Apple Health toggle two
 * functions up (`=== true`, default OFF) and deliberately so — that one grants
 * an app access to data it does not have, while this one only writes ciphertext
 * the user already owns to the user's own device. The only thing that turns it
 * off is the user turning it off.
 *
 * A user choice, so it lives in the preferences blob beside units and the
 * hydration goal; machine state (when the last snapshot was taken) is the
 * modification time of the snapshot file itself, not a stored cursor.
 */
export function isBackupEnabled(db: Database): boolean {
  const obj = parseObject(getOrCreateUser(db).preferences);
  return readSection(obj, 'backup').enabled !== false;
}

/** Flip the automatic-backup toggle, preserving unrelated preference keys. */
export function setBackupEnabled(db: Database, enabled: boolean): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  obj.backup = { ...readSection(obj, 'backup'), enabled };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}

/**
 * The daily hydration goal in canonical **ml**, or `null` when the user has
 * never set one — which is the default, and stays the default.
 *
 * **There is no stock target and there must not be one.** A denominator the user
 * did not choose turns every honest reading into a manufactured verdict: an
 * invented "2,000 ml" would print a percentage, a progress bar and an implied
 * failure out of a number ARC made up (00-design-spec.md §5, and the same
 * refusal `recent-logs.tsx` records for macros). Until a goal exists the water
 * screen shows the total and no denominator at all.
 *
 * It lives in the preferences blob rather than in a table because it is a single
 * durable thing the user *sets* — the same category as unit choices and the app
 * lock, and the same shape as the `health` section written just above, which is
 * likewise not on the `Preferences` type. That is deliberately NOT what
 * `nutrition_targets` (0015) is: macro targets are versioned and immutable so a
 * past day can be judged against the era it was lived in. A hydration goal here
 * is a live setting, so raising it re-judges the history against the new number.
 * For one user reading their own record that is the more useful reading, and it
 * costs no migration — but it is a real trade-off and is flagged as such in
 * docs/project-status.md.
 */
export function getWaterTarget(db: Database): number | null {
  const obj = parseObject(getOrCreateUser(db).preferences);
  const value = readSection(obj, 'goals').waterMl;
  // Strict: only a finite positive number is a goal. A junk or zero value reads
  // as "no goal", never as a target of zero — which would make every day a win.
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

/** Set or clear (`null`) the daily hydration goal, preserving unrelated keys. */
export function setWaterTarget(db: Database, ml: number | null): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const next = ml !== null && Number.isFinite(ml) && ml > 0 ? ml : null;
  obj.goals = { ...readSection(obj, 'goals'), waterMl: next };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}

/**
 * Which way the user is deliberately moving — `cut` | `maintain` | `gain`,
 * defaulting to `maintain` when nothing has been chosen.
 *
 * Read by the Home nutrition pillar, which grades an over-target day as a fault
 * while cutting and as the point while gaining (src/lib/home/readiness.ts,
 * `kcalLevel`). Set on the targets screen rather than in Settings: it qualifies
 * the numbers, so it belongs beside them.
 *
 * It sits in `preferences.goals` next to `waterMl` — a single durable thing the
 * user *sets*, no migration — and takes the same trade that section already
 * takes: it is live, so changing it re-judges history against the new
 * direction. The alternative (a `goal_direction` column on `nutrition_targets`,
 * versioned and immutable like the numbers) is better modelling and was
 * deliberately not taken this round; see {@link GoalDirection}.
 *
 * Strict membership test, like every other reader of this blob: an unrecognised
 * or corrupt value reads as `maintain`, never as a direction the user did not
 * pick.
 */
export function getGoalDirection(db: Database): GoalDirection {
  const obj = parseObject(getOrCreateUser(db).preferences);
  const value = readSection(obj, 'goals').direction;
  return GOAL_DIRECTIONS.includes(value as GoalDirection)
    ? (value as GoalDirection)
    : DEFAULT_GOAL_DIRECTION;
}

/** Set the goal direction, preserving unrelated preference keys (the hydration goal included). */
export function setGoalDirection(db: Database, direction: GoalDirection): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  obj.goals = { ...readSection(obj, 'goals'), direction };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}

/** His caffeine cut-off before training (item 72): whether it is on, and its hours. */
export type CaffeineCutoff = { enabled: boolean; hours: number };

/**
 * The caffeine cut-off before training (item 72, src/lib/nutrition/
 * caffeine-cutoff.ts) — **off** unless he turned it on (`=== true`, the Apple
 * Health toggle's reading: a prompt that appears by itself is a prompt nobody
 * asked for), with its hours, 1–12, defaulting to 6.
 *
 * A single durable thing he *sets*, so it sits in the preferences blob beside
 * the goal direction, no migration. The hours survive a switch-off, so turning
 * it back on restores the rule he last stated.
 */
export function getCaffeineCutoff(db: Database): CaffeineCutoff {
  const section = readSection(parseObject(getOrCreateUser(db).preferences), 'caffeine');
  return {
    enabled: section.cutoffOn === true,
    hours: normalizeCutoffHours(section.cutoffHours),
  };
}

/** Write the cut-off, preserving unrelated preference keys; returns what is stored. */
export function setCaffeineCutoff(db: Database, next: CaffeineCutoff): CaffeineCutoff {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const stored = { enabled: next.enabled === true, hours: normalizeCutoffHours(next.hours) };
  obj.caffeine = {
    ...readSection(obj, 'caffeine'),
    cutoffOn: stored.enabled,
    cutoffHours: stored.hours,
  };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
  return stored;
}

/**
 * The local wall-clock time the user's day rolls over at, `"HH:MM"` — `"00:00"`
 * (calendar midnight, ARC's behaviour until B3) unless he has set one.
 *
 * This is the single stored input to `src/lib/db/date.ts`, which is where the
 * rule and all of its consequences are documented. Read it once at open and hand
 * it to `setDayStartsAt`; nothing else should be asking the database what day it
 * is.
 *
 * It lives in the preferences blob for the same reason the hydration goal does —
 * a single durable thing the user *sets*, no migration, and `0048` was reserved
 * for a column that turned out not to be needed. Normalisation (junk → midnight)
 * belongs to date.ts so that the stored value and a value typed into Settings are
 * validated by exactly one function.
 */
export function getDayStartsAtPreference(db: Database): string {
  const obj = parseObject(getOrCreateUser(db).preferences);
  return normalizeDayStartsAt(readSection(obj, 'day').startsAt);
}

/**
 * Persist the day boundary, preserving unrelated preference keys, and return
 * the normalised value actually stored.
 *
 * Writing it does NOT re-attribute a single existing row: a stored `date` is the
 * day that entry was filed under when it happened (date.ts, and the sentence
 * under the Settings control). Callers must also install the new value with
 * `setDayStartsAt` so the running app stops using the old one.
 */
export function setDayStartsAtPreference(db: Database, value: string): string {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const next = normalizeDayStartsAt(value);
  obj.day = { ...readSection(obj, 'day'), startsAt: next };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
  return next;
}

/**
 * The last device timezone offset ARC saw, in minutes **EAST** of UTC — or
 * `null` before the first observation, which is what makes a fresh install
 * report no change (you cannot report a change you did not see).
 *
 * A machine cursor, not a user choice, and it sits in the preferences blob for
 * exactly the reason the D4 spike gives: it is a single scalar, beside the
 * other scalars, and putting it in `timezone_changes` (0053) would make that
 * table mean two things — the events, and the bookmark. The events are facts
 * about days; this is a bookmark about the app.
 *
 * Deliberately NOT `users.timezone`, which is a user-typed zone label that
 * nothing reads (see src/lib/db/date.ts). This is a derived number with a sign
 * convention, and conflating the two would guarantee the sign gets lost.
 */
export function getTimezoneCursor(db: Database): number | null {
  const obj = parseObject(getOrCreateUser(db).preferences);
  const value = readSection(obj, 'timezone').lastOffsetMin;
  // Strict: only a plausible integer offset is a cursor. Junk reads as "never
  // observed", which costs one silent observation and never a bogus change row.
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= 840
    ? value
    : null;
}

/** Record the offset ARC has now seen, preserving unrelated preference keys. */
export function setTimezoneCursor(db: Database, offsetEastMin: number): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  obj.timezone = { ...readSection(obj, 'timezone'), lastOffsetMin: offsetEastMin };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}

/**
 * The homes named in Settings (round 4 T4) — at most two IANA zones, each with
 * the January and July offsets measured when it was chosen. Kept beside the
 * cursor in the `timezone` section because both are about where the phone is;
 * the cursor is the app's bookmark and this is his statement. Junk reads as no
 * homes, which is ARC's behaviour before T4.
 */
export function getTimezoneHomes(db: Database): TimezoneHome[] {
  // Read-only on purpose: the trip derivation calls this from read paths
  // (findings, readiness) that must never create the user row.
  const row = db.get<{ preferences: string }>(
    'SELECT preferences FROM users ORDER BY created_at, id LIMIT 1'
  );
  if (!row) return [];
  const obj = parseObject(row.preferences);
  return normalizeHomes(readSection(obj, 'timezone').homes);
}

/** Replace the homes, normalised, preserving unrelated keys; returns what was stored. */
export function setTimezoneHomes(db: Database, homes: readonly TimezoneHome[]): TimezoneHome[] {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const next = normalizeHomes(homes);
  obj.timezone = { ...readSection(obj, 'timezone'), homes: next };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
  return next;
}

/**
 * Set one unit preference and persist. Merges into the existing blob (unknown
 * preference keys are preserved), and returns the normalised result.
 */
export function setUnitPreference<K extends keyof UnitPreferences>(
  db: Database,
  key: K,
  value: UnitPreferences[K]
): Preferences {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  obj.units = { ...readSection(obj, 'units'), [key]: value };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
  return { units: readUnits(obj), appLock: readAppLock(obj) };
}

/**
 * Turn the app lock on or off and persist. Merges into the existing blob
 * (unit choices and unknown keys are preserved), and returns the normalised
 * result. Whether the device can actually authenticate is the caller's check
 * (src/lib/security/app-lock.ts) — this layer just records the choice.
 */
export function setAppLockEnabled(db: Database, enabled: boolean): Preferences {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  obj.appLock = { ...readSection(obj, 'appLock'), enabled };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
  return { units: readUnits(obj), appLock: readAppLock(obj) };
}

/** How many offered keys are remembered — the oldest drop off past this. */
const REPEAT_OFFERS_KEPT = 500;

/**
 * The repeat foods already offered *Save as a food* (device round 3, items
 * 73/74; docs/nutrition-subapp.md §21) — their keys (`foodKey`,
 * src/lib/nutrition/repeats.ts). The offer is made ONCE, so the fact that it was
 * made has to outlive the screen. It sits in the preferences blob beside the
 * other cursors (the timezone one is the precedent): a short list of keys, no
 * migration, and nothing about a day. Junk reads as "none offered".
 */
export function repeatOffersMade(db: Database): Set<string> {
  const raw = readSection(parseObject(getOrCreateUser(db).preferences), 'foodRepeats').offered;
  return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
}

/** Record that `key` has been offered, preserving unrelated preference keys. */
export function recordRepeatOffer(db: Database, key: string): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const section = readSection(obj, 'foodRepeats');
  const offered = Array.isArray(section.offered)
    ? section.offered.filter((k): k is string => typeof k === 'string' && k !== key)
    : [];
  offered.push(key);
  obj.foodRepeats = { ...section, offered: offered.slice(-REPEAT_OFFERS_KEPT) };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}

/**
 * The water buttons he set in Settings › Units (round 4, E1), canonical ml, or
 * null when he has not set them — the default, under which the buttons are his
 * most-logged amounts (`mostLoggedWaterAmounts`). Strict: anything but a list
 * of 1–3 finite positive numbers reads as unset.
 */
export function getWaterButtons(db: Database): number[] | null {
  const obj = parseObject(getOrCreateUser(db).preferences);
  const value = readSection(obj, 'water').buttonsMl;
  if (!Array.isArray(value) || value.length === 0 || value.length > 3) return null;
  return value.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)
    ? (value as number[])
    : null;
}

/** Set (1–3 ml amounts) or clear (`null`, back to most-logged) the water
 *  buttons, preserving unrelated keys. */
export function setWaterButtons(db: Database, ml: number[] | null): void {
  const user = getOrCreateUser(db);
  const obj = parseObject(user.preferences);
  const clean = (ml ?? []).filter((v) => Number.isFinite(v) && v > 0).slice(0, 3);
  obj.water = { ...readSection(obj, 'water'), buttonsMl: clean.length > 0 ? clean : null };
  db.run('UPDATE users SET preferences = ? WHERE id = ?', [JSON.stringify(obj), user.id]);
}
