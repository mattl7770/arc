import { useEffect, useState } from 'react';
import { AccessibilityInfo } from 'react-native';

/**
 * Whether iOS's Reduce Motion is on (Settings › Accessibility › Motion). False
 * until the first answer, and wherever the platform cannot say (the headless
 * render suite). Re-read when the owner changes it.
 */
export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let live = true;
    const info = AccessibilityInfo as Partial<typeof AccessibilityInfo> | undefined;
    void info
      ?.isReduceMotionEnabled?.()
      ?.then((on) => {
        if (live) setReduce(on === true);
      })
      .catch(() => undefined);
    const subscription = info?.addEventListener?.('reduceMotionChanged', (on: boolean) =>
      setReduce(on === true)
    );
    return () => {
      live = false;
      subscription?.remove();
    };
  }, []);
  return reduce;
}
