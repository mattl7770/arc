import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Animated, Easing, View } from 'react-native';

import { palette } from '@/constants/theme';
import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { UNDO_WINDOW_MS } from '@/lib/nutrition/undo-store';

/**
 * The Undo window, drawn (owner, round 4 U1, 2026-12-11: *"every Undo fades
 * after 8 seconds, with a thin shrinking line"*).
 *
 * {@link UndoWindow} wraps an Undo receipt. An offer from the shared slot
 * carries its own `expiresAt` (src/lib/nutrition/undo-store.ts closes it
 * then); an Undo held in a screen's own state has none, so its eight seconds
 * start when `windowKey` is first drawn (and again when it changes), and
 * `onExpire` is called at the end for the screen to drop it.
 *
 * Under the receipt, a 1 pt rule shrinks from full width to nothing over the
 * time left: muted ink, never the accent, because it is chrome and the
 * screen's pine stays where it is. The receipt fades over its last 300 ms
 * rather than being cut.
 *
 * **Reduce Motion** draws neither the line nor the fade; the Undo still closes
 * on time. The window is the rule, the motion only shows it.
 *
 * Every clock read happens in an effect, never in render (the React Compiler's
 * purity rule), so the deadline is computed where the timers are started.
 */

/** The fade at the end of the window. */
export const UNDO_FADE_MS = 300;

export function UndoWindow({
  windowKey,
  expiresAt,
  onExpire,
  off = false,
  fade = true,
  children,
}: {
  /** What identifies the write being offered back; a new key, a new window. */
  windowKey: unknown;
  /** The slot's own deadline (epoch ms), when the offer has one. */
  expiresAt?: number;
  /** Drop the Undo when its window ends (a screen-held Undo). */
  onExpire?: () => void;
  /** Draw the children alone, with no window: a receipt with nothing to undo. */
  off?: boolean;
  /** False to draw the line alone and leave the row standing (grocery: the
   *  check-off commits, and the row leaves the list on its own). */
  fade?: boolean;
  children?: ReactNode;
}) {
  const reduce = useReduceMotion();
  const [left] = useState(() => new Animated.Value(1));
  const [opacity] = useState(() => new Animated.Value(1));
  const expire = useRef(onExpire);
  useEffect(() => {
    expire.current = onExpire;
  });

  useEffect(() => {
    if (off) return;
    const deadline = expiresAt ?? Date.now() + UNDO_WINDOW_MS;
    const remaining = Math.max(0, deadline - Date.now());
    const timer = setTimeout(() => expire.current?.(), remaining);
    left.setValue(Math.min(1, remaining / UNDO_WINDOW_MS));
    opacity.setValue(1);
    const runs: Animated.CompositeAnimation[] = [];
    if (!reduce) {
      runs.push(
        Animated.timing(left, {
          toValue: 0,
          duration: remaining,
          easing: Easing.linear,
          useNativeDriver: false,
        })
      );
      if (fade) {
        runs.push(
          Animated.sequence([
            Animated.delay(Math.max(0, remaining - UNDO_FADE_MS)),
            Animated.timing(opacity, {
              toValue: 0,
              duration: Math.min(UNDO_FADE_MS, remaining),
              useNativeDriver: true,
            }),
          ])
        );
      }
    }
    for (const run of runs) run.start();
    return () => {
      clearTimeout(timer);
      for (const run of runs) run.stop();
    };
  }, [windowKey, expiresAt, off, fade, reduce, left, opacity]);

  if (off) return <>{children}</>;
  const line = reduce ? null : (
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
  return (
    <Animated.View style={fade ? { opacity } : undefined}>
      {children}
      {line}
    </Animated.View>
  );
}
