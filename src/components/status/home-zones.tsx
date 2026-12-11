import { useMemo, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Divider } from '@/components/ui/block';
import { SectionLabel } from '@/components/ui/section-label';
import { palette } from '@/constants/theme';
import { LISTED_TIME_ZONES, deviceRegion } from '@/lib/ai/region';
import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { getTimezoneHomes, setTimezoneHomes } from '@/lib/db/repositories/user';
import { formatUtcOffset, zoneProbe } from '@/lib/timezone/classify';
import {
  homeForZone,
  matchZones,
  MAX_HOMES,
  pickerZones,
  sameHome,
  type TimezoneHome,
} from '@/lib/timezone/homes';

/**
 * **Home time zones** (round 4 T4) — the two places that are home, picked from
 * IANA zones. Arriving at either is coming home: the flight day is still
 * handled, and no away days follow it. Both feed one set of baselines.
 *
 * Saved as each choice is made rather than with the Profile screen's Save:
 * adding or removing a home is one deliberate tap, and a list that waits for a
 * second button is a list that can be left half-edited.
 *
 * A zone picked by name is measured through `Intl` once, here, and stored as
 * its January and July offsets (src/lib/timezone/homes.ts). "Use this phone's
 * zone" needs no `Intl` at all, so it works even if a zone cannot be looked up.
 *
 * Settings spends no accent: the controls are ink and hairline, as on the rest
 * of the Profile screen.
 */

/** The year to measure offsets in, through the app's one "what day is it". */
function thisYear(): number {
  return Number(todayISODate().slice(0, 4));
}

/** "UTC+13 / UTC+12", or one offset when the zone does not change. */
function offsetsText(home: TimezoneHome): string {
  return home.janOffsetMin === home.julOffsetMin
    ? formatUtcOffset(home.janOffsetMin)
    : `${formatUtcOffset(home.janOffsetMin)} / ${formatUtcOffset(home.julOffsetMin)}`;
}

/** The phone's own zone as a home, from the January/July probe. */
function phoneHome(): TimezoneHome {
  const probe = zoneProbe(thisYear());
  return {
    zone: deviceRegion().timeZone,
    janOffsetMin: probe.januaryOffsetMin,
    julOffsetMin: probe.julyOffsetMin,
  };
}

export function HomeZones() {
  const [homes, setHomes] = useState<TimezoneHome[]>(() => getTimezoneHomes(getDb()));
  const [query, setQuery] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const zones = useMemo(() => pickerZones(LISTED_TIME_ZONES), []);
  const phone = useMemo(() => phoneHome(), []);

  const full = homes.length >= MAX_HOMES;
  const matches = matchZones(zones, query);
  // A full IANA id typed exactly, that the list did not carry.
  const typed = query.trim();
  const extra =
    typed.includes('/') && !matches.includes(typed) && homeForZone(typed, thisYear())
      ? typed
      : null;
  const phoneIsHome = homes.some((home) => sameHome(home, phone));

  const save = (next: TimezoneHome[]) => {
    setHomes(setTimezoneHomes(getDb(), next));
  };

  const add = (home: TimezoneHome) => {
    if (homes.some((existing) => sameHome(existing, home))) {
      setNote('That zone is already a home.');
      return;
    }
    save([...homes, home]);
    setQuery('');
    setNote(null);
  };

  const addZone = (zone: string) => {
    const home = homeForZone(zone, thisYear());
    if (home === null) {
      setNote('This phone could not look that zone up. Use this phone’s zone while you are there.');
      return;
    }
    add(home);
  };

  return (
    <View className="mt-8">
      <SectionLabel label="Home time zones" />

      {homes.map((home, index) => (
        <View key={`${home.zone ?? 'phone'}-${index}`}>
          <Divider first={index === 0} />
          <View className="min-h-[44px] flex-row items-center gap-3 py-2.5">
            <View className="flex-1">
              <Text className="font-serif text-[15px] text-ink">
                {home.zone ?? 'This phone’s zone'}
              </Text>
              <Text className="mt-0.5 font-mono text-[12px] text-ink-muted">
                {offsetsText(home)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Remove ${home.zone ?? 'this home'}`}
              onPress={() => save(homes.filter((_, i) => i !== index))}
              className="min-h-[44px] justify-center px-1 active:opacity-60">
              <Text className="font-label text-[12px] uppercase tracking-[1px] text-ink-secondary">
                Remove
              </Text>
            </Pressable>
          </View>
        </View>
      ))}

      {!full ? (
        <View className={homes.length > 0 ? 'mt-3' : 'mt-2'}>
          <TextInput
            value={query}
            onChangeText={(t) => {
              setQuery(t);
              if (note) setNote(null);
            }}
            placeholder="Search zones, e.g. Auckland"
            placeholderTextColor={palette.inkMuted}
            autoCapitalize="none"
            autoCorrect={false}
            className="border border-paper-deep bg-paper-dim px-3.5 py-3 font-serif text-[15px] text-ink"
            accessibilityLabel="Search time zones"
          />
          {[...matches, ...(extra ? [extra] : [])].map((zone, index) => (
            <View key={zone}>
              <Divider first={index === 0} />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Add ${zone} as a home`}
                onPress={() => addZone(zone)}
                className="min-h-[44px] justify-center py-2.5 active:opacity-60">
                <Text className="font-serif text-[15px] text-ink">{zone}</Text>
              </Pressable>
            </View>
          ))}
          {!phoneIsHome ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Use this phone’s zone as a home"
              onPress={() => add(phone)}
              className="mt-3 min-h-[44px] justify-center rounded-btn border border-hairline bg-paper-hi px-3 py-2 active:bg-paper-dim">
              <Text className="font-label text-[13px] text-ink-secondary">
                Use this phone’s zone
                {phone.zone ? ` (${phone.zone})` : ` (${offsetsText(phone)})`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <Text className="mt-1.5 font-serif text-[11px] leading-4 text-ink-muted">
        {note ??
          `Up to ${MAX_HOMES}. Arriving in either counts as coming home: the travel day is still handled, and the days after it are ordinary days, not a trip. Both share one baseline.`}
      </Text>
    </View>
  );
}
