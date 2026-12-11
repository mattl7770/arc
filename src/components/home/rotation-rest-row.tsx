import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable, Text, View } from 'react-native';

import { palette } from '@/constants/theme';
import type { RotationToday } from '@/lib/db/repositories/rotations';
import { restLine } from '@/lib/home/rotation-view';

/**
 * A rotation a rest-day pick took off today (round 4, P2) — an UNCOUNTED line,
 * like a Coach item: no checkbox, never in "N of M", never in adherence (there
 * is no row; the session waits for the next day). Its tap is the chooser, so
 * the rest day is changed back with one tap. No accent, no signal colour.
 */
export function RotationRestRow({
  rotation,
  onChoose,
}: {
  rotation: RotationToday;
  onChoose: (rotation: RotationToday) => void;
}) {
  const line = restLine(rotation);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${line.title}, ${line.note}${line.why ? `, ${line.why}` : ''}. Change`}
      onPress={() => onChoose(rotation)}
      className="min-h-[44px] flex-row gap-3 py-3 active:opacity-60">
      <View className="h-[22px] w-[22px] items-center justify-center pt-0.5">
        <Ionicons name="pause-outline" size={14} color={palette.inkMuted} />
      </View>
      <View className="flex-1">
        <View className="flex-row items-baseline gap-2">
          <Text numberOfLines={1} className="flex-1 font-serif text-[14px] leading-5 text-ink">
            {line.title}
          </Text>
          <Text
            numberOfLines={1}
            className="font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
            {line.note}
          </Text>
        </View>
        {line.why ? (
          <Text className="mt-1 font-serif text-[13px] italic leading-5 text-ink-secondary">
            {`Coach: ${line.why}`}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
