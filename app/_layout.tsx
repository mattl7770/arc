// Must be first: this is the stylesheet NativeWind compiles Tailwind into.
import '../global.css';

import {
  DefaultTheme,
  Stack,
  useNavigationContainerRef,
  useRouter,
  type Theme,
  ThemeProvider,
} from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { AppState, Modal } from 'react-native';

import { AppLockScreen } from '@/components/ui/app-lock-screen';
import { ErrorBoundary } from '@/components/ui/error-boundary';
import { navColors } from '@/constants/theme';
import { useAppLock } from '@/hooks/use-app-lock';
import { useGarminSyncRunner } from '@/hooks/use-garmin';
import { apiKeyStore } from '@/lib/ai/api-key-store';
import { coachPassStore } from '@/lib/ai/pass-store';
import { installSpendLedger } from '@/lib/ai/spend-store';
import { installUsagePolicy } from '@/lib/ai/usage-policy-store';
import { autoBackupIfDue } from '@/lib/backup/snapshot';
import { getDb } from '@/lib/db/client';
import { garminKeyStore } from '@/lib/garmin/key-store';
import { emitDataChanged } from '@/lib/events/data-changed';
import { isGarminSyncRunning, subscribeGarminSync } from '@/lib/garmin/sync';
import {
  registerForegroundHealthSync,
  subscribeHealthSync,
  syncHealthIfEnabled,
} from '@/lib/health/sync';
import { runMealPhotoSweep } from '@/lib/media/meal-photo-store';
import { runPendingEstimateSweep } from '@/lib/media/pending-estimate-store';
import { runProgressPhotoSweep } from '@/lib/media/progress-photo-store';
import { runRecipePhotoSweep } from '@/lib/media/recipe-photo-store';
import { readWorkoutDraft } from '@/lib/db/repositories/workout-drafts';
import { parseLiveDraft } from '@/lib/exercise/draft';
import {
  coachTapParams,
  configureNotificationPresentation,
  syncReminderNotifications,
} from '@/lib/notifications/reminders';
import {
  appNavigatorMounted,
  registerNotificationRouting,
  restTapTarget,
  type NavStateLike,
  type TapRouting,
} from '@/lib/notifications/taps';
import {
  QUICK_LOG_ROUTE,
  registerQuickLaunchRouting,
  type QuickLaunchRouting,
} from '@/lib/log/quick-launch';
import { runEstimateQueueDrain, startQueueRetryLoop } from '@/lib/nutrition/estimate-queue';
import { onForeground } from '@/lib/timezone/foreground';
import { useCoachPassRunner } from '@/hooks/use-coach-pass';

/**
 * Root layout.
 *
 * ARC is light-mode only: the Conformed Set (docs/project-status.md §3) treats
 * the bone drafting sheet as the identity, so there is no dark theme to switch
 * to — app.json pins userInterfaceStyle to "light" and this theme is
 * unconditional. `navColors` is read imperatively from src/constants/theme.ts,
 * which means this file does NOT follow a Tailwind change; it and
 * app/(tabs)/_layout.tsx must both be re-checked whenever the palette moves
 * (docs/design-research/implementation/01-rn-port-guide.md §2). Verified against
 * the Conformed Set: background and card are the sheet (#E7E4DA), border is the
 * hairline, primary is the one accent.
 *
 * No auth gate: ARC is single-user and local-first (no accounts). Access is
 * guarded by the Face ID / passcode app lock below (useAppLock, CLAUDE.md §2):
 * a locked cold start early-returns the lock screen so the Stack never mounts;
 * a re-lock after time in the background covers the mounted Stack with an
 * opaque overlay instead, so navigation state survives.
 * The whole tree sits under an ErrorBoundary because the data layer opens SQLite
 * synchronously and throws on failure.
 */
/**
 * The spend ledger's sink (src/lib/ai/spend-store.ts), installed when this
 * module loads — before any screen, pass or drain can make a model call — so
 * every billed round trip from any feature is recorded. At module scope, not
 * in an effect: an effect runs after the first render, and the first render
 * is not guaranteed to be before the first call.
 */
installSpendLedger(getDb);
/**
 * The usage level's reader (src/lib/ai/usage-policy-store.ts), installed at
 * module scope for the same reason. Until it is, every module reads Lean — the
 * floor — so a call made before it could only ever spend LESS than the level.
 */
installUsagePolicy(getDb);

const arcNavTheme: Theme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, ...navColors },
};

/**
 * **The anchor — what sits UNDER a route the app was deep-linked into.**
 *
 * This is the fix for the owner's *"after saving a recipe, sometimes the back
 * button doesn't work"* (backlog A2), and the bug was never in the save.
 *
 * `app/+native-intent.ts` redirects an `expo-sharing` delivery — share a reel
 * from Instagram to ARC — to `/recipe-import`. When that delivery COLD-STARTS
 * the app, expo-router builds the root stack from the deep link alone. Without
 * an anchor this layout's `initialRouteName` is `undefined`: `getLayoutNode`
 * only defaults it to a child whose name matches the layout's own GROUP, and
 * the root layout is not in a group. So the stack is exactly one route deep,
 * `[recipe-import]`. Saving the reviewed draft runs
 * `router.replace('/recipe-detail')`, which swaps that single entry for another
 * single entry — still one deep — and `StackHeader`'s `router.back()` then
 * dispatches a `GO_BACK` that react-navigation silently drops (expo-router's
 * `goBack` never checks `canGoBack`). A chevron that does nothing.
 *
 * **That is the whole of "sometimes."** The identical taps on the identical
 * screens work when ARC was still resident — a warm share navigates onto the
 * stack that already exists, tabs and all — and fail when iOS had reclaimed the
 * app in the background since the last use. Nothing about the recipe, the save
 * or the screen differs between the two runs, which is exactly why it read as
 * random.
 *
 * With the anchor, a deep-linked cold start mounts `(tabs)` underneath first,
 * so `back` always has somewhere to land. Declared app-wide on purpose: it is
 * equally true of a tapped reminder notification and of any deep link added
 * later, not only of the share extension.
 *
 * `anchor` is expo-router 57's spelling (`initialRouteName` is still read as a
 * fallback). The value must name a real child of this layout — an unknown one
 * throws while the route tree is built, which is the failure mode you want.
 */
export const unstable_settings = { anchor: '(tabs)' };

/** Is a live workout stored — what the hub's Resume offers? Never throws. */
function liveSessionStored(): boolean {
  try {
    return parseLiveDraft(readWorkoutDraft(getDb(), 'live')?.value ?? null) !== null;
  } catch {
    return false;
  }
}

export default function RootLayout() {
  // Face ID / passcode gate (CLAUDE.md §2: the app lock is the security
  // boundary). Must be the first hook so its synchronous enabled-check settles
  // before anything below decides what to render.
  const lock = useAppLock();
  const router = useRouter();

  // Boot side effects, all fire-and-forget:
  //  - hydrate the Coach's API key + model from the Keychain into the in-memory
  //    mirror (the store emits when values land, so the Coach screen re-renders
  //    from preview to connected);
  //  - reconcile OS notifications with the active reminders, so a daily/weekly
  //    nudge keeps firing across launches and a reminder changed while the app
  //    was closed is picked up. Self-reporting and best-effort: it no-ops when
  //    the notifications native module isn't in the running binary or permission
  //    isn't granted, and the in-app reminders list stands on its own either way;
  //  - pull fresh Apple Health data (throttled), and again whenever the app
  //    returns to the foreground — wearables written while ARC was closed are
  //    waiting in HealthKit. No-ops until enabled, and (on web/node, or a
  //    build predating the module) while the native module is absent;
  //  - sweep expired meal photos off disk and reconcile the rows against the
  //    files (0033). Once per app open is the right cadence for a disk-space
  //    policy — a session left in the foreground for days defers its sweep to
  //    the next launch, which costs a few hundred kilobytes and saves running a
  //    timer against the file system for the life of the process. Synchronous
  //    (the expo-file-system File API is) and total: it swallows everything,
  //    including a database that has not reached 0033;
  //  - reconcile the queued-estimate directory and DRAIN the offline estimate
  //    queue (0057, backlog C3) — an AI estimate made with no network is kept
  //    as a placeholder meal plus a request, and this is where the request is
  //    finally made. Runs on open and on every foreground, no-ops on the empty
  //    queue of an ordinary day, and never throws;
  //  - write the encrypted database snapshot if the last one is more than a day
  //    old, and again on every foreground — same shape as the health sync above
  //    and for the same reason: a durability net that needs a visit to Settings
  //    is a net nobody is under. Silent, throttled and re-entrancy-guarded
  //    inside `autoBackupIfDue`; the ciphertext lands in `Documents/backups/`,
  //    which deliberately DOES ride the iCloud device backup
  //    (docs/backups-subapp.md).
  useEffect(() => {
    // The foreground writers tell open screens to re-read (round 4, F2 —
    // src/lib/events/data-changed.ts). Eat, Log, Data and Train listen through
    // useLiveReload; a writer landing while one of them is open no longer
    // leaves it showing what was there before. The estimate drain fires its
    // own, inside runEstimateQueueDrain, so a Try again on the meal screen
    // announces too.
    const stopHealthAnnounce = subscribeHealthSync(() => emitDataChanged('health'));
    // The Garmin store emits when a pass starts and when it settles; only the
    // settle can have written anything.
    const stopGarminAnnounce = subscribeGarminSync(() => {
      if (!isGarminSyncRunning()) emitDataChanged('garmin');
    });
    // A backup writes no row a screen shows except Settings' "last backed up",
    // but it is a foreground writer and says so like the others.
    const backUpAndAnnounce = () => autoBackupIfDue(getDb()).then(() => emitDataChanged('backup'));
    // The estimate queue retries while ARC is open (round 4, F3): a meal logged
    // in a dead spot fills itself in once the signal is back, without leaving
    // the app. Stopped in the background — a drain nobody is present for helps
    // nobody — and started again on return.
    let stopQueueLoop: (() => void) | null = startQueueRetryLoop(getDb());
    const queueLoopSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        stopQueueLoop ??= startQueueRetryLoop(getDb());
      } else {
        stopQueueLoop?.();
        stopQueueLoop = null;
      }
    });
    // The cold-start estimate drain waits for the key (2026-10-21 review): the
    // drain's model calls read the mirror hydrate() fills from the Keychain, so
    // a drain started before it resolves failed every row as no_key and the
    // meal said "needs an API key" on a phone that has one. hydrate() swallows
    // its own failures; the second handler still drains if it ever rejects (the
    // rows then wait as no_key, honestly).
    void apiKeyStore.hydrate().then(
      () => runEstimateQueueDrain(getDb()),
      () => runEstimateQueueDrain(getDb())
    );
    // And the Garmin Personal API key (docs/wearables-subapp.md §26). The
    // runner below wakes when it lands, so a cold start syncs once it is read.
    void garminKeyStore.hydrate();
    runMealPhotoSweep(getDb());
    // And the recipe photo directory (0034). Same reconciliation, deliberately
    // NO expiry pass: a recipe photo is part of a document the owner keeps for
    // years, not evidence for one day's estimate.
    runRecipePhotoSweep(getDb());
    // And the progress-photo directory (0036). Same reconciliation, and the one
    // that goes furthest: no expiry pass AND no dangling-row deletion. A
    // progress photo's ROW is the record — its date, pose, notes and saved AI
    // readings — so a missing JPEG is reported and drawn as an authored empty,
    // never allowed to erase the history. See the sweep's own header.
    runProgressPhotoSweep(getDb());
    // And the queued-estimate directory (0057). One direction only: a file no
    // queue row claims is an orphan and goes, but a ROW whose file has vanished
    // keeps its row — it still carries the words and the meal, and the drainer
    // degrades it to a text request rather than deleting the user's meal over a
    // missing JPEG.
    runPendingEstimateSweep(getDb());
    // Show notifications that fire while ARC is open (iOS drops them silently
    // otherwise) and route a tapped one where it belongs, instead of dumping
    // the user on Home with no idea why the phone buzzed.
    configureNotificationPresentation();
    void syncReminderNotifications(getDb());
    void syncHealthIfEnabled(getDb());
    // Deferred off the first frames: the pass VACUUMs and encrypts the whole
    // database, and even with the seal yielding between chunks, boot is the one
    // moment the JS thread has no slack to give. Four seconds is past the
    // splash, past the first Home paint, and far inside the throttle's 24h
    // tolerance. The foreground listener below stays immediate — by then the
    // app is idle-resumed, not racing to first paint.
    const backupTimer = setTimeout(() => void backUpAndAnnounce(), 4000);
    // The timezone observer, and what a zone change has to re-anchor (0060).
    //
    // Registered HERE, above the health sync, and with its own subscription
    // rather than riding the backup's: the health pass windows its 14 days under
    // the CURRENT zone, and the Coach's landing signal reads today's rows, so
    // both want the row to already exist. Listener order is what gives them
    // that. It is a soft dependency — the signal is read from the row and not
    // from this call — so a resume that read first would fire the landing turn
    // on the next foreground rather than never.
    //
    // Guarded for the same reason the observer was guarded where it used to
    // live: a throw in an AppState handler is not caught by the error boundary
    // and would take the app down on resume.
    const timezoneSub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      try {
        onForeground(getDb());
      } catch (error) {
        console.warn('[timezone] could not record the offset', error);
      }
    });
    const stopHealthSync = registerForegroundHealthSync(getDb());
    // The backup's own foreground listener. It is written out here rather than
    // hidden behind a `registerForegroundBackup` helper because
    // `src/lib/backup/snapshot.ts` is imported by the headless suites, and the
    // health module only owns its AppState seam by paying for a guarded require
    // to keep react-native out of node. One subscription at the root costs
    // nothing and keeps that cost from being paid twice.
    const backupSub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      void backUpAndAnnounce();
      // The timezone observer used to ride this subscription. It moved out to
      // its own, registered ABOVE the health sync (see `timezoneSub` below the
      // effect's opening), because a zone change now has to be visible to the
      // health pass's windowing and the Coach's landing signal before either
      // runs — and a listener that is also doing the backup cannot promise that.
      // The backup and the drain stay here; nothing about them moved.

      // …and the offline estimate queue (0057, backlog C3). React Native has no
      // reconnect event without a netinfo dependency, and returning to the app
      // is the moment that matters anyway: a drain nobody is present for helps
      // nobody, and every drain is a no-op on the empty queue of an ordinary
      // day. Re-entrancy is guarded inside runEstimateQueueDrain.
      void runEstimateQueueDrain(getDb());
    });
    return () => {
      clearTimeout(backupTimer);
      timezoneSub.remove();
      stopHealthSync();
      backupSub.remove();
      queueLoopSub.remove();
      stopQueueLoop?.();
      stopHealthAnnounce();
      stopGarminAnnounce();
    };
  }, []);

  // Notification taps (round 3, items 59/75 — src/lib/notifications/taps.ts).
  //
  // A tap is QUEUED and delivered only when this layout can show it: the
  // lock's cover is down AND this layout's Stack is in the navigation state.
  // Routing it on arrival is what broke a locked cold start — the layout was
  // rendering only the lock screen, so the push reached expo-router's own
  // `__root` stack and mounted a SECOND copy of this layout over the first.
  // The gate is re-checked when the cover lifts (the effect below) and on
  // every navigation state change (the Stack's first commit after Face ID).
  //
  // `covered`, not `locked`: covered goes up the moment ARC is backgrounded
  // with the lock on, so a tap that brings it back after the relock window is
  // held even if its response reaches JS before the AppState handler has
  // decided to lock. A tap's side effects wait with it.
  const navRef = useNavigationContainerRef();
  const coveredRef = useRef(lock.covered);
  const tapsRef = useRef<TapRouting | null>(null);
  useEffect(() => {
    const taps = registerNotificationRouting({
      isReady: () =>
        !coveredRef.current &&
        navRef.isReady() &&
        appNavigatorMounted(navRef.getRootState() as NavStateLike | undefined),
      deliver: (route) => {
        // Active reminders live on the Coach tab (its RemindersCard), so both
        // kinds land there — but a reminder tap carries its id so the specific
        // reminder can be surfaced rather than dropped.
        //
        // 0064 (Coach notifications, owner's Q5): a CHECK-IN reminder and the
        // morning check-in make the Coach speak first. The tap only QUEUES that
        // — the runner below is the one place that knows whether the key is
        // loaded. A Coach nudge's own line goes into the thread as the Coach's
        // latest message before the tab opens, so it is there to reply to.
        //
        // What the tab does on arrival rides the params (`coachTapParams`): a
        // plain reminder's row is at the top; anything the Coach answers or
        // has just said lands at the END of the thread, so the tab goes there.
        if (route.kind === 'mission') {
          // A protocol item's own nudge (C10). It lands on HOME, not on
          // protocol-detail: the phone buzzed to say "do this", and Home is
          // where the row is ticked. The detail screen is a reference surface.
          // Round 4 (C1): an item linked to a saved workout opens the logger
          // on it instead — finishing it ticks the row. The logger resumes an
          // open session over the workout it is handed.
          if (route.routineId) {
            router.push({ pathname: '/workout-live', params: { routineId: route.routineId } });
            return;
          }
          router.push('/');
          return;
        }
        if (route.kind === 'rest') {
          // "Rest complete": back to the session it belongs to. Never a second
          // logger over the first — the draft slot has one owner.
          const target = restTapTarget(
            navRef.getRootState() as NavStateLike | undefined,
            liveSessionStored()
          );
          if (target.kind === 'resume') {
            router.push({ pathname: '/workout-live', params: { resume: '1' } });
          } else if (target.kind === 'return') {
            // By count, never by name: a pop to '/workout-live' stops at the
            // NEAREST one, which can be a past session's editor.
            router.dismiss(target.pops);
          }
          return;
        }
        if (route.kind === 'reminder' && route.checkin) {
          coachPassStore.requestCheckin({ kind: 'reminder', reminderId: route.id });
        } else if (route.kind === 'nudge') {
          coachPassStore.deliverNudge(getDb(), route.id);
        } else if (route.kind === 'checkin') {
          coachPassStore.requestCheckin({ kind: 'morning' });
        }
        router.push({ pathname: '/(tabs)/coach', params: coachTapParams(route) });
      },
    });
    tapsRef.current = taps;
    const stopState = navRef.addListener('state', () => taps.flush());
    return () => {
      stopState();
      taps.stop();
      if (tapsRef.current === taps) tapsRef.current = null;
    };
  }, [router, navRef]);
  // The quick-log box (item 63): the Action Button's "Log in ARC" App Intent
  // and the `arc://quick` link (src/lib/log/quick-launch.ts). Held behind the
  // SAME gate as a notification tap, for the same reason, and re-checked at the
  // same two moments — plus every return to the foreground, which is when an
  // intent that brought a running app forward has left its stamp.
  const quickRef = useRef<QuickLaunchRouting | null>(null);
  useEffect(() => {
    const quick = registerQuickLaunchRouting({
      isReady: () =>
        !coveredRef.current &&
        navRef.isReady() &&
        appNavigatorMounted(navRef.getRootState() as NavStateLike | undefined),
      deliver: () => {
        // Already open: its field has the keyboard. A second copy over the
        // first would only be a second Back to press.
        const current = navRef.getCurrentRoute() as { name?: string } | undefined;
        if (current?.name === 'quick-log') return;
        router.push(QUICK_LOG_ROUTE);
      },
    });
    quickRef.current = quick;
    const stopState = navRef.addListener('state', () => quick.flush());
    const foregroundSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') quick.check();
    });
    return () => {
      stopState();
      foregroundSub.remove();
      quick.stop();
      if (quickRef.current === quick) quickRef.current = null;
    };
  }, [router, navRef]);
  useEffect(() => {
    coveredRef.current = lock.covered;
    tapsRef.current?.flush();
    quickRef.current?.flush();
  }, [lock.covered]);

  // The Coach's own daily pass — driven HERE and only here, so it runs on app
  // open whichever tab the user lands on and runs exactly once. Home reads what
  // it said via useCoachPassMessage(); read-only by construction, so there is
  // no confirmation UI to host.
  //
  // Gated on the lock: while `locked`, the user has not authenticated, and a
  // pass would ship their health data to the model API on the say-so of whoever
  // is holding the phone. It fires the moment the gate opens.
  // The Garmin link, gated the same way and for the same reason: a pass sends
  // the key to Garmin. Mounted BEFORE the Coach pass so the pass it starts is
  // already marked running when the Coach pass looks (use-coach-pass.ts).
  useGarminSyncRunner(!lock.locked);
  useCoachPassRunner(!lock.locked);

  // Cold start while locked: the lock screen is the ONLY thing that mounts —
  // no Stack, no screens, nothing rendered to reveal. After the first unlock
  // the Stack stays mounted and a re-lock covers it with the overlay below,
  // preserving navigation state.
  if (lock.coldStart && lock.locked) {
    return (
      <ErrorBoundary>
        <AppLockScreen unlocking={lock.unlocking} onUnlock={lock.retry} />
        <StatusBar style="dark" />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <ThemeProvider value={arcNavTheme}>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen name="(tabs)" />
          {/* Pushed over the tabs from the Log tab's Nutrition tile and from
              Data's Nutrition trend row (docs/information-architecture.md). The
              SAME screen is also the Eat tab, re-exported by
              app/(tabs)/eat.tsx — one hub, two ways in. Same for exercise/Train
              below. */}
          <Stack.Screen name="nutrition" />
          {/* Nutrition sub-app family (docs/nutrition-subapp.md). INTEGRATOR-MERGE:
              these routes were added on the nutrition-sub-app branch. */}
          <Stack.Screen name="food-search" />
          <Stack.Screen name="food-new" />
          <Stack.Screen name="meal-detail" />
          <Stack.Screen name="nutrition-targets" />
          <Stack.Screen name="meal-templates" />
          <Stack.Screen name="nutrition-micros" />
          <Stack.Screen name="nutrition-history" />
          <Stack.Screen name="barcode-scan" />
          <Stack.Screen name="meal-estimate" />
          {/* INTEGRATOR-MERGE: recipes + grocery family (docs/recipes-grocery.md). */}
          <Stack.Screen name="recipes" />
          <Stack.Screen name="recipe-detail" />
          <Stack.Screen name="recipe-edit" />
          <Stack.Screen name="recipe-import" />
          {/* Plain-text AI recipe editing + the book's folders (0035), both
              2026-08-12 owner requests — docs/recipes-grocery.md. */}
          <Stack.Screen name="recipe-revise" />
          <Stack.Screen name="recipe-folders" />
          <Stack.Screen name="grocery" />
          <Stack.Screen name="exercise" />
          <Stack.Screen name="workout-log" />
          {/* INTEGRATOR-MERGE: Exercise sub-app routes (docs/exercise-subapp.md).
              program-edit was retired 2026-08-11 (programs → saved workouts). */}
          <Stack.Screen name="workout-live" />
          <Stack.Screen name="routine-edit" />
          <Stack.Screen name="exercise-detail" />
          <Stack.Screen name="muscle-freshness" />
          <Stack.Screen name="workout-import" />
          <Stack.Screen name="metric-entry" />
          {/* The weight record and its trendline (items 84/95), pushed from the
              Data tab's Weight row. */}
          <Stack.Screen name="weight" />
          {/* The quick-log box (item 63) — opened by the Action Button's
              "Log in ARC" App Intent or an arc://quick link, through the gate
              above, never by a deep link on its own. */}
          <Stack.Screen name="quick-log" />
          <Stack.Screen name="capture" />
          <Stack.Screen name="symptom" />
          <Stack.Screen name="labs" />
          {/* INTEGRATOR-MERGE: labs pipeline route (docs/labs-subapp.md). */}
          <Stack.Screen name="lab-import" />
          {/* Settings — pushed from the last row of the Data tab. It was the
              fifth TAB until 2026-08-09, when the owner's first hardware review
              moved Nutrition and Exercise onto the bar and Settings off it
              (app/(tabs)/_layout.tsx). Being a stack screen rather than a hidden
              tab route is the point: it opens over the tab bar with a back
              chevron to Data, like Labs or Protocols. */}
          <Stack.Screen name="settings" />
          {/* Pushed from Settings. */}
          <Stack.Screen name="settings-profile" />
          <Stack.Screen name="settings-units" />
          <Stack.Screen name="settings-coach" />
          {/* What the Coach costs (the spend ledger), pushed from Settings ›
              Coach; the usage level joins it with the usage policy. */}
          <Stack.Screen name="settings-coach-usage" />
          {/* The encrypted snapshot's own surface (docs/backups-subapp.md):
              status, the automatic-backup toggle, the recovery code, and the
              restore that replaces the database. */}
          <Stack.Screen name="settings-backups" />
          {/* The editor for ONE durable memory (0030 coach_memories), pushed
              from the Knowledge hub's first run with an `id` to edit or without
              one to write. It used to be the whole memory surface under
              Settings; C14 moved the LIST to app/knowledge.tsx and left this as
              the write path, so there is no second list to drift. Registered
              here rather than beside the knowledge routes below because
              Settings still links at memory, and the stack is flat either way. */}
          <Stack.Screen name="coach-memory" />
          {/* INTEGRATOR-MERGE: wearables routes (docs/wearables-subapp.md). */}
          <Stack.Screen name="settings-health" />
          {/* The Garmin Personal API link (docs/wearables-subapp.md §26). */}
          <Stack.Screen name="settings-garmin" />
          <Stack.Screen name="wearables" />
          {/* Screen time (docs/screen-time.md): its setup note, pushed from
              Settings, and the landing screen for the link a Shortcut opens —
              arc://log/screen-time?minutes=N&date=YYYY-MM-DD. The link lands
              over whichever tab was open; the `(tabs)` anchor above is what
              gives its back chevron somewhere to go on a cold start. */}
          <Stack.Screen name="settings-screen-time" />
          <Stack.Screen name="log/screen-time" />
          {/* Pushed from the Data tab. */}
          {/* The execution record, behind Data's Mission trend row. That row
              used to navigate to Home, which is today's plan and therefore not
              an answer to a question about the days behind you. */}
          <Stack.Screen name="mission-history" />
          {/* The water record, behind Data's Water trend row — the one screen
              that tracks, logs AND edits a single metric. Water was already
              stored one row per capture (src/lib/db/repositories/water.ts),
              which is what makes editing a past entry expressible at all. */}
          <Stack.Screen name="water" />
          {/* The Journal (round 4, C9): the day notes across days, behind
              Data's index. Its entries are Log-tab notes. */}
          <Stack.Screen name="journal" />
          {/* Protocols became a sub-app root on 2026-08-25 — Home's mission
              area links straight to it, and Data keeps its row. The only source
              of the daily mission had been three taps inside a foldable
              section. */}
          <Stack.Screen name="protocols" />
          {/* Pushed from the hub: one protocol's live phase and its adherence. */}
          <Stack.Screen name="protocol-detail" />
          {/* THE protocol editor — every protocol fact in one form, create and
              edit alike, opening at an item with ?item= or with a new one with
              ?add=1. It replaced /protocol-item and /protocol-settings on
              2026-09-25 (docs/spikes/protocol-menus-compact.md, option A). */}
          <Stack.Screen name="protocol-edit" />
          {/* Pushed from the protocol detail screen: the version timeline. */}
          <Stack.Screen name="protocol-versions" />
          {/* Pushed from a MISSION ROW's trailing chevron on Home — what the
              row is, which protocol and phase put it there, when it next
              lands, and the per-row verbs the repository has always had and
              nothing drew (skip, move, remove, un-snooze, put back). */}
          <Stack.Screen name="mission-item" />
          {/* The mission on a day other than today, pushed from `PLAN ›` under
              Home's mission block. Forward to the reminder scheduler's own
              horizon, where a day is COMPUTED and commits on the first tick;
              back to the day the execution record begins. Home stays what
              CLAUDE.md §5 says it is — every section about now — and this is
              where the other days live. */}
          <Stack.Screen name="mission-day" />
          <Stack.Screen name="screenings" />
          <Stack.Screen name="screening-form" />
          <Stack.Screen name="appointment-form" />
          {/* INTEGRATOR-MERGE: n-of-1 experiments surface (docs/ai-coach.md §6, migration 0027). */}
          <Stack.Screen name="experiments" />
          <Stack.Screen name="experiment-detail" />
          {/* INTEGRATOR-MERGE: progress photos (docs/progress-photos-subapp.md,
              migration 0036). Pushed from the Data tab's "Progress photos" row;
              the other three are pushed from the gallery. */}
          <Stack.Screen name="progress-photos" />
          <Stack.Screen name="progress-photo-add" />
          <Stack.Screen name="progress-photo-detail" />
          <Stack.Screen name="progress-photo-compare" />
          {/* INTEGRATOR-MERGE: the knowledge base (docs/knowledge-subapp.md,
              migration 0038 — authored as 0035, renumbered at merge) — the browsable/writable reference over the 0025
              RAG substrate. Pushed from the Data tab's "Knowledge base" row. */}
          <Stack.Screen name="knowledge" />
          <Stack.Screen name="knowledge-entry" />
          <Stack.Screen name="knowledge-entry-edit" />
          <Stack.Screen name="knowledge-import" />
          {/* INTEGRATOR-MERGE: Reports (docs/reports-subapp.md, migration 0039, authored as 0036 and renumbered at merge).
              Pushed from the Data tab's `Reports` row. `report-view` is both the
              draft preview and the persisted one — same renderer, two sources. */}
          <Stack.Screen name="reports" />
          <Stack.Screen name="report-view" />
        </Stack>
        <StatusBar style="dark" />
        {/* Re-lock / privacy cover. A NATIVE full-screen Modal, not an
            absolute-fill View: RN Modals (the exercise/routine pickers)
            present above the root view on iOS, so only another Modal —
            presented from the topmost view controller — can cover one that's
            already open. `covered` mounts it the moment the app backgrounds,
            so the app-switcher snapshot shows the lock surface, never data;
            a cancelled prompt leaves it in place (locked stays true). */}
        <Modal
          visible={lock.locked || lock.covered}
          animationType="none"
          presentationStyle="fullScreen"
          onRequestClose={() => {
            // iOS-only app: there is no back button, and the lock never
            // dismisses except through the state machine.
          }}>
          <AppLockScreen unlocking={lock.unlocking} onUnlock={lock.retry} />
        </Modal>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
