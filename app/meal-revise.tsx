import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native';

import {
  reviewKcal,
  QuestionsPlate,
  ReviewItemsPlate,
  rowsFromEstimate,
  rowsToMealItems,
} from '@/components/nutrition/estimate-review';
import { SearchedLines } from '@/components/coach/searched-lines';
import { Block, Divider } from '@/components/ui/block';
import { Screen } from '@/components/ui/screen';
import { SectionLabel } from '@/components/ui/section-label';
import { StackHeader } from '@/components/ui/stack-header';
import { palette } from '@/constants/theme';
import { useUnitPreferences } from '@/hooks/use-unit-preferences';
import { getDb } from '@/lib/db/client';
import {
  getMeal,
  listMealItems,
  refreshMealName,
  replaceMealItems,
} from '@/lib/db/repositories/nutrition';
import { downscaleJpeg, pickPhotoBase64 } from '@/lib/media/photo-library';
import {
  attachMealPhoto,
  type CapturedPhoto,
  mealPhotosBase64,
} from '@/lib/media/meal-photo-store';
import {
  ArcCameraView,
  type CameraHandle,
  isCameraAvailable,
  useCameraPermission,
} from '@/lib/media/camera';
import { changeLine, mealChanges } from '@/lib/nutrition/meal-changes';
import { reviewKcal as rowKcal } from '@/lib/nutrition/review-rows';
import { assembleMealItems, type MealItemNode } from '@/lib/nutrition/composite';
import { queueMealRevision } from '@/lib/db/repositories/pending-estimates';
import {
  groundMealEstimate,
  isMealEstimationAvailable,
  type MealEstimate,
  loggedToRevisionItems,
  MealEstimationUnavailableError,
  reassessMeal,
  reviseMeal,
} from '@/lib/nutrition/estimate';
import { caffeineMgOf } from '@/lib/nutrition/caffeine-cutoff';
import { confirmCaffeine } from '@/lib/nutrition/caffeine-confirm';
import { isQueueableFailure } from '@/lib/nutrition/estimate-queue';
import {
  clearEstimateCheck,
  estimateFromLogged,
  readEstimateCheck,
} from '@/lib/nutrition/meal-check';
import { useEstimateQuestions } from '@/hooks/use-estimate-questions';
import { useReviewDraft } from '@/hooks/use-review-draft';
import { fmtAmount, fmtInt, pieceCount } from '@/lib/nutrition/format';
import type { MealItemWithServing, NewMealItem } from '@/lib/nutrition/types';
import type { VolumeUnit } from '@/lib/user/types';
import { apiKeyStore } from '@/lib/ai/api-key-store';
import type { WebSearchSummary } from '@/lib/ai/web-search';

/**
 * Correcting a logged meal in plain English (owner, 2026-08-12): *"I should be
 * able to use plain-text input to have AI edit a meal. I.e. 'Actually, that was
 * cooked in olive oil not butter' and it then makes those changes."*
 *
 * ## Why a screen and not an inline field
 *
 * A revision REPLACES a record that already exists — the meal is in the day's
 * totals, in the Coach's snapshot, in the week's history. That makes it a
 * pending write in the strict sense of 00-design-spec.md §5, and a pending write
 * gets a proposal, a stated consequence, and a confirm. Inline on the meal
 * screen it would have had to draw the old numbers and the new ones at once,
 * which is the one thing §5 forbids: never draw a decision and its outcome
 * simultaneously.
 *
 * ## The pipeline is the estimator's, deliberately
 *
 * `reviseMeal` hands the model the meal as it stands plus the correction and
 * asks for THE WHOLE revised item list in the estimator's own JSON shape — so
 * `parseMealEstimate` validates it, `groundMealEstimate` re-prices it against
 * the catalog, and the review below is the same editable table with the same
 * guarantees as app/meal-estimate.tsx. One schema, one parser, one review.
 *
 * A full list rather than a patch is also what makes the model's restraint
 * CHECKABLE: the rows that should not have moved are on screen next to the ones
 * that did, and the user reads them before anything is written.
 *
 * ## Three honesty rules this screen holds
 *
 * - **Nothing is written until Save**, and Save replaces items only —
 *   `replaceMealItems` never touches the meal's date, time, name, notes or
 *   source (src/lib/db/repositories/nutrition.ts).
 * - **The ledger sums to its own total.** The Items label carries the total of
 *   the rows visible beneath it, recomputed from each row's live amount.
 * - **No data, no number.** A row the model could not price shows an em-dash,
 *   never a stand-in zero.
 *
 * ## Conformed Set surface system
 *
 *   Correction   → **recessed well**: a capture surface is stock you write on,
 *                  so the well IS the field and the `TextInput` inside it is
 *                  bare (form (a), src/components/ui/block.tsx).
 *   Current/new  → **ruled plate**: both are records, and a record is a table.
 *   Prose        → **margin annotation** (the model's note, the error reason).
 *
 * **Accent budget: one per phase.** Apply (input), Save changes (review). The
 * phases are exclusive.
 */

type Phase =
  | { kind: 'input' }
  /** The Photo door's viewfinder (round 4, L3). */
  | { kind: 'camera' }
  | { kind: 'working' }
  | {
      kind: 'review';
      /** The model's title for the whole meal — a reassessment renames the
       *  meal with it on save, unless he typed the name (L6). */
      title: string;
      notes: string | null;
      searches: WebSearchSummary[];
      /** The one line owed after the API refused search on this key, or null. */
      notice: string | null;
    }
  /** The correction never reached the model, so it was kept (0057, backlog C3).
   *  The meal keeps the items it has until the drain lands. */
  | { kind: 'queued' }
  | { kind: 'error'; message: string };

export default function MealReviseScreen() {
  const router = useRouter();
  // `issue` is the meal screen's one question, answered (0066, item 86): a
  // macros correction is usually read off a label, so the example says so.
  // `check=1` (round 4, L7): the questions an offline estimate asked, answered
  // over the meal's own items — no model call, the same chips as a review.
  const { id, issue, check, mode } = useLocalSearchParams<{
    id?: string;
    issue?: string;
    check?: string;
    /** Round 4, L3: the meal screen's Photo and Describe doors. Either one
     *  REASSESSES the whole meal from its photos and items; absent is the
     *  plain correction ("Adjust with AI"). */
    mode?: string;
  }>();
  const mealId = typeof id === 'string' ? id : '';
  const reassess = mode === 'photo' || mode === 'describe';
  const [permission, requestPermission] = useCameraPermission();
  const cameraRef = useRef<CameraHandle | null>(null);
  const Camera = ArcCameraView;
  // The new photo, held until Save attaches it to the meal (as the estimator
  // holds its own): a discarded reassessment leaves no file behind.
  const [photo, setPhoto] = useState<CapturedPhoto | null>(null);

  // Read once in the initializer (op-sqlite is synchronous). The meal cannot
  // change underneath this screen in a single-user app, and re-reading on focus
  // would silently swap the "before" out from under an open proposal.
  const [meal] = useState(() => getMeal(getDb(), mealId));
  const [before] = useState<MealItemWithServing[]>(() => listMealItems(getDb(), mealId));
  // The same rows as the one-level tree (0058) — what "As logged" draws and
  // what the model is shown.
  const beforeTree = assembleMealItems(before);
  // Display-only: whether a millilitre portion READS as ml or oz.
  const { units } = useUnitPreferences();

  const available = isMealEstimationAvailable();
  const [phase, setPhase] = useState<Phase>(() =>
    mode === 'photo' && isCameraAvailable() ? { kind: 'camera' } : { kind: 'input' }
  );
  const [instruction, setInstruction] = useState('');
  // The review's rows, every edit the table can make, and the Undo for its ×
  // (src/hooks/use-review-draft.ts) — shared with app/meal-estimate.tsx.
  const draft = useReviewDraft();
  const rows = draft.rows;
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  // A revision may ask too (owner decision, C5): a correction can be as
  // ambiguous as a first description, and it is the same one-call shape. An
  // answer closes an open Undo (the CLOSING setter), as on the estimator.
  const asking = useEstimateQuestions({
    rows,
    setRows: draft.replace,
    mealName: () => meal?.name ?? 'Meal',
    onError: (message) => setPhase({ kind: 'error', message }),
    countIsEaten: true,
  });

  /** Turn a grounded revision into editable review rows — the estimator's own
   *  builder, so the two screens cannot drift apart in how they price or nest
   *  (src/components/nutrition/estimate-review.tsx). */
  const toReview = (estimate: MealEstimate) => {
    // The count on a logged meal is what was EATEN, and the model was told to
    // keep it — so the rows carry no whole, and read `ATE [3] SLICES` exactly
    // as the meal screen does. An `of [3]` here would invite typing the
    // pizza's eight over three logged slices.
    draft.replace(rowsFromEstimate(getDb(), estimate, { countIsEaten: true }));
    asking.begin(estimate.questions);
    setPhase({
      kind: 'review',
      title: estimate.title,
      notes: estimate.notes,
      searches: estimate.searches ?? [],
      notice: apiKeyStore.takeWebSearchNotice(),
    });
  };

  // Opened to answer what a drained estimate asked: the review is the meal as
  // logged, with the waiting questions over it. Once, on arrival (the first
  // focus; the ref keeps a return from a pushed screen from resetting it).
  const checkOpened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (check !== '1' || checkOpened.current || !meal) return;
      checkOpened.current = true;
      const waiting = readEstimateCheck(getDb(), mealId);
      if (waiting === null || waiting.questions.length === 0) return;
      toReview(estimateFromLogged(meal.name, beforeTree, waiting.questions));
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [check, meal, mealId])
  );
  /**
   * The Photo and Describe doors (round 4, L3): the whole meal reassessed from
   * every photo it has, its items as they stand, and the new photo and/or
   * words. Same review as a correction; nothing is written until Save.
   */
  const runReassess = async (captured: CapturedPhoto | null) => {
    if (!meal) return;
    const words = instruction.trim();
    if (!captured && words === '') return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPhoto(captured);
    setPhase({ kind: 'working' });
    try {
      const revised = await reassessMeal(
        { name: meal.name, items: loggedToRevisionItems(beforeTree) },
        {
          photos: mealPhotosBase64(getDb(), mealId),
          newPhoto: captured?.base64Jpeg ?? null,
          description: words === '' ? null : words,
        },
        controller.signal
      );
      toReview(groundMealEstimate(getDb(), revised));
    } catch (error) {
      if (controller.signal.aborted) return;
      // Words alone can wait for a connection, as a correction does (0057).
      // A new photo cannot ride that queue, so it says so instead.
      if (!captured && isQueueableFailure(error)) {
        try {
          queueMealRevision(getDb(), mealId, words);
          return setPhase({ kind: 'queued' });
        } catch (queueError) {
          console.warn('[meal-revise] could not queue the reassessment', queueError);
        }
      }
      setPhase({
        kind: 'error',
        message:
          error instanceof MealEstimationUnavailableError
            ? error.message
            : 'Couldn’t reassess this meal. Check your connection and try again.',
      });
    }
  };

  const choosePhoto = async () => {
    const picked = await pickPhotoBase64();
    if (picked.kind === 'canceled') return;
    if (picked.kind !== 'photo') {
      return setPhase({ kind: 'error', message: 'Couldn’t read that photo. Try another one.' });
    }
    await runReassess({ ...picked, source: 'library' });
  };

  const capturePhoto = async () => {
    try {
      const shot = await cameraRef.current?.takePictureAsync({ quality: 0.7 });
      if (!shot?.uri) return setPhase({ kind: 'input' });
      const shrunk = await downscaleJpeg(shot.uri, {
        source: { width: shot.width, height: shot.height },
      });
      if (!shrunk) return setPhase({ kind: 'error', message: 'Couldn’t process the photo.' });
      await runReassess({ ...shrunk, source: 'camera' });
    } catch {
      setPhase({ kind: 'error', message: 'Couldn’t take the photo. Describe it instead.' });
    }
  };

  const run = async () => {
    if (!meal) return;
    if (reassess) return runReassess(null);
    const text = instruction.trim();
    if (text === '') return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setPhase({ kind: 'working' });
    try {
      const revised = await reviseMeal(
        // The meal AS A TREE (0058): a composite goes to the model as one dish
        // with its parts indented beneath it, so "that pizza had no pepperoni"
        // is a correction to a part it can see, and "leave everything else
        // byte-identical" can mean something for the other two. The same
        // builder as the offline drain's, fiber included (2026-09-23).
        { name: meal.name, items: loggedToRevisionItems(beforeTree) },
        text,
        controller.signal
      );
      toReview(groundMealEstimate(getDb(), revised));
    } catch (error) {
      // A cancel is not a failure and gets no message — the screen is gone.
      if (controller.signal.aborted) return;
      // OFFLINE: keep the correction rather than making the user remember it
      // (0057, backlog C3). The meal is untouched meanwhile — its current items
      // are still correct and still countable — and the drain sends this
      // sentence against the items AS THEY STAND THEN, so a hand-edit made in
      // between is what the correction applies to.
      if (isQueueableFailure(error)) {
        try {
          queueMealRevision(getDb(), mealId, text);
          return setPhase({ kind: 'queued' });
        } catch (queueError) {
          console.warn('[meal-revise] could not queue the correction', queueError);
        }
      }
      setPhase({
        kind: 'error',
        message:
          error instanceof MealEstimationUnavailableError
            ? error.message
            : 'Couldn’t revise that meal. Check your connection and try again, or edit the items by hand.',
      });
    }
  };

  /**
   * Save the revision — past his caffeine cut-off before a timed workout (item
   * 72) it asks first, but only for caffeine the revision ADDS: the meal's own
   * caffeine as it stands is what he already answered for when he logged it.
   * It is measured at the meal's own day and time. Cancel leaves the review.
   */
  const save = () => {
    if (rows.length === 0) return;
    const items: NewMealItem[] = rowsToMealItems(rows);
    let priorMg = 0;
    try {
      priorMg = caffeineMgOf(listMealItems(getDb(), mealId));
    } catch (error) {
      console.warn('[meal-revise] could not read the meal’s caffeine', error);
    }
    confirmCaffeine(items, () => writeRevision(items), { into: mealId, priorMg });
  };

  const writeRevision = (items: NewMealItem[]) => {
    try {
      replaceMealItems(getDb(), mealId, items);
      // Whatever an offline estimate asked is answered by this save (L7).
      clearEstimateCheck(getDb(), mealId);
      if (reassess) {
        // The new photo joins the meal's own, and the name follows the whole
        // meal by the model's title, unless he typed it (L6).
        if (photo) attachMealPhoto(getDb(), mealId, photo);
        refreshMealName(getDb(), mealId, phase.kind === 'review' ? phase.title : null);
      }
      router.back();
    } catch (error) {
      console.warn('[meal-revise] save failed', error);
      setPhase({ kind: 'error', message: 'Couldn’t save the revision. Try again.' });
    }
  };

  if (!meal) {
    return (
      <Screen>
        <View className="pt-2">
          <StackHeader title="Adjust" />
        </View>
        <Text className="mt-6 font-serif text-[14px] leading-6 text-ink-secondary">
          This meal is gone — it may have been deleted.
        </Text>
      </Screen>
    );
  }

  if (!available) {
    return (
      <Screen scroll>
        <View className="pt-2">
          <StackHeader title="Adjust" />
        </View>
        <View className="mt-4">
          <Block device="margin">
            <Text className="font-serif text-[15px] leading-6 text-ink-secondary">
              Adjusting a meal in words needs a model key — the same one the Coach uses.
            </Text>
            <Text className="mt-2 font-serif text-[14px] leading-6 text-ink-muted">
              Add one in Settings › Coach. Editing items by hand works offline.
            </Text>
          </Block>
        </View>
      </Screen>
    );
  }

  // The total of the rows actually on screen, at their live amount — a ledger
  // sums to its own total, so this moves with every edit and removal, and a
  // composite contributes its parts rather than a stored headline.
  const reviewTotal = reviewKcal(rows);
  const beforeKcal = meal.kcal;
  // What changed, line by line (round 4, L3): the meal as it stands against
  // the rows on screen, so an edit to a row moves its line too.
  const changes =
    phase.kind === 'review'
      ? mealChanges(
          beforeTree.map((node) => ({
            name: node.item.name,
            kcal: node.kind === 'composite' ? node.rolled.kcal : node.item.kcal,
          })),
          rows.map((row) => ({ name: row.name, kcal: rowKcal([row]) }))
        )
      : [];
  const heading = mode === 'photo' ? 'Add a photo' : mode === 'describe' ? 'Describe' : 'Adjust';

  return (
    <Screen scroll>
      <View className="pt-2">
        <StackHeader title={heading} parent="Meal" />
      </View>

      <Text className="mt-2 font-serif text-[15px] leading-6 text-ink">{meal.name}</Text>
      <Text className="font-mono text-[11px] text-ink-muted">
        {meal.date} · {meal.time ?? '—'}
        {beforeKcal !== null ? ` · ${fmtInt(beforeKcal)} kcal` : ''}
      </Text>

      {phase.kind === 'camera' ? (
        Camera === null ? (
          <Text className="mt-6 font-serif text-[14px] leading-6 text-ink-secondary">
            The camera isn’t in this build. Choose a photo instead.
          </Text>
        ) : !permission ? (
          <Text className="mt-6 font-serif text-[14px] text-ink-secondary">
            Preparing the camera…
          </Text>
        ) : !permission.granted ? (
          <View className="mt-6">
            <Text className="font-serif text-[14px] leading-6 text-ink-secondary">
              Photographing a meal needs camera access.
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Allow camera"
              onPress={() => void requestPermission()}
              className="mt-3 min-h-[44px] items-center justify-center rounded-btn bg-pine py-3 active:opacity-70">
              <Text className="font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-pine-on">
                Allow camera
              </Text>
            </Pressable>
          </View>
        ) : (
          <View className="mt-4">
            <View className="aspect-square w-full overflow-hidden border border-hairline bg-ink">
              <Camera ref={cameraRef} style={{ flex: 1 }} facing="back" />
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Capture photo"
              onPress={() => void capturePhoto()}
              className="mt-3 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn bg-pine py-3 active:opacity-70">
              <Ionicons name="camera" size={18} color={palette.pineOn} />
              <Text className="font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-pine-on">
                Capture
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Choose a photo or describe it instead"
              onPress={() => setPhase({ kind: 'input' })}
              className="mt-2 min-h-[44px] items-center justify-center active:opacity-60">
              <Text className="font-label text-[12px] uppercase tracking-[1.2px] text-ink-muted">
                Choose a photo or add words
              </Text>
            </Pressable>
          </View>
        )
      ) : null}

      {phase.kind === 'input' || phase.kind === 'working' ? (
        <>
          {/* AS LOGGED — the "before" the correction is about. Drawn first, so
              the user is describing a change to something they can see. */}
          <View className="mt-6">
            {/* The tally counts what the plate DRAWS — one row per pizza, not
                one per part (the same question `mealItemCounts` answers). */}
            <SectionLabel label="As logged" note={String(beforeTree.length)} />
            {before.length === 0 ? (
              <Text className="mt-2 font-serif text-[14px] leading-6 text-ink-secondary">
                This meal has no items — its totals were typed in directly. A correction here can
                still itemize it.
              </Text>
            ) : (
              <View className="mt-2">
                <AsLoggedPlate tree={beforeTree} volume={units.volume} />
              </View>
            )}
          </View>

          {/* THE CORRECTION — a capture surface, so a well with a bare input. */}
          <View className="mt-6">
            <Block device="well">
              <SectionLabel label={reassess ? 'What else was there' : 'What was different'} />
              <TextInput
                value={instruction}
                onChangeText={setInstruction}
                placeholder={
                  reassess
                    ? mode === 'photo'
                      ? 'Optional, e.g. the fries were a large'
                      : 'e.g. a side of fries and a Coke'
                    : issue === 'macros'
                      ? 'e.g. the label says 20 g protein and 210 kcal'
                      : 'e.g. that was cooked in olive oil, not butter'
                }
                placeholderTextColor={palette.inkMuted}
                multiline
                editable={phase.kind === 'input'}
                accessibilityLabel={
                  reassess ? 'Describe what else was in the meal' : 'Describe what was different'
                }
                className="mt-2 min-h-[72px] font-serif text-[15px] leading-6 text-ink"
              />
            </Block>
          </View>

          {phase.kind === 'working' ? (
            <View className="mt-8 items-center">
              <ActivityIndicator color={palette.ink} />
              <Text className="mt-3 font-serif text-[14px] text-ink-secondary">
                Working out the change…
              </Text>
            </View>
          ) : (
            <>
              {mode === 'photo' ? (
                <View className="mt-3 flex-row gap-2">
                  {isCameraAvailable() ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Take a photo of the meal"
                      onPress={() => setPhase({ kind: 'camera' })}
                      className="min-h-[44px] flex-1 flex-row items-center justify-center gap-2 rounded-btn border border-hairline py-3 active:opacity-60">
                      <Ionicons name="camera-outline" size={18} color={palette.inkSecondary} />
                      <Text className="font-label text-[13px] uppercase tracking-[1.2px] text-ink">
                        Take a photo
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Choose a photo from the library"
                    onPress={() => void choosePhoto()}
                    className="min-h-[44px] flex-1 flex-row items-center justify-center gap-2 rounded-btn border border-hairline py-3 active:opacity-60">
                    <Ionicons name="images-outline" size={18} color={palette.inkSecondary} />
                    <Text className="font-label text-[13px] uppercase tracking-[1.2px] text-ink">
                      Choose a photo
                    </Text>
                  </Pressable>
                </View>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={reassess ? 'Reassess the meal' : 'Apply this correction'}
                accessibilityState={{ disabled: instruction.trim() === '' }}
                disabled={instruction.trim() === ''}
                onPress={() => void run()}
                className={
                  instruction.trim() === ''
                    ? 'mt-3 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn border border-paper-deep py-3'
                    : 'mt-3 min-h-[44px] flex-row items-center justify-center gap-2 rounded-btn bg-pine py-3 active:opacity-70'
                }>
                <Ionicons
                  name="sparkles-outline"
                  size={18}
                  color={instruction.trim() === '' ? palette.inkMuted : palette.pineOn}
                />
                <Text
                  className={
                    instruction.trim() === ''
                      ? 'font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-ink-muted'
                      : 'font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-pine-on'
                  }>
                  {reassess ? 'Reassess' : 'Apply'}
                </Text>
              </Pressable>

              <View className="mt-4">
                <Block device="margin">
                  <Text className="font-serif text-[13px] leading-5 text-ink-muted">
                    {reassess
                      ? 'The whole meal is looked at again, with every photo it has. You see what changed before anything is saved.'
                      : 'The meal’s time, name and notes are never changed here.'}
                  </Text>
                </Block>
              </View>
            </>
          )}
        </>
      ) : null}

      {/* QUEUED — what happened, then what will happen. Not an error: the
          sentence was recorded, the meal is intact, and the numbers are owed. */}
      {phase.kind === 'queued' ? (
        <View className="mt-6">
          <Block device="margin">
            <Text className="font-serif text-[15px] leading-6 text-ink">
              No connection, so the correction is waiting.
            </Text>
            <Text className="mt-2 font-serif text-[14px] leading-6 text-ink-secondary">
              The meal still holds the {before.length} item{before.length === 1 ? '' : 's'} it had.
              ARC applies your correction the next time you open the app with a connection — against
              the items as they stand then, so anything you change in the meantime is kept.
            </Text>
          </Block>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Done"
            onPress={() => router.back()}
            className="mt-4 min-h-[44px] items-center justify-center rounded-btn border border-ink py-3 active:opacity-60">
            <Text className="font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-ink">
              Done
            </Text>
          </Pressable>
        </View>
      ) : null}

      {phase.kind === 'error' ? (
        <View className="mt-6">
          <Block device="margin">
            <Text className="font-serif text-[14px] leading-6 text-ink-secondary">
              {phase.message}
            </Text>
          </Block>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Try again"
            onPress={() => setPhase({ kind: 'input' })}
            className="mt-4 min-h-[44px] items-center justify-center rounded-btn border border-ink py-3 active:opacity-60">
            <Text className="font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-ink">
              Try again
            </Text>
          </Pressable>
        </View>
      ) : null}

      {phase.kind === 'review' ? (
        <View className="mt-6">
          {phase.searches.length > 0 || phase.notice ? (
            <View className="mb-3">
              <SearchedLines searches={phase.searches} notice={phase.notice} />
            </View>
          ) : null}
          {phase.notes ? (
            <View className="mb-4">
              <Block device="margin">
                <Text className="font-serif text-[13px] leading-5 text-ink-secondary">
                  {phase.notes}
                </Text>
              </Block>
            </View>
          ) : null}

          {/* What changed (round 4, L3), above the questions and the table:
              the lines say it, the table below is the whole record. */}
          {changes.length > 0 ? (
            <View className="mb-4">
              <Block device="margin">
                {changes.map((change, index) => (
                  <Text
                    key={`${change.kind}-${change.name}-${index}`}
                    className="font-serif text-[13px] leading-5 text-ink-secondary">
                    {changeLine(change)}
                  </Text>
                ))}
              </Block>
            </View>
          ) : null}

          {/* Above the table, for the reason it is above the table on the
              estimator: the rows are the answer. */}
          {asking.questions.length > 0 ? (
            <View className="mb-4">
              <QuestionsPlate
                questions={asking.questions}
                answers={asking.answers}
                otherFor={asking.otherFor}
                typed={asking.typed}
                otherText={asking.otherText}
                otherBusy={asking.otherBusy}
                handlers={asking.handlers}
              />
            </View>
          ) : null}

          <ReviewItemsPlate
            rows={rows}
            label="Revised"
            emptyNote="No items left. Go back and try a different correction — a meal cannot be saved empty."
            handlers={draft.handlers}
            undo={
              draft.offer
                ? {
                    offer: draft.offer,
                    onUndo: draft.undo,
                    windowKey: draft.offerKey,
                    onExpire: draft.expire,
                  }
                : null
            }
          />

          {/* The decision, in future tense, immediately above the control that
              makes it — and nothing after it but its other branch. */}
          <Text className="mt-5 font-serif text-[13px] leading-5 text-ink-muted">
            On save: these {rows.length} item{rows.length === 1 ? '' : 's'} replace what the meal
            holds now
            {beforeKcal !== null && reviewTotal !== null
              ? `, moving it from ${fmtInt(beforeKcal)} to ${fmtInt(reviewTotal)} kcal`
              : ''}
            {reassess
              ? '. The new photo is kept with it, and its name follows the meal unless you typed it. Going back writes nothing.'
              : '. Its date, time and name are untouched. Going back writes nothing.'}
          </Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Save these changes"
            accessibilityState={{ disabled: rows.length === 0 }}
            disabled={rows.length === 0}
            onPress={save}
            className={
              rows.length === 0
                ? 'mt-3 min-h-[44px] items-center justify-center rounded-btn border border-paper-deep py-3'
                : 'mt-3 min-h-[44px] items-center justify-center rounded-btn bg-pine py-3 active:opacity-70'
            }>
            <Text
              className={
                rows.length === 0
                  ? 'font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-ink-muted'
                  : 'font-label text-[13px] font-semibold uppercase tracking-[1.2px] text-pine-on'
              }>
              Save changes
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Discard this revision"
            onPress={() => setPhase({ kind: 'input' })}
            className="mt-2 min-h-[44px] items-center justify-center active:opacity-60">
            <Text className="font-label text-[12px] uppercase tracking-[1.2px] text-ink-muted">
              Discard
            </Text>
          </Pressable>
        </View>
      ) : null}
    </Screen>
  );
}

/**
 * AS LOGGED — the meal as it stands, the "before" a correction is about.
 *
 * Read-only, and a composite is drawn OPEN: this plate is context for a
 * sentence the user is about to write, and hiding the pepperoni would hide the
 * very row he means to correct.
 *
 * **A counted dish reads in its pieces** (0059; the owner, on the device,
 * 2026-09-23: *"grams are still being used as the unit of measurement, when it
 * should've changed to slices"*). This plate printed a composite's summed grams
 * straight off `fmtAmount` and never asked whether the dish had a count, so a
 * three-slice pizza read `270 g` here while the meal screen said `3 slices`. It
 * now prints the count, through the one formatter every surface uses; the
 * grams are still on the plate, on the parts drawn beneath it. A plain item
 * counted in its own pieces reads the same way, `2 eggs` (2026-09-25).
 *
 * Exported for db/screens-render.test.mjs, and only for that: the screen draws
 * it only once a model key is set, and rendering it on its own lets the suite
 * pin it without one. Expo Router reads a route module's DEFAULT export; a named
 * one beside it is inert.
 */
export function AsLoggedPlate({ tree, volume }: { tree: MealItemNode[]; volume: VolumeUnit }) {
  return (
    <Block device="plate">
      {tree.map((node, index) => {
        // A composite's numbers are its parts'.
        const shown =
          node.kind === 'composite'
            ? {
                amount: node.rolled.amount,
                unit: node.rolled.unit,
                kcal: node.rolled.kcal,
              }
            : { amount: node.item.amount, unit: node.item.unit, kcal: node.item.kcal };
        const parts = node.kind === 'composite' ? node.components : [];
        const amount =
          pieceCount(node.item) ??
          (shown.amount !== null ? fmtAmount(Math.round(shown.amount), shown.unit, volume) : null);
        return (
          <View key={node.item.id}>
            <Divider first={index === 0} />
            <View className="min-h-[44px] flex-row items-center gap-3 py-2.5">
              <Text className="flex-1 font-serif text-[15px] leading-5 text-ink">
                {node.item.name}
                {parts.length > 0 ? (
                  <Text className="font-mono text-[10px] text-ink-muted">
                    {'  '}
                    {parts.length} parts
                  </Text>
                ) : null}
              </Text>
              {amount !== null ? (
                <Text className="font-mono text-[11px] text-ink-muted">{amount}</Text>
              ) : null}
              <Text className="w-12 text-right font-mono text-[13px] text-ink-secondary">
                {shown.kcal !== null ? fmtInt(shown.kcal) : '—'}
              </Text>
            </View>
            {parts.map((part) => (
              <View key={part.id} className="min-h-[36px] flex-row items-center gap-3 pb-2.5 pl-6">
                <Text className="flex-1 font-serif text-[14px] leading-5 text-ink-secondary">
                  {part.name}
                </Text>
                {part.amount !== null ? (
                  <Text className="font-mono text-[11px] text-ink-muted">
                    {fmtAmount(Math.round(part.amount), part.unit, volume)}
                  </Text>
                ) : null}
                <Text className="w-12 text-right font-mono text-[12px] text-ink-muted">
                  {part.kcal !== null ? fmtInt(part.kcal) : '—'}
                </Text>
              </View>
            ))}
          </View>
        );
      })}
    </Block>
  );
}
