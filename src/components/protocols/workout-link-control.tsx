/**
 * Which saved workout a training item IS, or which saved workouts it rotates
 * through (round 4, C1 and P1). Drawn under the cadence in the item editor of
 * a training block only.
 *
 *   - **One workout** (C1): tapping the row on Home, or its reminder, opens the
 *     logger on that workout, and finishing it ticks the row.
 *   - **A rotation** (P1): two or more workouts in order. ARC shows the next
 *     one in order on each day the cadence lands (a missed one waits); the
 *     Coach may pick another, or a rest day, with a reason, and so may he.
 *
 * Collapsed to one label-voice line that states the link, like the cadence
 * control, so an unlinked item costs one line.
 */
import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Chip } from '@/components/ui/chip';
import { palette } from '@/constants/theme';
import {
  addSession,
  linkWorkout,
  moved,
  removeSession,
  type EditItem,
} from '@/lib/protocols/edit-form';

export type RoutineChoice = { id: string; name: string };

/** The one line that states what the item is linked to. */
export function workoutLinkLabel(item: EditItem, nameOf: (id: string) => string | null): string {
  if (item.sessions.length > 0) {
    return `Rotation · ${item.sessions.map((s) => nameOf(s.routine_id) ?? s.title).join(' → ')}`;
  }
  if (item.routineId) return `Workout · ${nameOf(item.routineId) ?? 'deleted workout'}`;
  return 'No saved workout';
}

export function WorkoutLinkControl({
  item,
  routines,
  mint,
  onChange,
}: {
  item: EditItem;
  routines: RoutineChoice[];
  mint: () => string;
  onChange: (patch: Partial<EditItem>) => void;
}) {
  const [open, setOpen] = useState(false);
  const nameOf = (id: string) => routines.find((r) => r.id === id)?.name ?? null;
  const label = workoutLinkLabel(item, nameOf);
  const rotating = item.sessions.length > 0;

  return (
    <View className="mt-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${label}. ${open ? 'Close' : 'Change'}`}
        onPress={() => setOpen((o) => !o)}
        className="min-h-[44px] flex-row items-center gap-2 py-2 active:opacity-60">
        <Text
          numberOfLines={1}
          className="flex-1 font-label text-[10px] uppercase tracking-[0.5px] text-ink-secondary">
          {label}
        </Text>
        <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={14} color={palette.inkMuted} />
      </Pressable>

      {open ? (
        <View>
          {routines.length === 0 ? (
            <Text className="font-serif text-[12px] leading-4 text-ink-muted">
              No saved workouts yet. Save one in Train first.
            </Text>
          ) : null}

          {!rotating && routines.length > 0 ? (
            <>
              <Text className="font-serif text-[12px] leading-4 text-ink-muted">
                Tapping this item on Home opens the workout. Finishing it ticks the item.
              </Text>
              <View className="mt-2 flex-row flex-wrap gap-2">
                {routines.map((routine) => (
                  <Chip
                    key={routine.id}
                    label={routine.name}
                    compact
                    on={item.routineId === routine.id}
                    accessibilityLabel={`Link ${routine.name}`}
                    onPress={() =>
                      onChange(linkWorkout(item.routineId === routine.id ? null : routine.id))
                    }
                  />
                ))}
              </View>
            </>
          ) : null}

          {rotating ? (
            <View className="mt-1">
              <Text className="font-serif text-[12px] leading-4 text-ink-muted">
                In this order. ARC shows the next one; a missed one waits. The Coach may pick
                another or a rest day, and so can you.
              </Text>
              {item.sessions.map((session, index) => (
                <View key={session.id} className="flex-row items-center gap-1">
                  <Text className="w-6 font-mono text-[11px] text-ink-muted">{index + 1}</Text>
                  <Text numberOfLines={1} className="flex-1 font-serif text-[14px] text-ink">
                    {nameOf(session.routine_id) ?? session.title}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Move ${session.title} up`}
                    disabled={index === 0}
                    hitSlop={{ left: 8, right: 8 }}
                    onPress={() => onChange({ sessions: moved(item.sessions, index, -1) })}
                    className="h-11 w-7 items-center justify-center active:opacity-50">
                    <Ionicons name="chevron-up" size={16} color={palette.inkSecondary} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Move ${session.title} down`}
                    disabled={index === item.sessions.length - 1}
                    hitSlop={{ left: 8, right: 8 }}
                    onPress={() => onChange({ sessions: moved(item.sessions, index, 1) })}
                    className="h-11 w-7 items-center justify-center active:opacity-50">
                    <Ionicons name="chevron-down" size={16} color={palette.inkSecondary} />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${session.title}`}
                    onPress={() => onChange(removeSession(item, session.id))}
                    className="h-11 w-9 items-center justify-center active:opacity-50">
                    <Ionicons name="close" size={18} color={palette.inkMuted} />
                  </Pressable>
                </View>
              ))}
            </View>
          ) : null}

          {routines.length > 0 ? (
            <>
              <Text className="mt-3 font-label text-[10px] uppercase tracking-[0.5px] text-ink-muted">
                {rotating ? 'Add a session' : 'Or rotate through several'}
              </Text>
              <View className="mt-2 flex-row flex-wrap gap-2">
                {routines.map((routine) => (
                  <Chip
                    key={routine.id}
                    label={routine.name}
                    compact
                    on={false}
                    accessibilityLabel={`Add ${routine.name} to the rotation`}
                    onPress={() => onChange(addSession(item, routine, mint, nameOf))}
                  />
                ))}
              </View>
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
