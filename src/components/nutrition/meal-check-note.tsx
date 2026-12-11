import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Block } from '@/components/ui/block';
import { getDb } from '@/lib/db/client';
import {
  clearEstimateCheck,
  type EstimateCheck,
  markEstimateCheckSeen,
} from '@/lib/nutrition/meal-check';

/**
 * The meal screen's half of round 4's L7: opening a meal the offline queue
 * filled in takes the Eat row's check mark off, and any question the estimator
 * asked waits here. **Answer** opens Adjust over the meal's own items with the
 * questions on top (app/meal-revise.tsx, `check=1`); **Dismiss** keeps the
 * meal as it is.
 *
 * Its own file so the meal screen carries one line for it. Renders nothing on
 * an ordinary meal, which is nearly every meal.
 */
export function MealCheckNote({ mealId }: { mealId: string }) {
  const router = useRouter();
  const [check, setCheck] = useState<EstimateCheck | null>(null);

  // Seen on open — and again on each return, so a review saved on Adjust
  // (which clears the column) takes the note away.
  useFocusEffect(
    useCallback(() => {
      try {
        setCheck(markEstimateCheckSeen(getDb(), mealId));
      } catch (error) {
        console.warn('[meal-check] could not read the check', error);
      }
    }, [mealId])
  );

  if (check === null || check.questions.length === 0) return null;
  const count = check.questions.length;

  return (
    <View className="mt-4">
      <Block device="margin">
        <Text className="font-serif text-[13px] leading-5 text-ink-secondary">
          {count === 1
            ? `Estimated while you were offline. It had a question: ${check.questions[0]!.ask}`
            : `Estimated while you were offline. It had ${count} questions.`}
        </Text>
        <View className="mt-2 flex-row gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Answer the estimate's questions"
            onPress={() =>
              router.push({ pathname: '/meal-revise', params: { id: mealId, check: '1' } })
            }
            className="min-h-[44px] flex-1 items-center justify-center rounded-btn border border-hairline active:bg-paper-dim">
            <Text className="font-label text-[12px] font-semibold uppercase tracking-[1.2px] text-ink">
              Answer
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss the estimate's questions"
            onPress={() => {
              try {
                clearEstimateCheck(getDb(), mealId);
              } catch (error) {
                console.warn('[meal-check] could not dismiss', error);
              }
              setCheck(null);
            }}
            className="min-h-[44px] flex-1 items-center justify-center rounded-btn border border-hairline active:bg-paper-dim">
            <Text className="font-label text-[12px] font-semibold uppercase tracking-[1.2px] text-ink">
              Dismiss
            </Text>
          </Pressable>
        </View>
      </Block>
    </View>
  );
}
