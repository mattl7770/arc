import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { CaptureEditor } from '@/components/log/capture-editor';
import { Block, Divider } from '@/components/ui/block';
import { Screen } from '@/components/ui/screen';
import { SectionLabel } from '@/components/ui/section-label';
import { StackHeader } from '@/components/ui/stack-header';
import { palette } from '@/constants/theme';
import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import {
  groupJournal,
  listJournal,
  writeJournalEntry,
  type JournalDay,
} from '@/lib/db/repositories/journal';
import { openCaptureEdit, saveCaptureEdit, type OpenCapture } from '@/lib/log/capture-edit';
import { weekdayDate } from '@/lib/protocols/format';

/**
 * Journal (round 4, C9, 2026-12-11) — the day notes, as a journal.
 *
 * Pushed from Data › The full file. A journal entry is a Log-tab note and
 * nothing else (src/lib/db/repositories/journal.ts), so the Coach reads it
 * exactly as it reads notes, and an entry written here shows on the Log tab's
 * record for its day.
 *
 * Two blocks: the entry box (the `well`, a capture surface, taller than the Log
 * tab's one-line field because an entry here runs to paragraphs) and the record
 * (a ruled `plate` per day, newest first). A tap on an entry opens the Log
 * tab's own editor beneath it, which saves through the same correction path.
 *
 * Accent: one, Save, the screen's one primary action, and only while there is
 * something to save. No signal colour: nothing here is biology.
 */
export default function JournalScreen() {
  const [days, setDays] = useState<JournalDay[]>(() => groupJournal(listJournal(getDb())));
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<OpenCapture | null>(null);

  const reload = useCallback(() => setDays(groupJournal(listJournal(getDb()))), []);
  useFocusEffect(
    useCallback(() => {
      reload();
      return () => setEditing(null);
    }, [reload])
  );

  const canSave = draft.trim().length > 0;
  const save = () => {
    if (!canSave) return;
    try {
      writeJournalEntry(getDb(), todayISODate(), draft);
      setDraft('');
      reload();
    } catch (error) {
      // Keep the words so nothing typed is lost; the tap can be tried again.
      console.warn('[journal] save failed', error);
    }
  };

  const toggleEdit = (id: string) => {
    if (editing?.capture.id === id) {
      setEditing(null);
      return;
    }
    setEditing(openCaptureEdit(getDb(), id));
  };

  return (
    <Screen scroll>
      <StackHeader title="Journal" parent="Data" />

      <View className="mt-4">
        <Block device="well">
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder="Write about today"
            placeholderTextColor={palette.inkMuted}
            multiline
            textAlignVertical="top"
            className="min-h-[140px] py-2 font-serif text-[15px] leading-6 text-ink"
            accessibilityLabel="Journal entry for today"
          />
          <View className="mt-2 flex-row items-center justify-between">
            <Text className="flex-1 pr-3 font-serif text-[12px] leading-5 text-ink-muted">
              Saved as today’s note. The Coach reads it with your other notes.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Save the entry"
              accessibilityState={{ disabled: !canSave }}
              disabled={!canSave}
              onPress={save}
              className={
                canSave
                  ? 'min-h-[44px] items-center justify-center bg-pine px-4 active:opacity-70'
                  : 'min-h-[44px] items-center justify-center border border-hairline bg-paper-dim px-4'
              }>
              <Text
                className={
                  canSave
                    ? 'font-label text-[11px] font-semibold uppercase tracking-[1.2px] text-pine-on'
                    : 'font-label text-[11px] font-semibold uppercase tracking-[1.2px] text-ink-muted'
                }>
                Save
              </Text>
            </Pressable>
          </View>
        </Block>
      </View>

      {days.length === 0 ? (
        <View className="mt-6">
          <Block device="plate">
            <SectionLabel label="Entries" />
            <Text className="mt-2.5 font-serif text-[15px] italic leading-5 text-ink-muted">
              No entries yet.
            </Text>
          </Block>
        </View>
      ) : (
        days.map((day) => (
          <View key={day.date} className="mt-6">
            <Block device="plate">
              <SectionLabel
                label={weekdayDate(day.date)}
                note={`${day.entries.length} ${day.entries.length === 1 ? 'entry' : 'entries'}`}
              />
              <View className="mt-1">
                {day.entries.map((entry, index) => (
                  <View key={entry.id}>
                    <Divider first={index === 0} />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: editing?.capture.id === entry.id }}
                      accessibilityLabel={`Entry at ${entry.time}. ${
                        editing?.capture.id === entry.id ? 'Close' : 'Edit'
                      }`}
                      onPress={() => toggleEdit(entry.id)}
                      className="flex-row gap-3 py-3 active:opacity-60">
                      <Text className="w-11 pt-1 font-mono text-[11px] text-ink-muted">
                        {entry.time}
                      </Text>
                      <Text className="flex-1 font-serif text-[15px] leading-6 text-ink">
                        {entry.text}
                      </Text>
                    </Pressable>
                    {editing?.capture.id === entry.id ? (
                      <CaptureEditor
                        key={entry.id}
                        capture={editing.capture}
                        units={editing.units}
                        onSave={(next) => {
                          const result = saveCaptureEdit(getDb(), editing, next);
                          if (!result.saved) return result.error;
                          setEditing(null);
                          reload();
                          return null;
                        }}
                        onCancel={() => setEditing(null)}
                      />
                    ) : null}
                  </View>
                ))}
              </View>
            </Block>
          </View>
        ))
      )}
    </Screen>
  );
}
