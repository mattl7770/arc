/**
 * **Where home is** — up to two IANA zones the owner names in Settings (round 4
 * T4). He lives between Pacific/Auckland and America/Los_Angeles, and before
 * this every flight between the two opened a trip: three weeks of "away" days
 * barred from the baselines on arriving at his other home.
 *
 * The rule: **arriving at either home is coming home.** The flight day is
 * still handled as a seam (pacing withheld on the day it lands, its rows
 * excused, the seam day out of the baselines), but no trip opens and no day
 * after it is an away day. Both homes feed the same baselines.
 *
 * ## Offsets are stored, not looked up
 *
 * A home is kept as its zone id AND its January and July offsets, measured at
 * the moment it is chosen. Every reader (the trip derivation, readiness, the
 * Coach's state block) compares those numbers with what a `timezone_changes`
 * row stored, and none of them touches `Intl`. That matters for two reasons:
 * the trip derivation must give the same answer wherever it is read from
 * (trips.ts), and `Intl` in this Hermes is compiled in but not yet proven on
 * the phone (classify.ts). `Intl` is asked once, here, when he picks a zone by
 * name; "Use this phone's zone" needs no `Intl` at all, because the phone's
 * own January/July pair is `zoneProbe`.
 *
 * Pure apart from {@link zoneOffsetAt}'s guarded `Intl` read.
 */
import { isPlausibleOffset } from './classify';

/** How many homes Settings keeps. Two is the owner's life; more is a trip. */
export const MAX_HOMES = 2;

export type TimezoneHome = {
  /** IANA id, e.g. "Pacific/Auckland". Null when the phone could not name it. */
  zone: string | null;
  /** Minutes EAST of UTC on 1 January, and on 1 July. Order never matters. */
  janOffsetMin: number;
  julOffsetMin: number;
};

/** The two numbers a home is compared on. */
export type HomePair = Pick<TimezoneHome, 'janOffsetMin' | 'julOffsetMin'>;

/** The columns of a `timezone_changes` row this file reads. */
export type HomeArrivalRow = {
  to_offset_min: number;
  zone_jan_offset_min: number | null;
  zone_jul_offset_min: number | null;
};

/**
 * Does this change arrive at `home`?
 *
 * With the arrival zone's own pair on the row (0060), the test is that the two
 * pairs are the same unordered set: Los Angeles is `{−480, −420}` and Phoenix,
 * which shares −420 in summer, is `{−420, −420}`, so landing in Phoenix is not
 * landing in Los Angeles. A row 0053 wrote has no pair, and the best it can
 * answer is whether its offset is one of home's two.
 */
export function arrivesAtHome(row: HomeArrivalRow, home: HomePair): boolean {
  const jan = row.zone_jan_offset_min;
  const jul = row.zone_jul_offset_min;
  if (jan === null || jul === null) {
    return row.to_offset_min === home.janOffsetMin || row.to_offset_min === home.julOffsetMin;
  }
  const a = [jan, jul].sort((x, y) => x - y);
  const b = [home.janOffsetMin, home.julOffsetMin].sort((x, y) => x - y);
  return a[0] === b[0] && a[1] === b[1];
}

/** Does this change arrive at any named home? */
export function arrivesAtAnyHome(row: HomeArrivalRow, homes: readonly HomePair[]): boolean {
  return homes.some((home) => arrivesAtHome(row, home));
}

/**
 * The stored homes, cleaned: junk entries dropped, at most {@link MAX_HOMES},
 * and a second entry with the same zone (or, unnamed, the same pair) dropped.
 */
export function normalizeHomes(raw: unknown): TimezoneHome[] {
  if (!Array.isArray(raw)) return [];
  const out: TimezoneHome[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_HOMES) break;
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    const jan = record.janOffsetMin;
    const jul = record.julOffsetMin;
    if (typeof jan !== 'number' || typeof jul !== 'number') continue;
    if (!isPlausibleOffset(jan) || !isPlausibleOffset(jul)) continue;
    const zone =
      typeof record.zone === 'string' && record.zone.trim() !== '' ? record.zone.trim() : null;
    const home: TimezoneHome = { zone, janOffsetMin: jan, julOffsetMin: jul };
    if (out.some((existing) => sameHome(existing, home))) continue;
    out.push(home);
  }
  return out;
}

/** Same named zone, or (when either is unnamed) the same pair. */
export function sameHome(a: TimezoneHome, b: TimezoneHome): boolean {
  if (a.zone !== null && b.zone !== null) return a.zone === b.zone;
  return arrivesAtHome(
    {
      to_offset_min: b.janOffsetMin,
      zone_jan_offset_min: b.janOffsetMin,
      zone_jul_offset_min: b.julOffsetMin,
    },
    a
  );
}

/**
 * A zone's offset in minutes EAST at `at`, through `Intl`, or `null` when
 * `Intl` is missing, cannot take a `timeZone`, or does not know the zone.
 *
 * Reads the zone's wall clock at the instant and subtracts the instant: the
 * difference IS the offset. `formatToParts` when it exists, else the en-US
 * `format` string, which is `MM/DD/YYYY, HH:MM:SS` under these options.
 */
export function zoneOffsetAt(zone: string, at: Date): number | null {
  try {
    if (typeof Intl === 'undefined' || typeof Intl.DateTimeFormat !== 'function') return null;
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    let fields: number[] | null = null;
    if (typeof format.formatToParts === 'function') {
      const parts = format.formatToParts(at);
      const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
      fields = [get('year'), get('month'), get('day'), get('hour'), get('minute'), get('second')];
    } else {
      const match = /(\d+)\/(\d+)\/(\d+),?\s+(\d+):(\d+):(\d+)/.exec(format.format(at));
      if (match) {
        fields = [match[3], match[1], match[2], match[4], match[5], match[6]].map(Number);
      }
    }
    if (fields === null || fields.some((n) => !Number.isFinite(n))) return null;
    const [year, month, day, hour, minute, second] = fields as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    // Some engines print midnight as 24 even under h23.
    const wall = Date.UTC(year, month - 1, day, hour === 24 ? 0 : hour, minute, second);
    const offset = Math.round((wall - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
    return isPlausibleOffset(offset) ? offset : null;
  } catch {
    return null;
  }
}

/**
 * A named zone as a home: its January and July offsets for `year`, or `null`
 * when `Intl` cannot answer (so the zone is unknown, or `Intl` is absent and
 * the caller should offer "Use this phone's zone" instead).
 *
 * Noon UTC on the 1st, well clear of any DST change, which never falls on 1
 * January or 1 July anywhere.
 */
export function homeForZone(zone: string, year: number): TimezoneHome | null {
  const name = zone.trim();
  if (name === '') return null;
  const jan = zoneOffsetAt(name, new Date(Date.UTC(year, 0, 1, 12)));
  const jul = zoneOffsetAt(name, new Date(Date.UTC(year, 6, 1, 12)));
  if (jan === null || jul === null) return null;
  return { zone: name, janOffsetMin: jan, julOffsetMin: jul };
}

/**
 * Filter a list of zone ids by what he typed: case-insensitive, `_` read as a
 * space, so "los ang" finds America/Los_Angeles. An empty query lists nothing,
 * because a list of 200 zones is not a choice.
 */
export function matchZones(zones: readonly string[], query: string, limit = 8): string[] {
  const q = query.trim().toLowerCase().replace(/_/g, ' ');
  if (q === '') return [];
  const out: string[] = [];
  for (const zone of zones) {
    if (zone.toLowerCase().replace(/_/g, ' ').includes(q)) out.push(zone);
    if (out.length >= limit) break;
  }
  return out;
}

/** Australian zones, which region.ts matches by prefix and so does not list. */
const EXTRA_ZONES = [
  'Australia/Sydney',
  'Australia/Melbourne',
  'Australia/Brisbane',
  'Australia/Adelaide',
  'Australia/Perth',
  'Australia/Darwin',
  'Australia/Hobart',
];

/**
 * Every zone the picker can offer: the runtime's own list when `Intl` has one,
 * plus ARC's listed zones, each once.
 */
export function pickerZones(listed: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (zone: string): void => {
    if (!seen.has(zone)) {
      seen.add(zone);
      out.push(zone);
    }
  };
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    if (typeof intl.supportedValuesOf === 'function')
      intl.supportedValuesOf('timeZone').forEach(add);
  } catch {
    // no runtime list; ARC's own is enough
  }
  listed.forEach(add);
  EXTRA_ZONES.forEach(add);
  return out;
}
