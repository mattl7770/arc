import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Block } from '@/components/ui/block';
import { Screen } from '@/components/ui/screen';
import { StackHeader } from '@/components/ui/stack-header';
import { palette } from '@/constants/theme';
import { looksLikeFoodOrder, orderDescription } from '@/lib/nutrition/share-order';
import { consumeIncomingShare, peekIncomingShare } from '@/lib/recipes/incoming-share';
import type { RecipeImportShare } from '@/lib/recipes/share-payload';

/**
 * Where a share-sheet delivery lands (round 4, L9; the owner: "share an order
 * to ARC from the share sheet -> meal estimate, restaurant looked up. Share
 * sheet needs a chooser"). Two doors, nothing written here:
 *
 * - **Food order** consumes the share and opens the meal estimate with it: a
 *   screenshot as the photo, text or a link as the description, each told it
 *   is an order (src/lib/nutrition/share-order.ts). The estimate's own review
 *   is still the only way to a write.
 * - **Recipe** opens recipe import, which consumes the share as it always has.
 *
 * The share is only PEEKED here, so either door finds it. Which door is first
 * (and takes the accent) is a hint from the share's words (`looksLikeFoodOrder`);
 * both are always offered.
 *
 * Surfaces: the summary of what arrived is a **margin** note; the two doors are
 * buttons. Accent budget: one, on the suggested door.
 */
export default function ShareChooseScreen() {
  const router = useRouter();
  const [share] = useState<RecipeImportShare | null>(() => peekIncomingShare());
  const foodFirst = looksLikeFoodOrder(share);

  const toFood = () => {
    const taken = consumeIncomingShare() ?? share;
    if (!taken) return;
    if (taken.kind === 'photo') {
      router.replace({ pathname: '/meal-estimate', params: { sharedPhoto: taken.uri } });
    } else if (taken.kind === 'text') {
      router.replace({
        pathname: '/meal-estimate',
        params: { describe: orderDescription(taken.text) },
      });
    } else if (taken.kind === 'url') {
      router.replace({
        pathname: '/meal-estimate',
        params: { describe: orderDescription(taken.url) },
      });
    }
  };
  const toRecipe = () => router.replace('/recipe-import');

  const what =
    share === null
      ? 'Nothing usable came through with this share.'
      : share.kind === 'photo'
        ? 'An image was shared.'
        : share.kind === 'url'
          ? 'A link was shared.'
          : share.kind === 'video'
            ? 'A video was shared. ARC can’t read food or a recipe from a video.'
            : 'Some text was shared.';
  const foodPossible = share !== null && share.kind !== 'video';

  const door = (kind: 'food' | 'recipe', accent: boolean) => {
    const food = kind === 'food';
    const disabled = food && !foodPossible;
    return (
      <Pressable
        key={kind}
        accessibilityRole="button"
        accessibilityLabel={food ? 'Log it as a food order' : 'Import it as a recipe'}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={food ? toFood : toRecipe}
        className={
          accent && !disabled
            ? 'mt-3 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn bg-pine py-3 active:opacity-70'
            : 'mt-3 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn border border-hairline py-3 active:opacity-60'
        }>
        <Ionicons
          name={food ? 'restaurant-outline' : 'book-outline'}
          size={18}
          color={accent && !disabled ? palette.pineOn : palette.inkSecondary}
        />
        <Text
          className={
            accent && !disabled
              ? 'font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-pine-on'
              : 'font-label text-[13px] uppercase tracking-[1.2px] text-ink'
          }>
          {food ? 'Food order' : 'Recipe'}
        </Text>
      </Pressable>
    );
  };

  return (
    <Screen scroll>
      <View className="pt-2">
        <StackHeader title="Shared to ARC" />
      </View>
      <View className="mt-4">
        <Block device="margin">
          <Text className="font-serif text-[15px] leading-6 text-ink-secondary">{what}</Text>
          <Text className="mt-2 font-serif text-[14px] leading-6 text-ink-muted">
            A food order is estimated as a meal, with the restaurant looked up. A recipe goes to
            your recipe book. Nothing is saved until you review it.
          </Text>
        </Block>
      </View>
      <View className="mt-4">
        {foodFirst
          ? [door('food', true), door('recipe', false)]
          : [door('recipe', true), door('food', false)]}
      </View>
    </Screen>
  );
}
