import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Animated, Easing, View } from 'react-native';

import { palette } from '@/constants/theme';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { UNDO_WINDOW_MS } from '@/lib/nutrition/undo-store';

/**
 * The Undo window, drawn (owner, round 4 U1, 2026-12-11: *"every Undo fades
 * after 8 seconds, with a thin shrinking line"*).
 *
 * - {@link useUndoDeadline} — when this Undo closes. An offer from the shared
 *   slot carries its own `expiresAt` (src/lib/nutrition/undo-store.ts closes it
 *   then); an Undo held in a screen's own state has none, so its window starts
 *   when it is first drawn under `windowKey` and `onExpire` is called at the
 *   end, for the screen to drop it.
 * - {@link UndoCountdown} — a 1 pt rule under the row that shrinks from full
 *   width to nothing over the time left. Muted ink, never the accent: it is
 *   chrome, and the screen's pine stays where it is.
 * - {@link UndoFade} — the row's last 300 ms, faded out rather than cut.
 *
 * **Reduce Motion** draws neither the line nor the fade; the Undo still closes
 * on time. The window is the rule, the motion only shows it.
 */

/** The fade at the end of the window. */
export const UNDO_FADE_MS = 300;

/**
 * When this Undo closes (epoch ms). `expiresAt` wins when the offer carries
 * one; otherwise the window starts the first time `windowKey` is drawn and
 * restarts when it changes. `onExpire` is called once at the deadline.
 */
export function useUndoDeadline(
  windowKey: unknown,
  expiresAt?: number,
  onExpire?: () => void
): number {
  const [start, setStart] = useState(() => ({ key: windowKey, at: Date.now() }));
  if (start.key !== windowKey) {
    // A new Undo under the same row: its own eight seconds.
    setStart({ key: windowKey, at: Date.now() });
  }
  const deadline = expiresAt ?? start.at + UNDO_WINDOW_MS;
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });
  useEffect(() => {
    const handle = setTimeout(() => expire.current?.(), Math.max(0, deadline - Date.now()));
    return () => clearTimeout(handle);
  }, [deadline]);
  return deadline;
}

/** The thin line, shrinking to nothing at `deadline`. Nothing under Reduce Motion. */
export function UndoCountdown({ deadline }: { deadline: number }) {
  const reduce = useReduceMotion();
  const left = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce) return;
    const remaining = Math.max(0, deadline - Date.now());
    left.setValue(Math.min(1, remaining / UNDO_WINDOW_MS));
    const run = Animated.timing(left, {
      toValue: 0,
      duration: remaining,
      easing: Easing.linear,
      useNativeDriver: false,
    });
    run.start();
    return () => run.stop();
  }, [deadline, reduce, left]);
  if (reduce) return null;
  return (
    <View className="h-px w-full" accessibilityElementsHidden importantForAccessibility="no">
      <Animated.View
        style={{
          height: 1,
          backgroundColor: palette.inkMuted,
          width: left.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
        }}
      />
    </View>
  );
}

/** The row itself, faded out over the window's last {@link UNDO_FADE_MS}. */
export function UndoFade({ deadline, children }: { deadline: number; children: ReactNode }) {
  const reduce = useReduceMotion();
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    opacity.setValue(1);
    if (reduce) return;
    const remaining = Math.max(0, deadline - Date.now());
    const run = Animated.sequence([
      Animated.delay(Math.max(0, remaining - UNDO_FADE_MS)),
      Animated.timing(opacity, {
        toValue: 0,
        duration: Math.min(UNDO_FADE_MS, remaining),
        useNativeDriver: true,
      }),
    ]);
    run.start();
    return () => run.stop();
  }, [deadline, reduce, opacity]);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

/**
 * A whole Undo receipt with its window: the children faded at the end and the
 * line drawn under them. For the receipts that are not an `UndoRow` (the Log
 * tab's water row, the quick-log box): `windowKey` names the write being
 * offered back, `onExpire` drops it. `off` draws the children alone, with no
 * window, for a receipt that has nothing to undo.
 */
export function UndoWindow({
  windowKey,
  expiresAt,
  onExpire,
  off = false,
  children,
}: {
  windowKey: unknown;
  expiresAt?: number;
  onExpire?: () => void;
  off?: boolean;
  children: ReactNode;
}) {
  const deadline = useUndoDeadline(windowKey, expiresAt, off ? undefined : onExpire);
  if (off) return <>{children}</>;
  return (
    <UndoFade deadline={deadline}>
      {children}
      <UndoCountdown deadline={deadline} />
    </UndoFade>
  );
}
