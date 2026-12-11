import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter, useSegments } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, Text, View } from 'react-native';

import {
  FRESHNESS_SPOKEN,
  freshnessState,
  freshnessSummary,
  freshnessTally,
  freshnessTone,
} from '@/components/exercise/freshness-display';
import { MuscleFigure, MuscleFigureLegend } from '@/components/exercise/muscle-figure';
import { Block, DashedDivider, Divider, GridCell, VerticalDivider } from '@/components/ui/block';
import { Gauge } from '@/components/ui/gauge';
import { Screen } from '@/components/ui/screen';
import { SectionLabel } from '@/components/ui/section-label';
import { StackHeader } from '@/components/ui/stack-header';
import { palette } from '@/constants/theme';
import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { clearWorkoutDraft, readWorkoutDraft } from '@/lib/db/repositories/workout-drafts';
import { MUSCLE_LABEL } from '@/lib/exercise/constants';
import {
  draftAgeLabel,
  liveDraftMovements,
  liveDraftSetsDone,
  parseLiveDraft,
  type ManualDraft,
} from '@/lib/exercise/draft';
import {
  dayLabel,
  ingestDetail,
  measuredSetLine,
  sessionDetail,
  sessionTitle,
} from '@/lib/exercise/format';
import { OVERLOAD_MARK_LABEL, trendPhrase } from '@/lib/exercise/records';
import { volumeAttention } from '@/lib/exercise/volume';
import type { MuscleVolume, Recommendation, RoutineListItem } from '@/lib/exercise/types';
import type { IngestedWorkout } from '@/lib/db/repositories/workout-ingest';
import { deviceLabel } from '@/lib/db/repositories/wearables';
import { useTrainingHub, useWorkoutDrafts } from '@/hooks/use-training';
import { useUndoOffer } from '@/hooks/use-undo-offer';
import { useUnitPreferences } from '@/hooks/use-unit-preferences';
import { cancelRestAlert } from '@/lib/notifications/rest-timer';
import { runUndo } from '@/lib/nutrition/undo-store';
import { UndoRow } from '@/components/nutrition/undo-row';

/**
 * Exercise sub-app hub (docs/exercise-subapp.md). It renders at two routes: as
 * the **Train tab** root (app/(tabs)/train.tsx re-exports this file) and as a
 * stack-pushed screen from the Log tab's Workout tile and Data's Training row.
 *
 * ## Two routes, two headers (owner call on hardware, 2026-08-09)
 *
 * The two cases are told apart by `useSegments()`, not by `router.canGoBack()`:
 * with `backBehavior="history"` the tab root can very often go back, so that
 * test would keep the chevron exactly where it is wrong. Route shape is the
 * honest signal — `(tabs)` leads the segments only when this screen IS the tab.
 * The title stays "Exercise" in both places; the tab bar says TRAIN because
 * five characters is the width budget (app/(tabs)/_layout.tsx).
 *
 * "Train today" is the rule-based recommendation — the freshness pick over the
 * saved workouts (all offline) — with two doors in: start the recommended
 * session, or start empty. Below it: weekly volume vs landmarks, the muscle
 * body-figure (tap → the full per-muscle ledger), this week's totals, saved
 * workouts, manual log (free-form + photo import), recent sessions, every
 * exercise trained (each opening its records, trend and history), and last of
 * all the watch's unanswered sessions.
 * (Programs were retired 2026-08-11 — owner call: one flat list of saved
 * workouts beats the routines/programs pair. The 0020 tables stay in the
 * schema, dormant.)
 *
 * ## The surface system (00-design-spec.md §1)
 *
 * The container encodes the content type, so this screen reads as a set of
 * drawing devices rather than a stack of identical cards:
 *
 *   Train today (a session)  stamp   the one next action, in the accent, capped
 *   Train today (rest/empty) field   a verdict — corner ticks, no enclosure
 *   Weekly volume            margin  advisory prose — a 2px rule and an indent
 *   Muscle freshness         plate   the body schematic; navigates to the ledger
 *   This week                grid    aligned columns, ruled between, no outer box
 *   Saved workouts           plate   a record, ruled
 *   Manual log               plate   rows that navigate, like their neighbours
 *   Recent sessions          plate   a record, ruled
 *   Exercises                plate   every movement trained, ruled; rows open its detail
 *   From your watch          plate   the remainder, ruled — last on the page
 *
 * Each block carries exactly one device and none of them nest; every other
 * `View` here is layout and spacing only. Sections are separated by whitespace,
 * never by a rule — rules enclose objects, not the page.
 *
 * **A plate holds through the empty branch.** Saved workouts and Recent
 * sessions each draw their plate whether or not they have rows: a record with
 * nothing in it still stands where the record stands. (The sweep of 2026-08-10
 * made these conditional; the owner rejected that and they are restored.)
 *
 * **Accent budget: one.** The Train-today stamp, its hatched cap and its Start
 * button are this screen's single primary action — except while a session is
 * in progress, when the stamp, the cap and the accent move to its **Resume
 * workout** and Train today becomes a plate (round 3, 2026-10-21; see the
 * Session in progress card). Everything else is neutral ink. The mirror rule holds too: FRESHNESS is a *biological* state, so it is
 * the one thing here allowed to carry a signal colour, and the accent never
 * touches it — not in the body figure's cells and not in the gauge on the
 * Train-today card, which is the hard case, because that gauge sits a few
 * points above a pine Start button inside a pine border. `Gauge` enforces it
 * structurally: it takes a biological `tone`, not a colour, so the accent has
 * no way in (src/components/ui/gauge.tsx; the shared state→tone maps live in
 * src/components/exercise/freshness-display.ts).
 */
export default function ExerciseScreen() {
  const router = useRouter();
  // `(tabs)` leads the segments only when this file is rendering AS the Train
  // tab root; the pushed route is plain `/exercise`. See the header note above.
  const isTabRoot = useSegments()[0] === '(tabs)';
  const { week, sessions, routines, ledger, volume, recommendation, blanks, exercises } =
    useTrainingHub();
  const drafts = useWorkoutDrafts();
  const [showAllExercises, setShowAllExercises] = useState(false);
  const { units } = useUnitPreferences();
  const today = todayISODate();
  const tickUndo = useUndoOffer('training', today);

  const stats: { label: string; value: string; unit: string; sub?: string }[] = [
    { label: 'Zone 2', value: String(Math.round(week.zone2Min)), unit: 'min' },
    {
      label: 'Strength',
      value: String(week.strengthSessions),
      unit: week.strengthSessions === 1 ? 'session' : 'sessions',
    },
    // No wearable / test source yet — an honest em dash beats a fake number.
    // The dash says the value is absent; `sub` says WHY (00-design-spec.md §5:
    // empty is AUTHORED, never blank — a naked em-dash reads as a number that
    // failed to load; "no wearable yet" reads as a fact about the setup).
    { label: 'VO₂max', value: '—', unit: 'est', sub: 'no wearable yet' },
  ];

  const resumeLive = () => router.push({ pathname: '/workout-live', params: { resume: '1' } });
  const resumeManual = () => router.push({ pathname: '/workout-log', params: { resume: '1' } });

  /**
   * Discard one draft slot and re-read, so the hub stops offering it.
   *
   * A live session left mid-rest still has its "Rest complete" alert queued in
   * iOS (2026-09-23), and its id rides the draft. Discarding the session — here,
   * or through Start new — cancels that alert too, or it would buzz about a
   * workout that no longer exists.
   */
  const dropDraft = (key: 'live' | 'manual') => {
    try {
      if (key === 'live') {
        const live = parseLiveDraft(readWorkoutDraft(getDb(), 'live')?.value ?? null);
        void cancelRestAlert(live?.restAlertId ?? null);
      }
      clearWorkoutDraft(getDb(), key);
    } catch (error) {
      console.warn('[exercise] draft clear failed', error);
    }
    drafts.reload();
  };

  /**
   * Starting a NEW session while an unfinished one is stored would overwrite
   * that draft on the first keystroke — each logger keeps ONE slot, because a
   * workout is a thing you are doing and you are only doing one. So every door
   * into a logger passes through here first and the user says which session
   * they meant. No silent clobber: ARC data has one copy, and this is the only
   * place in the feature where a single tap could destroy something typed.
   */
  const guardedStart = (key: 'live' | 'manual', resume: () => void, go: () => void) => {
    if ((key === 'live' ? drafts.live : drafts.manual) === null) {
      go();
      return;
    }
    Alert.alert(
      'A workout is already in progress',
      'Starting a new one deletes what you have logged in it.',
      [
        { text: 'Cancel', style: 'cancel' },
        // The preferred answer (round 3): iOS sets it bold, the way the hub
        // now draws Resume larger than any start.
        { text: 'Resume it', onPress: resume, isPreferred: true },
        {
          text: 'Start new',
          style: 'destructive',
          onPress: () => {
            dropDraft(key);
            go();
          },
        },
      ]
    );
  };

  const startLive = (params?: Record<string, string>) =>
    guardedStart('live', resumeLive, () =>
      router.push(params ? { pathname: '/workout-live', params } : '/workout-live')
    );

  /** The free-form logger — cardio, mobility, a past session. */
  const startManual = () =>
    guardedStart('manual', resumeManual, () =>
      router.push({ pathname: '/workout-log', params: { mode: 'past' } })
    );

  const startRecommended = () => {
    if (recommendation.kind === 'routine') {
      // No `name`: the logger stopped seeding a session name in 2026-08-14's
      // round, because sessions no longer have one.
      startLive({ routineId: recommendation.routineId });
    } else if (recommendation.kind === 'muscles') {
      startLive({ exerciseIds: recommendation.exercises.map((e) => e.exerciseId).join(',') });
    }
  };

  /** A blank session — add exercises as you go. */
  const startEmpty = () => startLive();

  /**
   * Fill in the sets for a strength session the watch recorded (0054). The same
   * live logger, seeded with the ingested row's id — from which it takes the
   * day, the duration and the start instant, because the watch already measured
   * all three. It goes through `guardedStart` like every other door into a
   * logger: an unfinished session must never be clobbered by a tap.
   */
  const fillBlank = (ingest: IngestedWorkout) =>
    guardedStart('live', resumeLive, () =>
      router.push({ pathname: '/workout-live', params: { ingestId: ingest.id } })
    );

  /**
   * Throw an unfinished session away from the hub. Two taps and a named
   * consequence, the pattern every other destructive control in the app uses —
   * a draft is the only copy of those sets, exactly like a logged session.
   */
  const discardDraft = (key: 'live' | 'manual', setsLogged: number) => {
    Alert.alert(
      'Discard this workout?',
      setsLogged > 0
        ? `${setsLogged} ${setsLogged === 1 ? 'set' : 'sets'} logged in it will be deleted. This cannot be undone.`
        : // Since 2026-09-23 a live session is kept from its first exercise,
          // so this can be a session with nothing typed in it yet.
          'Anything typed in it will be deleted. This cannot be undone.',
      [
        { text: 'Keep it', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => dropDraft(key) },
      ]
    );
  };

  return (
    <Screen scroll>
      <View className="pt-2">
        {isTabRoot ? (
          <Text className="font-serif text-[26px] font-semibold text-ink">Exercise</Text>
        ) : (
          <StackHeader title="Exercise" />
        )}
      </View>

      {/* Item 70 — the session just finished ticked a Training row on today's
          mission; this is where the logger returned to, so its Undo is drawn
          here, unruled, above everything (src/lib/exercise/training-tick-offer.ts).
          No accent; it fades after eight seconds, and leaving the hub closes it. */}
      {tickUndo ? <UndoRow offer={tickUndo} onUndo={runUndo} first /> : null}

      {/*
        Session in progress — the unfinished workout, offered back.

        It sits ABOVE Train today because a session you are in the middle of
        outranks one the engine is suggesting: the question this screen answers
        is "what do I do right now", and the answer is "finish what you started".

        **It takes the accent while it exists** (owner, round 3, 2026-10-21:
        *"resume in progress workout should be bigger than start a new one when
        applicable"*). Until then it was a neutral plate with a small Resume in
        the label voice, and Train today kept the stamp and its full-width pine
        Start — so the larger, louder control on the screen was the one that
        would ask to delete the session in progress. The budget is still ONE:
        the stamp, its cap and the full-width Resume move here, and Train today
        steps down to a plate with outlined starts (`TrainTodayCard`'s
        `sessionOpen`). With two sessions open (the set grid and the free-form
        logger) the set grid's is the primary and the other a row beneath it.
      */}
      {drafts.live || drafts.manual ? (
        <View className="mt-5">
          <Block device="stamp" cap>
            <SectionLabel
              label="Session in progress"
              note={drafts.updatedAt ? draftAgeLabel(drafts.updatedAt) : undefined}
            />
            {drafts.live ? (
              <ResumeLead
                title={liveDraftMovements(drafts.live).slice(0, 3).join(' · ') || 'Workout'}
                detail={draftDetail(liveDraftSetsDone(drafts.live))}
                onResume={resumeLive}
                onDiscard={() => discardDraft('live', liveDraftSetsDone(drafts.live!))}
              />
            ) : drafts.manual ? (
              <ResumeLead
                title={manualDraftTitle(drafts.manual)}
                detail={draftDetail(drafts.manual.sets.length)}
                onResume={resumeManual}
                onDiscard={() => discardDraft('manual', drafts.manual!.sets.length)}
              />
            ) : null}
            {drafts.live && drafts.manual ? (
              <View className="mt-3">
                <DraftRow
                  first={false}
                  title={manualDraftTitle(drafts.manual)}
                  detail={draftDetail(drafts.manual.sets.length)}
                  onResume={resumeManual}
                  onDiscard={() => discardDraft('manual', drafts.manual!.sets.length)}
                />
              </View>
            ) : null}
          </Block>
        </View>
      ) : null}

      {/* Train today — the one accent on this screen.

          `hasHistory` is what lets the freshness gauge state its own basis:
          `listRecentSessions` takes a LIMIT and no date window, so an empty
          array means the `workouts` table is empty — zero sessions ever, not
          merely none lately. See the note on {@link TrainTodayCard}. */}
      <View className="mt-5">
        <TrainTodayCard
          recommendation={recommendation}
          hasHistory={sessions.length > 0}
          sessionOpen={drafts.live !== null || drafts.manual !== null}
          onStart={startRecommended}
          onStartEmpty={startEmpty}
        />
      </View>

      {/* Weekly volume vs landmarks — advisory prose, so: margin annotation. */}
      <View className="mt-7">
        <WeeklyVolume volume={volume} />
      </View>

      {/* Muscle freshness — the body figure. A record of the body's state, so:
          ruled plate; the whole plate navigates to the full per-muscle ledger
          (app/muscle-freshness.tsx), where the numbers and their gauge tracks
          live. Only DEPLETION marks — a rested body is an unremarkable one, and
          the key under the figure names whatever is marked (muscle-figure.tsx).

          ⚠️ **The summary has to ride on the Pressable, not on the figure.**
          This wrapper is `accessible` by virtue of being a touchable, and iOS
          does not descend into an accessible ancestor — so the figure's own
          label, the key's rows and the bar's `progressbar` are all collapsed
          into THIS button and none of them is ever spoken. `freshnessSummary`
          is the one string that carries the whole drawing in words, which is
          why it lives in freshness-display.ts rather than inside the figure. */}
      <View className="mt-7">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Muscle freshness. ${freshnessSummary(ledger)} Opens the full per-muscle ledger.`}
          onPress={() => router.push('/muscle-freshness')}
          className="active:opacity-60">
          <Block device="plate">
            {/* The tally and the chevron ride together in `accessory` rather
                than splitting across `accessory` + `note`, which would print
                the chevron BETWEEN the label and its own tally. Same mono-10
                metadata voice `note` uses; `self-center` because a mark has no
                baseline to sit on. */}
            <SectionLabel
              label="Muscle freshness"
              accessory={
                <View className="flex-row items-center gap-1.5 self-center">
                  <Text className="font-mono text-[10px] text-ink-muted">
                    {`${freshnessTally(ledger).fresh.length} of ${ledger.length} fresh`}
                  </Text>
                  <Ionicons name="chevron-forward" size={13} color={palette.inkMuted} />
                </View>
              }
            />
            <View className="mt-3">
              <MuscleFigure mode="freshness" ledger={ledger} />
            </View>
            <View className="mt-3">
              <MuscleFigureLegend mode="freshness" ledger={ledger} />
            </View>
          </Block>
        </Pressable>
      </View>

      {/* This week — a metric grid: no outer box, drawn by the rules that run
          BETWEEN its cells. `GridCell` owns the width, the padding and both
          rules, and conditions the vertical on a cell actually following
          (src/components/ui/block.tsx). */}
      <View className="mt-7">
        <Block device="grid">
          <SectionLabel label="This week" />
          {/* `mt-2` keeps the first cell's top rule off the label above it —
              the same gap src/components/home/metrics-strip.tsx leaves. */}
          <View className="mt-2 flex-row">
            {stats.map((s, index) => (
              <GridCell key={s.label} index={index} count={stats.length} columns={3}>
                <Text className="font-label text-[10px] uppercase tracking-[1.2px] text-ink-muted">
                  {s.label}
                </Text>
                <View className="mt-1 flex-row items-baseline gap-1">
                  <Text className="font-mono text-2xl text-ink">{s.value}</Text>
                  {/* No data, no unit either: "— est" dresses an absence up as a reading. */}
                  {s.value === '—' ? null : (
                    <Text className="font-mono text-[10px] text-ink-muted">{s.unit}</Text>
                  )}
                </View>
                {/* …and where the unit is dropped, the REASON takes its place. */}
                {s.sub ? (
                  <Text className="mt-0.5 font-mono text-[10px] text-ink-muted">{s.sub}</Text>
                ) : null}
              </GridCell>
            ))}
          </View>
        </Block>
      </View>

      {/* Saved workouts — a plate in both states. The record's place is drawn
          before it has contents; an empty record still stands where a record
          stands. (Replaces the Routines + Programs pair, owner call 2026-08-11:
          one flat list of reusable sessions you load pre-filled.) */}
      <View className="mt-7">
        <Block device="plate">
          <SectionLabel
            label="Saved workouts"
            note={routines.length > 0 ? String(routines.length) : undefined}
          />
          {routines.length === 0 ? (
            <Text className="mt-2 font-serif text-[13px] leading-5 text-ink-secondary">
              Nothing saved yet. A saved workout loads pre-filled with last time&rsquo;s numbers.
            </Text>
          ) : (
            <View className="mt-1">
              {routines.map((r, i) => (
                <View key={r.id}>
                  <Divider first={i === 0} />
                  <SavedWorkoutRow
                    routine={r}
                    today={today}
                    onStart={() => startLive({ routineId: r.id })}
                    onEdit={() => router.push({ pathname: '/routine-edit', params: { id: r.id } })}
                  />
                </View>
              ))}
            </View>
          )}
        </Block>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="New saved workout"
          onPress={() => router.push('/routine-edit')}
          className="mt-2 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn border border-hairline active:bg-paper-dim">
          <Ionicons name="add" size={17} color={palette.inkSecondary} />
          <Text className="font-label text-[12px] font-semibold uppercase tracking-[1px] text-ink">
            New saved workout
          </Text>
        </Pressable>
      </View>

      {/*
        Manual log — the ways a session gets in WITHOUT the live logger: typed
        free-form (cardio / mobility / a past day) or imported from a photo of
        another app's log (AI-parsed, reviewed before anything saves).

        A **ruled plate**, not a well. Recessed stock is reserved for surfaces
        you actually write on (src/components/ui/block.tsx), and no keystroke is
        ever taken here: these rows only navigate, exactly like the rows in the
        plates around them. (Renamed from "Quick log", owner call 2026-08-11.)
      */}
      <View className="mt-7">
        <Block device="plate">
          <SectionLabel label="Manual log" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Log a session free-form"
            onPress={startManual}
            className="mt-1 min-h-[44px] flex-row items-center gap-2 active:opacity-60">
            <Ionicons name="time-outline" size={17} color={palette.inkSecondary} />
            <Text className="flex-1 font-serif text-[14px] text-ink">
              Cardio, mobility, or a past session
            </Text>
            <Ionicons name="chevron-forward" size={15} color={palette.inkMuted} />
          </Pressable>
          <Divider />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Import a workout from a photo"
            onPress={() => router.push('/workout-import')}
            className="min-h-[44px] flex-row items-center gap-2 active:opacity-60">
            <Ionicons name="image-outline" size={17} color={palette.inkSecondary} />
            <Text className="flex-1 font-serif text-[14px] text-ink">
              Import from a photo of another app
            </Text>
            <Ionicons name="chevron-forward" size={15} color={palette.inkMuted} />
          </Pressable>
        </Block>
      </View>

      {/*
        Recent sessions. No tally on the label: the hook reads only the latest
        six, so a count here would claim to be the whole history (00-design-spec
        §5 — a number on screen has to be the number it looks like).

        Each row OPENS the session (owner, 2026-08-14: *"Introduce the ability
        to edit and view past workouts"*). It pushes the same structured logger
        the session was recorded in, seeded from what was stored — a past
        workout and a live one are the same object, so they get the same editor
        rather than a third one.

        The title is the movements, not a name: sessions have no names any more
        (owner, same round), and `sessionTitle` says why that reads better.
      */}
      <View className="mt-7">
        <Block device="plate">
          <SectionLabel label="Recent sessions" />
          {sessions.length === 0 ? (
            <Text className="mt-2 font-serif text-[13px] leading-5 text-ink-secondary">
              Nothing logged yet.
            </Text>
          ) : (
            <View className="mt-1">
              {sessions.map((s, index) => {
                // What the WATCH measured about this same session (0054), on its
                // own line under what the owner typed. A paired session appears
                // ONCE here, not twice: the Data tab's ingest list marks its copy
                // "logged in ARC" rather than presenting a second workout.
                const watch = s.ingested ? ingestDetail(s.ingested, units) : null;
                // A SECOND string for VoiceOver. The displayed line is mono
                // shorthand — "avg 142 · max 171 bpm" — and whatever this
                // label says, VoiceOver speaks; read aloud that is a string of
                // tokens rather than a measurement.
                const watchSpoken = s.ingested
                  ? ingestDetail(s.ingested, units, { spoken: true })
                  : null;
                return (
                  <View key={s.id}>
                    <Divider first={index === 0} />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${dayLabel(s.date, today)}: ${sessionTitle(s)}, ${sessionDetail(
                        s
                      )}${watchSpoken ? `. From your watch: ${watchSpoken}` : ''}. Open to view or edit.`}
                      onPress={() =>
                        router.push({ pathname: '/workout-live', params: { workoutId: s.id } })
                      }
                      className="min-h-[44px] flex-row items-center gap-3 py-2.5 active:opacity-60">
                      <Text className="w-16 pt-0.5 font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
                        {dayLabel(s.date, today)}
                      </Text>
                      <View className="flex-1">
                        <Text className="font-serif text-[15px] leading-5 text-ink">
                          {sessionTitle(s)}
                        </Text>
                        <Text className="mt-0.5 font-mono text-[11px] leading-4 text-ink-muted">
                          {sessionDetail(s)}
                        </Text>
                        {watch ? (
                          <Text className="mt-0.5 font-mono text-[10px] leading-4 text-ink-muted">
                            {watch}
                          </Text>
                        ) : null}
                      </View>
                      <Ionicons name="chevron-forward" size={15} color={palette.inkMuted} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}
        </Block>
      </View>

      {/*
        Exercises — every movement trained, most recently trained first, each
        with the best set of its latest session and its overload mark
        (owner, 2026-09-23: "trends, prs, etc for exercises (i.e. fitbod)").
        Each row opens that movement's records, trend and history, which until
        now were reachable only from the picker's records button or a block
        title in the middle of a session.

        A **ruled plate**, in both states, like its neighbour: it is a record
        list. No accent — the screen's one accent is Train today — and no
        signal colour on the mark (Progressing / Holding / Stalled, item 87,
        which replaced the % token): it is a fact about a lift, not a verdict
        about the body. VoiceOver hears the mark and then the direction. The
        latest set says what its weight counts ("per hand", 0062), because this is the one line where it appears with no heading
        above it. Six rows, then the rest on request; the tally is the whole
        count, so it is honest to print.
      */}
      <View className="mt-7">
        <Block device="plate">
          <SectionLabel
            label="Exercises"
            note={exercises.length > 0 ? String(exercises.length) : undefined}
          />
          {exercises.length === 0 ? (
            <Text className="mt-2 font-serif text-[13px] leading-5 text-ink-secondary">
              Nothing logged yet.
            </Text>
          ) : (
            <View className="mt-1">
              {(showAllExercises ? exercises : exercises.slice(0, HUB_EXERCISES)).map(
                (x, index) => {
                  const line = [
                    measuredSetLine(
                      {
                        reps: x.latest.reps,
                        weightKg: x.latest.weightKg,
                        durationSec: x.latest.durationSec ?? null,
                        distanceM: x.latest.distanceM ?? null,
                      },
                      units,
                      x.loadBasis
                    ),
                    x.latest.away ? 'Away gym' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <View key={x.exerciseId}>
                      <Divider first={index === 0} />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${x.name}. Last trained ${dayLabel(
                          x.lastDate,
                          today
                        )}: ${line}.${
                          x.overload ? ` ${OVERLOAD_MARK_LABEL[x.overload.mark]}.` : ''
                        }${
                          x.trend ? ` ${trendPhrase(x.trend, { spoken: true })}.` : ''
                        } Open records and history.`}
                        onPress={() =>
                          router.push({
                            pathname: '/exercise-detail',
                            params: { id: x.exerciseId },
                          })
                        }
                        className="min-h-[44px] flex-row items-center gap-3 py-2.5 active:opacity-60">
                        <Text className="w-16 pt-0.5 font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
                          {dayLabel(x.lastDate, today)}
                        </Text>
                        <View className="flex-1">
                          <Text className="font-serif text-[15px] leading-5 text-ink">
                            {x.name}
                          </Text>
                          <Text className="mt-0.5 font-mono text-[11px] leading-4 text-ink-muted">
                            {line}
                          </Text>
                        </View>
                        {x.overload ? (
                          <Text className="font-label text-[10px] uppercase tracking-[1px] text-ink-secondary">
                            {OVERLOAD_MARK_LABEL[x.overload.mark]}
                          </Text>
                        ) : null}
                        <Ionicons name="chevron-forward" size={15} color={palette.inkMuted} />
                      </Pressable>
                    </View>
                  );
                }
              )}
              {exercises.length > HUB_EXERCISES ? (
                <>
                  <Divider />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      showAllExercises
                        ? 'Show fewer exercises'
                        : `Show all ${exercises.length} exercises`
                    }
                    onPress={() => setShowAllExercises((v) => !v)}
                    className="min-h-[44px] items-center justify-center active:opacity-60">
                    <Text className="font-label text-[11px] font-semibold uppercase tracking-[1px] text-ink-secondary">
                      {showAllExercises ? 'Show fewer' : `Show all ${exercises.length}`}
                    </Text>
                  </Pressable>
                </>
              ) : null}
            </View>
          )}
        </Block>
      </View>

      {/*
        From your watch — the BLANK (0054, docs/spikes/ingested-workouts.md §3.G).

        Apple Health recorded a strength session and ARC deliberately does not
        guess what it worked (owner: strength-coded workouts *"leave a blank for
        the user"*). So it is a question with a one-tap answer, not a fact.

        **LAST on the hub** (owner, on the device, 2026-09-21: *"should be at the
        bottom not the top of the page"*). It opened under Train today, where it
        argued with the one thing this screen exists to answer — and since the
        same round taught pairing to match a session logged without a start time
        to the watch's record of the same day, most of what used to queue here
        never queues at all. What is left is a genuine remainder, and a
        remainder belongs after the record it did not join.

        A **ruled plate**, because it is a record list, and NO accent: the
        screen's one accent belongs to Train today. Rows navigate, like every
        other row in a plate here.

        Rendered only when there is something to ask. Unlike Saved workouts and
        Recent sessions, this plate is not a record that stands empty — an inbox
        with nothing in it is not an inbox, and drawing one would put a permanent
        "nothing to do" panel on the hub of a phone with no watch. A REFUSED type
        (yoga, HIIT, "Other") never reaches here at all; it stays a plain record
        on the Data tab and asks nothing, ever.
      */}
      {blanks.length > 0 ? (
        <View className="mt-7">
          <Block device="plate">
            <SectionLabel label="From your watch" note={String(blanks.length)} />
            <Text className="mt-2 font-serif text-[13px] leading-5 text-ink-secondary">
              Apple Health recorded these as strength sessions. ARC won&rsquo;t guess which muscles
              they worked — add the sets and they join your history.
            </Text>
            <View className="mt-1">
              {blanks.map((blank, index) => (
                <View key={blank.id}>
                  <Divider first={index === 0} />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`${blank.activity ?? 'Strength session'} from Apple Health, ${dayLabel(
                      blank.date,
                      today
                    )}, ${Math.round(blank.durationMin)} minutes, muscles unknown. Log the sets.`}
                    onPress={() => fillBlank(blank)}
                    className="min-h-[44px] flex-row items-center gap-3 py-2.5 active:opacity-60">
                    <Text className="w-16 pt-0.5 font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
                      {dayLabel(blank.date, today)}
                    </Text>
                    <View className="flex-1">
                      <Text className="font-serif text-[15px] leading-5 text-ink">
                        {blank.activity ?? 'Strength session'} from Apple Health
                      </Text>
                      <Text className="mt-0.5 font-mono text-[11px] leading-4 text-ink-muted">
                        {Math.round(blank.durationMin)} min · {deviceLabel(blank.sourceDevice)} ·
                        muscles unknown
                      </Text>
                    </View>
                    <Text className="font-label text-[11px] font-semibold uppercase tracking-[1px] text-ink">
                      Log sets
                    </Text>
                    <Ionicons name="chevron-forward" size={15} color={palette.inkMuted} />
                  </Pressable>
                </View>
              ))}
            </View>
          </Block>
        </View>
      ) : null}
    </Screen>
  );
}

/** Rows the Exercises plate shows before "Show all". */
const HUB_EXERCISES = 6;

/** "3 sets logged" / "nothing logged yet" — the draft's one line of evidence. */
function draftDetail(count: number): string {
  if (count === 0) return 'Nothing logged yet';
  return `${count} ${count === 1 ? 'set' : 'sets'} logged`;
}

/** The free-form draft's title: its movements, else the kind of session it is. */
function manualDraftTitle(draft: ManualDraft): string {
  const names = [...new Set(draft.sets.map((s) => s.exercise.trim()).filter((n) => n !== ''))];
  if (names.length > 0) return names.slice(0, 3).join(' · ');
  const typed = draft.exercise.trim();
  if (typed !== '') return typed;
  return draft.kind === 'strength'
    ? 'Manual log'
    : `${draft.kind[0]?.toUpperCase()}${draft.kind.slice(1)}`;
}

/**
 * The session in progress, as the screen's one next action (round 3,
 * 2026-10-21): what it holds, a 44pt discard past the rule, and a full-width
 * **Resume workout** in the accent — the largest control on the screen, and
 * the same weight Train today's Start carries when no session is open.
 */
function ResumeLead({
  title,
  detail,
  onResume,
  onDiscard,
}: {
  title: string;
  detail: string;
  onResume: () => void;
  onDiscard: () => void;
}) {
  return (
    <View>
      <View className="mt-2 flex-row items-center">
        <View className="flex-1 pr-3">
          <Text
            className="font-serif text-[18px] font-semibold leading-6 text-ink"
            numberOfLines={2}>
            {title}
          </Text>
          <Text className="mt-0.5 font-mono text-[11px] leading-4 text-ink-muted">{detail}</Text>
        </View>
        <VerticalDivider />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Discard ${title}`}
          onPress={onDiscard}
          className="min-h-[44px] w-11 items-center justify-center self-stretch active:bg-paper-dim">
          <Ionicons name="trash-outline" size={16} color={palette.inkMuted} />
        </Pressable>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Resume workout: ${title}. ${detail}.`}
        onPress={onResume}
        className="mt-4 min-h-[52px] flex-row items-center justify-center gap-2 rounded-btn bg-pine py-3.5 active:opacity-70">
        <Ionicons name="play" size={18} color={palette.pineOn} />
        <Text className="font-label text-[16px] font-semibold text-pine-on">Resume workout</Text>
      </Pressable>
    </View>
  );
}

/**
 * One unfinished session. Two controls on one row, exactly as the exercise
 * picker draws its rows: the row proper resumes, and past the rule a 44pt
 * button throws the draft away. The rule is what says they are two things —
 * without it the discard reads as decoration on a single tap target, and this
 * one deletes sets.
 */
function DraftRow({
  first,
  title,
  detail,
  onResume,
  onDiscard,
}: {
  first: boolean;
  title: string;
  detail: string;
  onResume: () => void;
  onDiscard: () => void;
}) {
  return (
    <View>
      <Divider first={first} />
      <View className="flex-row items-center">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Resume ${title}. ${detail}.`}
          onPress={onResume}
          className="min-h-[44px] flex-1 flex-row items-center gap-3 py-2.5 pr-3 active:opacity-60">
          <View className="flex-1">
            <Text className="font-serif text-[15px] leading-5 text-ink" numberOfLines={1}>
              {title}
            </Text>
            <Text className="mt-0.5 font-mono text-[11px] leading-4 text-ink-muted">{detail}</Text>
          </View>
          <Text className="font-label text-[11px] font-semibold uppercase tracking-[1px] text-ink">
            Resume
          </Text>
          <Ionicons name="chevron-forward" size={15} color={palette.inkMuted} />
        </Pressable>
        <VerticalDivider />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Discard ${title}`}
          onPress={onDiscard}
          className="min-h-[44px] w-11 items-center justify-center self-stretch active:bg-paper-dim">
          <Ionicons name="trash-outline" size={16} color={palette.inkMuted} />
        </Pressable>
      </View>
    </View>
  );
}

/**
 * Train today. Three shapes, and the device says which one you are looking at
 * before you read a word:
 *
 *   a session   → **stamped plate**, the screen's one accent, and the one that
 *                 wears the hatched cap. It is the single directive thing on the
 *                 page, so it is the only thing drawn in the accent.
 *   a rest day  → **measured field**, its corner ticks and nothing else — a
 *                 verdict, not an action. (Dormant since programs were retired
 *                 2026-08-11; the arm stays for the Coach's read tool.)
 *   nothing yet → **measured field** as well, saying plainly why. Empty is
 *                 authored, never blank.
 *
 * Every shape also carries the second door — **Start empty** — because "log
 * something the engine didn't plan" must never be gated on the engine having a
 * plan (owner ask, 2026-08-11).
 *
 * ## The gauge has to say what its number rests on
 *
 * `muscleFreshness` scores a never-trained muscle 100 / fresh by construction,
 * so on a fresh install the meter would draw a full optimal bar pinned
 * **100% FRESH**. The number is right under the model; what is wrong is that
 * "100 because nothing has ever been logged" and "100 because you are fully
 * recovered" render identically. The instrument states its basis instead —
 * `hasHistory` false prints `no sessions logged` in the pin row and appends it
 * to the spoken label. Only the never-logged case is qualified: a 100 after two
 * untrained weeks is a real reading.
 *
 * **An empty saved workout gets no gauge at all.** `routineFreshness([])`
 * returns 100 for a session with no exercises, which would leave a 100% meter
 * standing over a blank line — not a thin reading, not a reading (§5). The
 * meter and the names drop out and an authored line takes the blank's place.
 */
function TrainTodayCard({
  recommendation,
  hasHistory,
  sessionOpen = false,
  onStart,
  onStartEmpty,
}: {
  recommendation: Recommendation;
  /** Has the owner ever logged a session? Drives the gauge's qualifier. */
  hasHistory: boolean;
  /**
   * A session is in progress (round 3, 2026-10-21). The card steps down: a
   * plate, not the stamp, and its Start an outline labelled as the second
   * choice — the accent belongs to Resume above it, and starting anything here
   * first asks to delete that session.
   */
  sessionOpen?: boolean;
  onStart: () => void;
  onStartEmpty: () => void;
}) {
  if (recommendation.kind === 'empty') {
    return (
      <Block device="field">
        <SectionLabel label="Train today" />
        <Text className="mt-2 font-serif text-[15px] leading-6 text-ink-secondary">
          {recommendation.why}
        </Text>
        <StartEmptyButton onPress={onStartEmpty} />
      </Block>
    );
  }

  if (recommendation.kind === 'rest') {
    return (
      <Block device="field">
        <SectionLabel label="Train today" />
        <Text className="mt-2 font-serif text-[19px] font-semibold text-ink">Rest day</Text>
        <Text className="mt-1.5 font-serif text-[14px] leading-6 text-ink-secondary">
          {recommendation.why}
        </Text>
        <StartEmptyButton onPress={onStartEmpty} />
      </Block>
    );
  }

  const title =
    recommendation.kind === 'routine'
      ? recommendation.routineName
      : recommendation.muscles.map((m) => MUSCLE_LABEL[m]).join(' · ') || 'Fresh muscles';
  // A saved workout that has never had an exercise added to it. One flag drives
  // all three of the things the engine cannot fill in for it — the names, the
  // gauge and the "why" — so they cannot get out of step with each other.
  const emptyRoutine = recommendation.kind === 'routine' && recommendation.exercises.length === 0;
  const freshness =
    recommendation.kind === 'routine' && !emptyRoutine ? recommendation.freshness : null;
  const freshState = freshness == null ? null : freshnessState(freshness);

  return (
    // `cap` draws the sheet's accent/ink barber hatch over the stamp's top edge
    // — the mark that separates "a card with a coloured border" from "a drawing
    // that has been stamped" (src/components/ui/block.tsx).
    <Block device={sessionOpen ? 'plate' : 'stamp'} cap={!sessionOpen}>
      <SectionLabel label="Train today" note="Recommended" />

      <Text className="mt-2 font-serif text-[20px] font-semibold leading-7 text-ink">{title}</Text>

      {/* Title → names → gauge → why → Start. The names are the card's
          EVIDENCE — what makes the title a concrete session rather than a
          label — so they sit directly under it, not as a footnote. */}
      {recommendation.exercises.length > 0 ? (
        <Text className="mt-1.5 font-serif text-[13px] leading-5 text-ink-muted" numberOfLines={2}>
          {recommendation.exercises.map((e) => e.name).join(' · ')}
        </Text>
      ) : null}

      {/*
        The freshness gauge — pin, drop line, bordered track, fill, quarter
        ticks, numbered scale (src/components/ui/gauge.tsx).

        ⚠️ The fill is BIOLOGY and takes a signal cut, never the accent — this
        card is bordered in pine and its Start button is filled pine, which
        makes this the most likely spot in the app to paint chrome onto a
        biological state. `Gauge` takes a `tone` from a closed union of
        biological states, so there is no colour prop for the accent to arrive
        through. `qualifier` is the other half of the honesty — see the
        component note above.
      */}
      {freshness != null && freshState != null ? (
        <View className="mt-1">
          <Gauge
            value={freshness}
            tone={freshnessTone(freshState)}
            pin={`${freshness}% FRESH`}
            qualifier={hasHistory ? undefined : 'no sessions logged'}
            accessibilityLabel={`Freshness ${freshness} percent, ${FRESHNESS_SPOKEN[freshState]}`}
          />
        </View>
      ) : null}

      {/* The engine builds the "why" out of the session's muscles, which an
          empty saved workout has none of. Empty is AUTHORED, never blank (§5),
          and the authored version says what would fix it. */}
      <Text className="mt-3.5 font-serif text-[14px] leading-6 text-ink-secondary">
        {emptyRoutine ? 'No exercises in this saved workout yet.' : recommendation.why}
      </Text>

      {/* Two doors into a session: the engine's pick, or a blank sheet. The
          recommended start is the screen's one accent; the empty start is a
          ghost — a real alternative, not a second claim on the budget. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Start the recommended workout"
        onPress={onStart}
        className={`mt-4 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn py-3 ${
          sessionOpen ? 'border border-hairline active:bg-paper-dim' : 'bg-pine active:opacity-70'
        }`}>
        <Ionicons
          name="play"
          size={sessionOpen ? 15 : 17}
          color={sessionOpen ? palette.inkSecondary : palette.pineOn}
        />
        {sessionOpen ? (
          <Text className="font-label text-[12px] font-semibold uppercase tracking-[1px] text-ink">
            Start recommended instead
          </Text>
        ) : (
          <Text className="font-label text-[15px] font-semibold text-pine-on">
            Start recommended
          </Text>
        )}
      </Pressable>
      <StartEmptyButton onPress={onStartEmpty} />
    </Block>
  );
}

/** The blank-sheet door — a ghost action under the recommended start. */
function StartEmptyButton({ onPress }: { onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Start an empty workout"
      onPress={onPress}
      className="mt-2 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn border border-hairline active:bg-paper-dim">
      <Ionicons name="add" size={16} color={palette.inkSecondary} />
      <Text className="font-label text-[12px] font-semibold uppercase tracking-[1px] text-ink">
        Start empty
      </Text>
    </Pressable>
  );
}

/**
 * Weekly volume vs landmarks — the **margin annotation** device. This is a
 * short piece of advice about the week, not a record of it, so it belongs in
 * the margin rather than on a plate. The muscle names ride in the serif voice
 * with their set counts inline, the way a number inside a sentence does.
 */
function WeeklyVolume({ volume }: { volume: MuscleVolume[] }) {
  const total = volume.reduce((acc, v) => acc + v.sets, 0);
  const { under, over } = volumeAttention(volume);

  if (total === 0) {
    return (
      <Block device="margin">
        <SectionLabel label="Weekly volume" />
        {/* The absence, then the reference the numbers get read against. */}
        <Text className="mt-1.5 font-serif text-[13px] leading-5 text-ink-secondary">
          No sets logged this week yet. Weekly sets per muscle are measured against its productive
          range (MEV–MRV).
        </Text>
      </Block>
    );
  }

  return (
    <Block device="margin">
      <SectionLabel label="Weekly volume" />
      {under.length > 0 ? (
        <View className="mt-1.5">
          <Text className="font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
            Add volume
          </Text>
          <Text className="mt-0.5 font-serif text-[14px] leading-5 text-ink">
            {under.join(' · ')}
          </Text>
        </View>
      ) : null}
      {over.length > 0 ? (
        <View className="mt-1.5">
          <Text className="font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
            Ease off
          </Text>
          <Text className="mt-0.5 font-serif text-[14px] leading-5 text-ink">
            {over.join(' · ')}
          </Text>
        </View>
      ) : null}
      {under.length === 0 && over.length === 0 ? (
        <Text className="mt-1.5 font-serif text-[13px] leading-5 text-ink-secondary">
          On track — every trained muscle is inside its productive range this week.
        </Text>
      ) : null}
    </Block>
  );
}

/**
 * One ruled line of the Saved-workouts plate. Tapping the row STARTS it — which
 * the row says out loud ("Tap to start · …"), because a pencil sits in the same
 * row with its own tap target, and a row that states nothing about itself but a
 * date leaves the reader guessing which of the two taps runs it.
 *
 * Head, dashed rule, foot — the sheet's `.cf-progcard` rhythm, kept as a ruled
 * row in one shared plate rather than a card per entry (a plate per entry would
 * nest a device inside a device, which this design forbids).
 */
function SavedWorkoutRow({
  routine,
  today,
  onStart,
  onEdit,
}: {
  routine: RoutineListItem;
  today: string;
  onStart: () => void;
  onEdit: () => void;
}) {
  const last =
    routine.lastStartedAt == null
      ? 'Tap to start · never run'
      : `Tap to start · last ${dayLabel(routine.lastStartedAt.slice(0, 10), today).toLowerCase()}`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Start ${routine.name}. ${routine.exerciseCount} exercises, ${routine.totalSets} sets.`}
      onPress={onStart}
      className="min-h-[44px] justify-center py-2.5 active:opacity-60">
      <View className="flex-row items-center gap-2">
        <Text className="flex-1 font-serif text-[16px] font-semibold text-ink">{routine.name}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Edit ${routine.name}`}
          onPress={onEdit}
          hitSlop={12}
          className="h-8 w-8 items-center justify-center active:opacity-60">
          <Ionicons name="create-outline" size={17} color={palette.inkMuted} />
        </Pressable>
      </View>
      {/* Head, dashed rule, foot — the sheet's 10pt / 8pt rhythm around it. */}
      <View className="mt-2.5">
        <DashedDivider />
      </View>
      <View className="mt-2 flex-row items-center justify-between gap-3">
        <Text className="flex-1 font-label text-[10px] uppercase tracking-[1px] text-ink-muted">
          {last}
        </Text>
        <Text className="font-mono text-[10px] text-ink-muted">
          {routine.exerciseCount} ex · {routine.totalSets} sets
        </Text>
      </View>
    </Pressable>
  );
}
