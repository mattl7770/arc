import { memo, type ReactElement, type ReactNode, type Ref, useMemo } from 'react';
import {
  type RefreshControlProps,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  type Edge,
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { LiveSessionBar, useScreenSession } from '@/components/exercise/session-bar';
import { paperGrid, palette } from '@/constants/theme';

/**
 * One rule of the drafting grid. Ink at FULL alpha — the strength is
 * `paperGrid.opacity` on the group above, which keeps the dial in one place. Do
 * not name the percentage here; it has moved once already (0.06 → 0.20,
 * 2026-08-10) and a second copy of it just goes stale.
 *
 * 1pt wide, not `StyleSheet.hairlineWidth`. The mockup's rule is 1 CSS px and
 * the retired PNG baked 1pt at every density; a hairline would be a third of
 * that on an @3x phone and would land the texture back under threshold, which
 * is the exact failure this layer has already had twice.
 */
const rule = {
  position: 'absolute',
  backgroundColor: palette.ink,
} as const;

const styles = StyleSheet.create({
  vertical: { ...rule, top: 0, bottom: 0, width: 1 },
  horizontal: { ...rule, left: 0, right: 0, height: 1 },
});

/**
 * The printed sheet, on its own — the grid layer lifted out of {@link Screen} so
 * that a root which *cannot* use `Screen` can still print it.
 *
 * Six full-screen surfaces build their own root and so bypass `Screen`
 * entirely: the Coach tab (it needs a `KeyboardAvoidingView` wrapping a docked
 * composer, which `Screen`'s scroll/gutter contract cannot express), the three
 * native `Modal`s (mode picker, exercise picker, routine picker), the app-lock
 * screen and the error boundary. Before this existed the grid lived inline in
 * `Screen`, so five of six tabs had the texture and Coach did not — a whole tab
 * on visibly different stock.
 *
 * **One implementation, one dial.** Both `Screen` and every bypassing root
 * render this, so `paperGrid.opacity` in `src/constants/theme.ts` stays the only
 * place the texture is tuned.
 *
 * **How to place it:** first child of a root `View` that carries `bg-paper` and
 * NO padding, sitting *outside* the SafeAreaView so the grid runs edge to edge
 * with no seam at the status-bar inset, and outside any ScrollView so the paper
 * stays fixed while content moves over it.
 *
 * (This used to justify the no-padding rule by claiming "Yoga insets
 * absolutely-positioned children by the parent's padding, unlike CSS". **That
 * is false in this RN version whenever an inset is defined.**
 * `ReactCommon/yoga/yoga/algorithm/AbsoluteLayout.cpp` offsets by
 * `position + border + margin`; padding enters only through the static-position
 * helpers, which are reached when NO inset is given at all. `absoluteFill`
 * defines all four, so this layer fills a padded parent edge to edge anyway.
 * The no-padding rule stands on the two reasons above — the status-bar seam and
 * the scroll — not on that one. Recorded rather than deleted because
 * `HatchCap` and `CornerTicks` in ./block.tsx both rely on the TRUE behaviour to
 * land on the edges they bracket, and "correcting" them to match the false claim
 * would push both marks inside those edges.)
 *
 * **Why plain Views and not an image.** This shipped twice as
 * `<Image resizeMode="repeat">` over a 9pt tile and **never once rendered on the
 * owner's device** — through an opacity recalibration and a Metro cache clear
 * alike. `repeat` is the least-exercised resize mode on iOS and the diagnosis
 * never converged, so the layer was rewritten as something that cannot fail:
 * absolutely-positioned 1pt `View`s, one per rule. Certainty beats elegance for
 * a texture that has already cost three rounds.
 *
 * **The node count is the price.** At `paperGrid.pitch` = 9 that is 42v + 75h =
 * 117 Views on a 375 × 667 SE, 44 + 95 = **139** on a 393 × 852 iPhone 16, and
 * 49 + 107 = 156 on a 440 × 956 Pro Max. Affordable *because this layer is
 * inert*: it derives from nothing but the window size, so it mounts once per
 * root and never re-renders, never measures, never animates, and never
 * scrolls — Core Animation caches the group and each frame costs a composite of
 * flat sublayers. If it ever needs to be cheaper the pitch is now a live
 * constant rather than PNG geometry, so doubling it to 18 halves the count with
 * a one-number edit.
 *
 * Group `opacity` on the wrapper (rather than a translucent ink per rule) is
 * also what keeps the crossings honest: verticals and horizontals overlap at
 * every intersection, and two translucent rules stacked would darken to ~0.36
 * and print a dot lattice. iOS composites the group once, so every rule and
 * every crossing lands at the same weight the tile used to have.
 *
 * `pointerEvents="none"` + `accessibilityElementsHidden` keep it inert to touch
 * and invisible to VoiceOver — it is stock, not content.
 */
export const PaperGrid = memo(function PaperGrid() {
  const { width, height } = useWindowDimensions();

  // Offsets, not counts — the map below needs the coordinate anyway, and a
  // stable `x`/`y` key beats an index when a rotation changes the array length.
  const { columns, rows } = useMemo(() => {
    const next = { columns: [] as number[], rows: [] as number[] };
    for (let x = 0; x < width; x += paperGrid.pitch) next.columns.push(x);
    for (let y = 0; y < height; y += paperGrid.pitch) next.rows.push(y);
    return next;
  }, [width, height]);

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      style={[StyleSheet.absoluteFill, { opacity: paperGrid.opacity }]}>
      {columns.map((x) => (
        <View key={`v${x}`} style={[styles.vertical, { left: x }]} />
      ))}
      {rows.map((y) => (
        <View key={`h${y}`} style={[styles.horizontal, { top: y }]} />
      ))}
    </View>
  );
});

/**
 * The root of a full-screen native `Modal` — the sheet, the grid, **its own
 * safe-area provider**, and the inset itself.
 *
 * ## The bug this exists to fix (owner, on device: *"the back button is not
 * accessible because it is too high up on the screen"*)
 *
 * `SafeAreaView` from react-native-safe-area-context v5 is a NATIVE view, not a
 * JS component reading React context. `RNCSafeAreaViewComponentView.findNearestProvider`
 * walks **`self.superview`** — the UIKit hierarchy — looking for an
 * `RNCSafeAreaProviderComponentView`, and falls back to `self` when it finds
 * none. An RN `Modal` on iOS presents its own `UIViewController`, so the React
 * children mount into a view tree that is **not a descendant of the app root**:
 * the provider react-navigation installs around the Stack is in the React tree
 * and unreachable in the native one. The walk therefore ends at `self`.
 *
 * That fallback has no update path. The insets are read in `didMoveToWindow` and
 * in `finalizeUpdates`, and refreshed only on the `RNCSafeAreaDidChange`
 * notification — which is posted by a *provider* and never by `self`. Unlike the
 * provider, the safe-area VIEW does not implement `safeAreaInsetsDidChange` and
 * has no "wait until the frame is non-zero" retry (the provider has both:
 * `RNCSafeAreaProvider.invalidateSafeAreaInsets`, and its comment says exactly
 * why). So a `SafeAreaView` inside a Modal latches whatever UIKit had for it at
 * attach time — zero, since the presentation has not laid it out yet — and never
 * corrects. The top padding is 0, `pt-2` is the whole offset, and the close
 * control sits eight points from the physical top of the screen: under the
 * status bar, behind the Dynamic Island, unreachable.
 *
 * **The fix is a provider inside the Modal, not a hand-tuned padding.** A real
 * `RNCSafeAreaProvider` in the modal's own native hierarchy gives the view below
 * it a live source that measures, retries and posts. `SafeAreaProvider` also
 * seeds itself from the parent context, so the first frame already carries the
 * app's insets rather than flashing at zero. Nothing here is a magic number, and
 * the value stays correct across rotation and a keyboard.
 *
 * All three of ARC's chooser modals had this — the Log sheet the owner reported,
 * Home's mode picker, and the exercise picker — so it lives here once. The app
 * lock's Modal is immune only by accident: it centres its content and asks for
 * no inset at all.
 *
 * **What it does NOT supply:** the `px-5` gutter. A modal's header and its
 * scroll body take the gutter separately (the paper must run edge to edge behind
 * both), so imposing one here would double it at every call site.
 *
 * ## The close control goes on the LEADING edge (owner, 2026-08-25)
 *
 * *"Make them match on the leading edge."* The Log sheet and the exercise picker
 * put dismissal on the left; Home's mode picker put it in the trailing corner,
 * so the two modals a reader is most likely to open in one session disagreed
 * about where the way out is. The leading edge wins because that is where every
 * pushed screen in the app already puts its back chevron
 * ({@link StackHeader}) — and the owner, reporting the Log sheet's inset bug,
 * called the control *"the back button"*. It should be under the thumb that
 * reaches for one.
 *
 * The control is {@link StackHeader}'s, verbatim, so the glyph lands on the same
 * optical x as every other screen's:
 *
 * ```tsx
 * <View className="flex-row items-center gap-1 px-5 pt-2">
 *   <Pressable accessibilityRole="button" accessibilityLabel="Close"
 *     onPress={close} hitSlop={8}
 *     className="-ml-3 h-11 w-11 items-center justify-center active:opacity-60">
 *     <Ionicons name="close" size={22} color={palette.ink} />
 *   </Pressable>
 *   <Text className="flex-1 font-serif text-lg font-semibold text-ink">Title</Text>
 * </View>
 * ```
 *
 * `-ml-3` is load-bearing and is not a taste call: the 44×44 target is grown
 * around a 22pt glyph, and −12 is what keeps the glyph where a 36pt target used
 * to put it. The title takes `flex-1` so a long one wraps beside the control
 * instead of pushing it off the gutter.
 *
 * **A modal that cannot be dismissed has no such control, correctly** — the app
 * lock (`app/_layout.tsx`) centres its content and offers no way out but the
 * state machine, and must not grow one.
 */
export function ModalScreen({
  children,
  edges = ['top', 'bottom'],
}: {
  children: ReactNode;
  edges?: readonly Edge[];
}) {
  return (
    <View className="flex-1 bg-paper">
      {/* Outside the SafeAreaView so the stock runs edge to edge with no seam at
          the inset, and outside every ScrollView below: the paper is fixed and
          the content moves over it. Same placement rule as `Screen`. */}
      <PaperGrid />
      <SafeAreaProvider>
        <SafeAreaView edges={edges} className="flex-1">
          {children}
        </SafeAreaView>
      </SafeAreaProvider>
    </View>
  );
}

type ScreenProps = {
  children: ReactNode;
  /**
   * Wrap the content in a ScrollView. Leave off for screens that own their own
   * virtualised list — nesting a FlatList inside a ScrollView breaks recycling.
   */
  scroll?: boolean;
  /**
   * Safe-area edges to inset. Defaults to top only — tab screens let the tab bar
   * own the bottom. Stack-pushed screens with a bottom action (e.g. the metric
   * keypad) have no tab bar, so they pass `['top', 'bottom']` to keep the action
   * clear of the home indicator.
   */
  edges?: readonly Edge[];
  /**
   * The scroll view itself, for the one screen that has to move to a place on
   * arrival: the protocol editor opens at the item a mission row came from
   * (app/protocol-edit.tsx). Only meaningful with `scroll`.
   */
  scrollRef?: Ref<ScrollView>;
  /**
   * Pull-to-refresh for the scroll view (Home's sync-everything, round 4 K3).
   * Only meaningful with `scroll`.
   */
  refreshControl?: ReactElement<RefreshControlProps>;
};

/**
 * The one container every screen sits in: safe-area aware, the Conformed Set
 * sheet as its background, and one consistent horizontal gutter.
 *
 * **The contract:** Screen supplies `bg-paper` (#E7E4DA — the sheet), the paper
 * grid printed on it, and the `px-5` gutter. Screens must never re-declare any
 * of the three; a second `px-5` inside doubles the gutter, a `bg-paper`
 * re-declaration is the kind of thing that survives the next palette change and
 * quietly goes stale, and a `bg-paper` laid over this container hides the grid.
 * Blocks that want to sit ON the sheet just render — the sheet is already there
 * (docs/design-research/implementation/00-design-spec.md §2, §4).
 *
 * **The grid is the sheet, not a section.** It is drawn under everything, and it
 * does NOT scroll: the paper is the fixed thing and the content moves over it,
 * exactly as in the mockup where `--paper-grid` lives on the screen and not on
 * the content. It sits outside the SafeAreaView so it runs edge to edge with no
 * seam at the status-bar inset, and it is inert to touch. The layer itself is
 * {@link PaperGrid} above — exported because six full-screen surfaces build
 * their own root and would otherwise be the only bare stock in the app.
 * Calibration and how to change it: `paperGrid` in `src/constants/theme.ts`.
 *
 * Sections are separated by whitespace, not by rules: in this design rules
 * enclose objects (a plate edge, the rows of one list), never the page. That is
 * why this container draws nothing else at all.
 *
 * ## The scroll view keeps the focused field off the keyboard
 *
 * `automaticallyAdjustKeyboardInsets` is half of the fix to the owner's report
 * that the water goal *"you can't see the number while you type it"*. Without
 * it a `TextInput` low on a long screen stays exactly where it is when the
 * keyboard rises over it: the field, its value and its Save button are all
 * behind the keyboard, and no amount of scrolling reaches them because the
 * content ends above the keyboard's top edge.
 *
 * The prop does two things on iOS, both in
 * `RCTScrollViewComponentView._keyboardWillChangeFrame`: it grows
 * `contentInset.bottom` by the overlap so the tail of the screen can be scrolled
 * clear, and — when the first responder's own rect ends below the keyboard — it
 * animates `contentOffset` by the difference, which is what puts the field back
 * on screen without the screen asking. A confirm control **beside** the field
 * (same row, same height) rides up with it; one placed in a row *underneath* the
 * field does not, which is why the editors here keep Save on the field's row.
 *
 * It is set here rather than per screen because six screens that build their own
 * ScrollView (workout-log/-live/-import, screening-form, appointment-form and
 * the log sheet) already set it, and every screen that did NOT was one using
 * this container. Screens without a `TextInput` pay nothing: the handler only
 * fires on a keyboard notification, and no field means no keyboard.
 *
 * The other half — being able to DISMISS a number pad, which has no return key
 * at all — is `KEYPAD_DONE` in ./keyboard.ts.
 *
 * `keyboardShouldPersistTaps="handled"` is the third path out: a tap on any
 * non-touchable part of the sheet dismisses the keyboard, while a tap that a
 * child handles still reaches that child.
 *
 * ## The one thing it draws: a workout in progress, at a pushed screen's foot
 *
 * While a live workout is open, a pushed screen ends in the session bar (item
 * 71, src/components/exercise/session-bar.tsx) — never on the live logger, and
 * never on a tab root, whose bar sits above the tab bar instead. It goes AFTER
 * the safe-area view, in the column, so the content (and the scroll view) ends
 * above it and the last row still scrolls clear. The bar then owns the bottom
 * inset: a screen that asked for the `bottom` edge has it dropped while the
 * bar is up, or the home indicator would be padded for twice.
 */
export function Screen({
  children,
  scroll = false,
  edges = ['top'],
  scrollRef,
  refreshControl,
}: ScreenProps) {
  const session = useScreenSession();
  const insets = useSafeAreaInsets();
  const contentEdges = session ? edges.filter((edge) => edge !== 'bottom') : edges;
  return (
    <View className="flex-1 bg-paper">
      <PaperGrid />
      <SafeAreaView edges={contentEdges} className="flex-1">
        {scroll ? (
          <ScrollView
            ref={scrollRef}
            refreshControl={refreshControl}
            className="flex-1"
            contentContainerClassName="grow px-5 pb-10"
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets>
            {children}
          </ScrollView>
        ) : (
          <View className="flex-1 px-5">{children}</View>
        )}
      </SafeAreaView>
      {session ? <LiveSessionBar session={session} inset={insets.bottom} /> : null}
    </View>
  );
}
