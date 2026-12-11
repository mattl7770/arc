import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import {
  calendarAccess,
  calendarModuleAvailable,
  listEventCalendars,
  requestCalendarAccess,
  type CalendarAccess,
  type CalendarSummary,
} from '@/lib/calendar/calendar';
import { clearCalendarCache } from '@/lib/calendar/context';
import { getDb } from '@/lib/db/client';
import {
  getCalendarChoice,
  getCalendarContextOn,
  setCalendarChoice,
  setCalendarContextOn,
} from '@/lib/db/repositories/calendar-setting';

/**
 * The Calendar switch: his choice (the preferences blob), iOS's answer, and the
 * change handler that asks iOS before storing an ON. iOS is asked for its
 * answer only while the switch is ON (the ADR: off, not even a permission
 * check); off, the only question is whether this build has the module.
 */
export function useCalendarSetting(): [boolean, CalendarAccess | null, (on: boolean) => void] {
  const [on, setOn] = useState(() => getCalendarContextOn(getDb()));
  const [access, setAccess] = useState<CalendarAccess | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const check = () => {
      void calendarAccess().then((next) => {
        if (live) setAccess(next);
      });
    };
    check();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') check();
    });
    return () => {
      live = false;
      subscription.remove();
    };
  }, [on]);
  const change = useCallback((next: boolean) => {
    clearCalendarCache();
    if (!next) {
      setAccess(null);
      setOn(setCalendarContextOn(getDb(), false));
      return;
    }
    void requestCalendarAccess().then((answer) => {
      setAccess(answer);
      if (answer === 'granted') setOn(setCalendarContextOn(getDb(), true));
    });
  }, []);
  // Off and not yet answered: the only fact on hand is whether this build has
  // the module, which asks iOS nothing.
  const shown = !on && access === null && !calendarModuleAvailable() ? 'unavailable' : access;
  return [on, shown, change];
}

/**
 * The per-calendar choice under the switch (round 4 K1, 2026-12-11): the
 * phone's event calendars and which of them the Coach sees. Listed only while
 * the switch is ON and iOS has granted access (re-listed on foreground, so a
 * calendar added elsewhere appears); otherwise null and iOS is not asked.
 *
 * A toggle that leaves every calendar on stores null (every calendar, so one
 * added later is seen too); the last calendar on cannot be turned off, since
 * the switch above is the way to see none.
 */
export function useCalendarChoice(
  on: boolean,
  access: CalendarAccess | null
): [CalendarSummary[] | null, string[] | null, (id: string, seen: boolean) => void] {
  const [calendars, setCalendars] = useState<CalendarSummary[] | null>(null);
  const [chosen, setChosen] = useState<string[] | null>(() => getCalendarChoice(getDb()));
  const listing = on && access === 'granted';
  useEffect(() => {
    if (!listing) return;
    let live = true;
    const list = () => {
      void listEventCalendars().then((answer) => {
        if (live) setCalendars(answer.ok ? answer.calendars : null);
      });
    };
    list();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') list();
    });
    return () => {
      live = false;
      subscription.remove();
    };
  }, [listing]);
  const toggle = useCallback(
    (id: string, seen: boolean) => {
      if (!calendars) return;
      setChosen(setCalendarChoice(getDb(), nextCalendarChoice(calendars, chosen, id, seen)));
      clearCalendarCache();
    },
    [calendars, chosen]
  );
  // Not listing: no list, whatever was read last (the switch went off).
  return [listing ? calendars : null, chosen, toggle];
}

/**
 * The stored choice after one toggle: null when every listed calendar ends up
 * seen, the same choice back when the toggle would leave none. Ids chosen
 * earlier for a calendar no longer listed are dropped.
 */
export function nextCalendarChoice(
  calendars: readonly CalendarSummary[],
  chosen: readonly string[] | null,
  id: string,
  seen: boolean
): string[] | null {
  const all = calendars.map((c) => c.id);
  const current = new Set(chosen === null ? all : chosen.filter((x) => all.includes(x)));
  if (seen) current.add(id);
  else current.delete(id);
  if (current.size === 0) return chosen === null ? null : [...chosen];
  if (all.every((x) => current.has(x))) return null;
  return all.filter((x) => current.has(x));
}
