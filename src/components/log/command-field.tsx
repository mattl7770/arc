import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Block } from '@/components/ui/block';
import { palette } from '@/constants/theme';
import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { logNote } from '@/lib/db/repositories/logs';
import { recordScreenTime } from '@/lib/db/repositories/screen-time';
import { logMetricCapture } from '@/lib/health/publish';
import { isLoggableCanonical, metricByKey } from '@/lib/log/metrics';
import { isWholeMetricLine, parseCommand } from '@/lib/log/parse';
import { screenTimeFiling } from '@/lib/screen-time/entry';
import { noteTypedScreenTime } from '@/lib/screen-time/receipt-store';
import { useDictation } from '@/hooks/use-dictation';
import { useUnitPreferences } from '@/hooks/use-unit-preferences';

import { ScreenTimeReceipt } from './screen-time-receipt';

/**
 * The Log tab hero (direction A, "Open Line"): a recessed "Log anything…" field
 * with the screen's one pine action docked to its right.
 *
 * Conformed Set treatment — the **recessed well** device (00-design-spec.md §1):
 * paper-dim stock on a paper-deep edge. A capture surface is exactly what a well
 * is for, so the block *is* the input rather than containing a second sunken box
 * inside itself — one device per block, and no boxes nested inside boxes.
 *
 * The pine button does double duty — a **mic** when the field is empty, a
 * **send** arrow once there's text. The mic is on-device dictation (round 4,
 * C7, src/lib/voice/dictation.ts): what he says fills the field and is his to
 * edit and send; speaking never logs anything on its own. While listening the
 * button is a stop control. It replaced the stub that printed "Voice capture
 * arrives with the Coach". On send, the text runs through the offline parser
 * (src/lib/log/parse.ts): a recognised metric ("weight 178") is logged to its
 * table, everything else is saved as a free note for the Coach.
 *
 * This button is the whole accent budget for the Log screen — the quick-add
 * tiles and the symptom row are deliberately neutral.
 *
 * **Screen time** (2026-09-25) parses here too — `screen 3h20`, `st 200` — and
 * is the one capture that does not go through `logMetricCapture`: it is filed
 * to the day the noon rule picks (usually yesterday) and replaces that day's
 * number, so it writes through `recordScreenTime` and reports itself in the
 * receipt row at the foot of this well (screen-time-receipt.tsx).
 */
export function CommandField({ onLogged }: { onLogged: () => void }) {
  const [text, setText] = useState('');
  const dictation = useDictation(text, setText);
  const { units } = useUnitPreferences();

  const trimmed = text.trim();
  const canSend = trimmed.length > 0 && !dictation.listening;

  const send = () => {
    if (!trimmed) return;
    const db = getDb();
    const date = todayISODate();
    const result = parseCommand(trimmed, units);
    try {
      const metric = result.kind === 'metric' ? metricByKey(result.metric) : undefined;
      // One number per day, filed to the day the user named or, if none, by
      // the noon rule (`screenTimeFiling`, tested at 09:00 and 13:00) — and
      // reported with an Undo by ScreenTimeReceipt below, because that day is
      // usually not the one the feed shows.
      const filing = screenTimeFiling(result, new Date());
      if (filing) {
        const write = recordScreenTime(db, filing.date, filing.minutes, 'typed');
        noteTypedScreenTime(write.id);
      } else if (
        result.kind === 'metric' &&
        // Never screen time: through here it would land on TODAY, every
        // morning. Out of range, it falls to the note below.
        result.metric !== 'screen_time' &&
        metric &&
        // The measurement must be the whole line (2026-10-21): "felt rough,
        // resting 10 min after the walk" binds "resting 10", but it is a note,
        // and filing it would put a resting HR of 10 into the readiness
        // baselines and drop the words. Shared with the quick-log box.
        isWholeMetricLine(trimmed, result.metric) &&
        isLoggableCanonical(metric, result.canonical)
      ) {
        // A parsed "water 16 oz" goes to Apple Health now, like a vessel tap.
        logMetricCapture(db, date, result.metric, result.canonical);
      } else {
        // A plain note, a measurement inside a sentence ("took 2 pills,
        // weight 181"), or a parsed-but-out-of-range value ("weight 0",
        // "bf 150") — never lose the input; keep the raw text as a note.
        logNote(db, date, trimmed);
      }
      setText('');
      onLogged();
    } catch (error) {
      // A failed write must not crash the tap handler; keep the text so the
      // user can retry rather than silently losing it.
      console.warn('[log] capture failed', error);
    }
  };


  return (
    <Block device="well">
      {/* items-end (not stretch) keeps the pine action a fixed stamp — a
          multi-line note grows the field, never the accent. */}
      <View className="flex-row items-end gap-2.5">
        <View className="max-h-28 min-h-[44px] flex-1 justify-center">
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Log anything…"
            placeholderTextColor={palette.inkMuted}
            multiline
            className="py-2 font-serif text-[15px] leading-5 text-ink"
            accessibilityLabel="Log anything"
          />
        </View>
        {canSend ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Log entry"
            onPress={send}
            className="h-11 w-11 items-center justify-center rounded-btn bg-pine active:opacity-70">
            <Ionicons name="arrow-up" size={22} color={palette.pineOn} />
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={dictation.listening ? 'Stop dictation' : 'Dictate an entry'}
            onPress={dictation.toggle}
            className="h-11 w-11 items-center justify-center rounded-btn bg-pine active:opacity-70">
            <Ionicons
              name={dictation.listening ? 'stop' : 'mic-outline'}
              size={22}
              color={palette.pineOn}
            />
          </Pressable>
        )}
      </View>

      <View className="mt-2.5 flex-row items-start gap-2">
        <Ionicons
          name="reader-outline"
          size={13}
          color={palette.inkMuted}
          style={{ marginTop: 3 }}
          accessibilityElementsHidden
          importantForAccessibility="no"
        />
        <Text className="flex-1 font-serif text-[13px] leading-5 text-ink-muted">
          {dictation.listening ? (
            <Text className="text-ink-secondary">Listening. Tap stop when done.</Text>
          ) : dictation.note ? (
            <Text className="text-ink-secondary">{dictation.note}</Text>
          ) : (
            <>
              Type to log. A number with a metric (“weight 178”) files it; anything else is saved as
              a <Text className="text-ink-secondary">note for Coach</Text>.
            </>
          )}
        </Text>
      </View>

      {/* Screen time's receipt — a ruled row of this well, drawn only after a
          number was filed (here, on the keypad, or by a Shortcut). */}
      <ScreenTimeReceipt onChanged={onLogged} />
    </Block>
  );
}
