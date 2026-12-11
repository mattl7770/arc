import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Divider } from '@/components/ui/block';
import { UndoCountdown, UndoFade, useUndoDeadline } from '@/components/ui/undo-countdown';
import { palette } from '@/constants/theme';
import type { UndoWords } from '@/lib/nutrition/undo-store';

/**
 * The Undo row — what food logging says back after a removal or a combine
 * (owner, device, 2026-09-23: *"undo for removing a food"*).
 *
 * **It is the Log tab's water receipt, drawn again** (src/components/log/
 * quick-add-grid.tsx): a ruled row of the plate it sits in — a `Divider`, never
 * a second device — at the 44 pt floor, a 15 pt glyph for the thing acted on,
 * the sentence, and **Undo** in the label voice at the right. No toast and no
 * accent: the screen's pine stays where it is.
 *
 * **It fades after eight seconds** (owner, round 4 U1, 2026-12-11), with a thin
 * line under it shrinking to nothing over the time left
 * (src/components/ui/undo-countdown.tsx). An offer from the shared slot carries
 * its own `expiresAt` and the slot closes it; an Undo held in a screen's own
 * state passes `windowKey` (what identifies this removal) and `onExpire` (drop
 * it). Reduce Motion draws no line and no fade, and the Undo still closes. It
 * replaced a no-timer rule that read, on the phone, as a row that never left.
 *
 * **One voice change from the precedent, and why.** The water row is all mono
 * because `Logged 16 oz` is a measurement. `Removed Greek yogurt` is speech with
 * a food's name in it, so the sentence is serif and only its figure — `150
 * kcal` — is mono (00-design-spec.md §3: serif speaks, mono measures).
 *
 * **A refused Undo keeps the row and loses the button.** When the record moved
 * before the tap (src/lib/nutrition/undo-store.ts), the same row reads the
 * offer's `refusal` — *Could not put Greek yogurt back — the meal has changed
 * since.* — so the tap visibly did something: it was answered. No signal
 * colour: nothing biological went wrong.
 *
 * `first` drops the rule when the row opens a list of its own — the Eat tab's
 * empty day, where the meal just deleted was the only one.
 *
 * It takes an offer's WORDS, not the offer: the estimate review's draft Undo
 * (src/lib/nutrition/review-undo.ts) says the same sentence about a row that
 * was never saved, and holds no scope, no closures and nothing to refuse.
 */
export function UndoRow({
  offer,
  onUndo,
  first = false,
  windowKey,
  onExpire,
}: {
  offer: UndoWords;
  onUndo: () => void;
  first?: boolean;
  /** For an Undo in a screen's own state: what identifies this removal, so a
   *  new one restarts the window. Defaults to the row's words. */
  windowKey?: unknown;
  /** For an Undo in a screen's own state: drop it when the window ends. */
  onExpire?: () => void;
}) {
  const deadline = useUndoDeadline(
    windowKey ?? `${offer.said}|${offer.figure ?? ''}|${offer.refused ? 'refused' : ''}`,
    offer.expiresAt,
    onExpire
  );
  return (
    <UndoFade deadline={deadline}>
      <UndoRowBody offer={offer} onUndo={onUndo} first={first}>
        <UndoCountdown deadline={deadline} />
      </UndoRowBody>
    </UndoFade>
  );
}

/** The row without its window — hook-free, so a suite can walk its tree. */
export function UndoRowBody({
  offer,
  onUndo,
  first = false,
  children,
}: {
  offer: UndoWords;
  onUndo: () => void;
  first?: boolean;
  /** Drawn under the row: the window's line. */
  children?: ReactNode;
}) {
  return (
    <View className={first ? 'mt-2' : 'mt-3'}>
      <Divider first={first} />
      <View className="mt-2 min-h-[44px] flex-row items-center gap-3">
        <Ionicons name={offer.icon} size={15} color={palette.inkSecondary} />
        {offer.refused ? (
          <Text className="flex-1 py-2 font-serif text-[13px] leading-5 text-ink-secondary">
            {offer.refusal}
          </Text>
        ) : (
          <>
            <Text className="flex-1 font-serif text-[13px] leading-5 text-ink-secondary">
              {offer.said}
              {offer.figure ? (
                <Text className="font-mono text-[11px] text-ink-secondary">{` · ${offer.figure}`}</Text>
              ) : null}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={offer.spoken}
              onPress={onUndo}
              className="min-h-[44px] items-center justify-center px-2 active:opacity-60">
              <Text className="font-label text-[12px] font-semibold text-ink">Undo</Text>
            </Pressable>
          </>
        )}
      </View>
      {children}
    </View>
  );
}
