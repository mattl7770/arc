import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Block, Divider } from '@/components/ui/block';
import { Screen } from '@/components/ui/screen';
import { SectionLabel } from '@/components/ui/section-label';
import { StackHeader } from '@/components/ui/stack-header';
import { useUnitPreferences } from '@/hooks/use-unit-preferences';
import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { getWaterButtons, setWaterButtons } from '@/lib/db/repositories/user';
import { metricByKey, resolveDisplay } from '@/lib/log/metrics';
import { readWaterButtons } from '@/lib/log/water-amounts';
import type {
  DistanceUnit,
  LengthUnit,
  TemperatureUnit,
  VolumeUnit,
  WeightUnit,
} from '@/lib/user/types';

/**
 * Units — display-only preferences. Storage stays canonical SI (kg, cm, ml);
 * these toggles only change how numbers render (src/lib/user/types.ts). Each
 * category is a two-option segmented control that persists immediately via the
 * useUnitPreferences hook.
 *
 * Conformed Set treatment: one **ruled plate** — a settings list is a record —
 * with the rationale below it as a **margin annotation**.
 *
 * **Zero accent**, which this screen already was: selection is a neutral
 * pressed state (border-ink on paper-dim), never a hue. Unit symbols are
 * measured values, so the segments are set in mono.
 */

type Option<T extends string> = { value: T; label: string };

const WEIGHT: readonly Option<WeightUnit>[] = [
  { value: 'lb', label: 'lb' },
  { value: 'kg', label: 'kg' },
];
const DISTANCE: readonly Option<DistanceUnit>[] = [
  { value: 'mi', label: 'mi' },
  { value: 'km', label: 'km' },
];
const VOLUME: readonly Option<VolumeUnit>[] = [
  { value: 'oz', label: 'oz' },
  { value: 'ml', label: 'ml' },
];
const LENGTH: readonly Option<LengthUnit>[] = [
  { value: 'in', label: 'in' },
  { value: 'cm', label: 'cm' },
];
const TEMPERATURE: readonly Option<TemperatureUnit>[] = [
  { value: 'F', label: '°F' },
  { value: 'C', label: '°C' },
];

/** A two-option segmented control. Generic so onChange stays type-safe per row. */
function Segment<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: readonly Option<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <View className="flex-row gap-1.5">
      {options.map((opt) => {
        const on = value === opt.value;
        return (
          <Pressable
            key={opt.value}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            accessibilityLabel={opt.label}
            onPress={() => onChange(opt.value)}
            className={`min-h-[44px] min-w-[52px] items-center justify-center rounded-btn border px-3 py-2 active:bg-paper-dim ${
              on ? 'border-ink bg-paper-dim' : 'border-hairline'
            }`}>
            <Text
              className={`font-mono text-[13px] ${
                on ? 'font-medium text-ink' : 'text-ink-secondary'
              }`}>
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * One ruled line of the plate. No horizontal padding — the plate supplies the
 * gutter, and the rule runs between rows rather than around them.
 */
function Row({
  label,
  first,
  children,
}: {
  label: string;
  first?: boolean;
  children: React.ReactNode;
}) {
  return (
    <View>
      <Divider first={first} />
      <View className="min-h-[44px] flex-row items-center justify-between gap-3 py-2.5">
        <Text className="font-serif text-[15px] text-ink">{label}</Text>
        {children}
      </View>
    </View>
  );
}

/**
 * The water buttons (round 4, E1): the three amounts the Log tab, the water
 * screen and the keypad offer. Unset, they are his three most-logged amounts
 * of the last 30 days (8/16/24 oz until there is history); typed here, they
 * are his until he clears them. Shown and typed in his volume unit, stored in
 * ml like every water figure.
 */
function WaterButtonsEditor() {
  const { units } = useUnitPreferences();
  const spec = resolveDisplay(metricByKey('water')!, units);
  const read = () => ({
    set: getWaterButtons(getDb()) !== null,
    texts: readWaterButtons(getDb(), todayISODate()).map((b) => String(b.amount)),
  });
  const [state, setState] = useState(read);
  const [unitSeen, setUnitSeen] = useState(units.volume);
  if (unitSeen !== units.volume) {
    setUnitSeen(units.volume);
    setState(read());
  }
  const amounts = state.texts.map((t) => Number(t.trim()));
  const valid = amounts.every((n) => Number.isFinite(n) && n > 0 && n <= 10000);

  const save = () => {
    if (!valid) return;
    setWaterButtons(
      getDb(),
      amounts.map((n) => spec.toCanonical(n))
    );
    setState(read());
  };
  const clear = () => {
    setWaterButtons(getDb(), null);
    setState(read());
  };

  return (
    <Block device="plate">
      {state.texts.map((text, i) => (
        <Row key={i} label={`Button ${i + 1}`} first={i === 0}>
          <View className="flex-row items-center gap-2">
            <TextInput
              accessibilityLabel={`Water button ${i + 1}, in ${spec.unit}`}
              value={text}
              keyboardType="decimal-pad"
              onChangeText={(next) =>
                setState((prev) => ({
                  ...prev,
                  texts: prev.texts.map((t, j) => (j === i ? next : t)),
                }))
              }
              className="min-h-[44px] min-w-[72px] rounded-btn border border-hairline px-3 text-right font-mono text-[15px] text-ink"
            />
            <Text className="font-mono text-[13px] text-ink-secondary">{spec.unit}</Text>
          </View>
        </Row>
      ))}
      <View className="mt-3 flex-row gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Save water buttons"
          accessibilityState={{ disabled: !valid }}
          disabled={!valid}
          onPress={save}
          className={`min-h-[44px] flex-1 items-center justify-center rounded-btn border border-hairline active:bg-paper-dim ${valid ? '' : 'opacity-40'}`}>
          <Text className="font-label text-[12px] font-semibold uppercase tracking-[1.2px] text-ink">
            Save
          </Text>
        </Pressable>
        {state.set ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Use my most-logged amounts"
            onPress={clear}
            className="min-h-[44px] flex-1 items-center justify-center rounded-btn border border-hairline active:bg-paper-dim">
            <Text className="font-label text-[12px] font-semibold uppercase tracking-[1.2px] text-ink">
              Use most logged
            </Text>
          </Pressable>
        ) : null}
      </View>
      <Text className="mt-2 font-serif text-[12px] leading-5 text-ink-muted">
        {state.set
          ? 'Set by you.'
          : 'Your three most-logged amounts from the last 30 days, until you set your own.'}
      </Text>
    </Block>
  );
}

export default function SettingsUnitsScreen() {
  const { units, setUnit } = useUnitPreferences();

  return (
    <Screen scroll>
      <View className="pt-2">
        <StackHeader title="Units" />
      </View>

      <View className="mt-3">
        <Block device="plate">
          <Row label="Weight" first>
            <Segment value={units.weight} options={WEIGHT} onChange={(v) => setUnit('weight', v)} />
          </Row>
          <Row label="Distance">
            <Segment
              value={units.distance}
              options={DISTANCE}
              onChange={(v) => setUnit('distance', v)}
            />
          </Row>
          <Row label="Volume">
            <Segment value={units.volume} options={VOLUME} onChange={(v) => setUnit('volume', v)} />
          </Row>
          <Row label="Length">
            <Segment value={units.length} options={LENGTH} onChange={(v) => setUnit('length', v)} />
          </Row>
          <Row label="Temperature">
            <Segment
              value={units.temperature}
              options={TEMPERATURE}
              onChange={(v) => setUnit('temperature', v)}
            />
          </Row>
        </Block>
      </View>

      <View className="mt-6">
        <SectionLabel label="Water buttons" />
        <View className="mt-3">
          <WaterButtonsEditor />
        </View>
      </View>

      <View className="mt-5">
        <Block device="margin">
          {/* "Storage stays metric; this only changes how numbers display." was
              cut on 2026-08-11 as explanatory copy — but it was the half that
              carried a fact. It is not obtainable from a screen of toggles, it
              is what makes switching reversible and an export readable
              (CLAUDE.md §2), and without it the survivor's "apply now" had
              nothing to apply TO. Restored as one sentence, the referent
              supplied by the clause it lost.

              The roadmap tail — "weight, volume, and length already do, distance
              and temperature once workouts and environment tracking land" — went
              in the A9 slop pass (2026-09-19, owner approval). By then it carried
              no fact worth a line: all five unit rows ship above it, so the tail
              had gone false as well as filler. The clause that carries the fact
              is the one that survives. */}
          <Text className="font-serif text-[11px] leading-4 text-ink-muted">
            Storage stays metric; these toggles only change how numbers display.
          </Text>
        </Block>
      </View>
    </Screen>
  );
}
