import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { ProposalRows } from '@/components/coach/proposal-card';
import { palette } from '@/constants/theme';
import type { StoredProposal } from '@/lib/ai/proposals';
import type { WeeklyCard } from '@/lib/ai/weekly-review';

/**
 * The Coach speaking first — Home's Coach card.
 *
 * This is the only thing on Home the user did not ask for: the output of an
 * automatic pass (src/lib/ai/coach-pass.ts). Since round 4 (owner, C5,
 * 2026-12-11) it is ONE line and what is waiting on him, and the rest folds:
 *
 *   THE LINE — what matters now. The pass's note when there is one (the Coach
 *   judged the moment worth a word, so it outranks the morning's opening), else
 *   the first line of the day's brief. Never written here: both are the
 *   model's, vetted where the pass stored them (proposals.ts `vetBrief`).
 *
 *   WAITING ON HIM — the drafts still pending, each with Approve and Decline:
 *   today's under "For your approval", the weekly review's under "Decisions for
 *   the week ahead". Never folded, because a decision behind a fold is a
 *   decision he does not know is open. An ANSWERED draft leaves Home at once
 *   (C3): the store bumps its version on the tap, the re-read drops it, and its
 *   one-line record stays in the thread (proposal-card.tsx).
 *
 *   MORE — the rest of the brief and "Your week" (the review's read and the
 *   door to its report), behind one fold. Opened from the start only when
 *   there is no line to lead with, because a card of nothing but a fold would
 *   be a closed drawer with no label.
 *
 * The rule-made brief that used to sit lower on Home as the fallback is gone
 * (C5): on a day the pass said nothing, Home says nothing from the Coach.
 *
 * Same porcelain slip as before, one eyebrow to mark that the Coach initiated
 * it. Tapping Reply opens the thread, where the note is already the latest turn.
 */
export function CoachNote({
  message,
  onDismiss,
  brief = null,
  proposals = [],
  busyId = null,
  onApprove,
  onDecline,
  week = null,
}: {
  message: string | null;
  onDismiss: () => void;
  brief?: string[] | null;
  proposals?: StoredProposal[];
  busyId?: string | null;
  onApprove?: (id: string) => void;
  onDecline?: (id: string) => void;
  week?: WeeklyCard | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const canAnswer = !!onApprove && !!onDecline;

  const waiting = canAnswer ? pendingOnly(proposals) : [];
  const weekWaiting = canAnswer && week ? pendingOnly(week.drafts) : [];

  const headline = message ?? brief?.[0] ?? null;
  // The brief lines the line did not already say.
  const restOfBrief = message ? (brief ?? []) : (brief?.slice(1) ?? []);
  const hasMore = restOfBrief.length > 0 || week !== null;
  const expanded = open || headline === null;

  const eyebrow = message
    ? 'Coach noticed'
    : brief
      ? 'Coach · today'
      : week
        ? 'Coach · your week'
        : 'Coach';

  return (
    <View className="rounded-card border border-hairline bg-porcelain p-4">
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center gap-2">
          <View className="h-1.5 w-1.5 rounded-full bg-pine" />
          <Text className="text-[11px] font-medium uppercase tracking-[2px] text-ink-muted">
            {eyebrow}
          </Text>
        </View>
        {message ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Dismiss the Coach's note"
            hitSlop={10}
            onPress={onDismiss}
            className="active:opacity-60">
            <Ionicons name="close" size={16} color={palette.inkMuted} />
          </Pressable>
        ) : null}
      </View>

      {headline ? <Text className="mt-3 text-[15px] leading-6 text-ink">{headline}</Text> : null}

      {waiting.length > 0 && onApprove && onDecline ? (
        <View className="mt-4">
          <Text className="font-label text-[10px] font-semibold uppercase tracking-[1.2px] text-ink-muted">
            For your approval
          </Text>
          <ProposalRows
            proposals={waiting}
            busyId={busyId}
            onApprove={onApprove}
            onDecline={onDecline}
          />
        </View>
      ) : null}

      {weekWaiting.length > 0 && onApprove && onDecline ? (
        <View className="mt-4">
          <Text className="font-label text-[10px] font-semibold uppercase tracking-[1.2px] text-ink-muted">
            Decisions for the week ahead
          </Text>
          <ProposalRows
            proposals={weekWaiting}
            busyId={busyId}
            onApprove={onApprove}
            onDecline={onDecline}
          />
        </View>
      ) : null}

      {hasMore && expanded ? (
        <View
          className={headline || waiting.length > 0 || weekWaiting.length > 0 ? 'mt-4' : 'mt-3'}>
          {restOfBrief.length > 0 ? (
            <View className="gap-1.5">
              {restOfBrief.map((line, index) => (
                <Text key={index} className="font-serif text-[13px] leading-5 text-ink-secondary">
                  {line}
                </Text>
              ))}
            </View>
          ) : null}
          {week ? <WeekSection week={week} spaced={restOfBrief.length > 0} /> : null}
        </View>
      ) : null}

      <View className="mt-3 flex-row items-center gap-5">
        {hasMore && headline !== null ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={open ? 'Show less from the Coach' : 'Show more from the Coach'}
            onPress={() => setOpen((was) => !was)}
            className="min-h-[44px] flex-row items-center gap-1 active:opacity-60">
            <Text className="font-label text-[10px] font-semibold uppercase tracking-[1.2px] text-ink-secondary">
              {open ? 'Less' : 'More'}
            </Text>
            <Ionicons
              name={open ? 'chevron-up' : 'chevron-down'}
              size={12}
              color={palette.inkMuted}
            />
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open the Coach conversation"
          onPress={() => router.push('/coach')}
          className="min-h-[44px] flex-row items-center gap-1 active:opacity-70">
          <Text className="text-sm font-medium text-pine">Reply</Text>
          <Ionicons name="chevron-forward" size={14} color={palette.pine} />
        </Pressable>
      </View>
    </View>
  );
}

/** Pending drafts only, each once (a weekly draft is never also a daily one). */
function pendingOnly(drafts: StoredProposal[]): StoredProposal[] {
  const seen = new Set<string>();
  return drafts.filter((p) => {
    if (p.status !== 'pending' || seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });
}

/** "Your week": the review's read and the door to its report. Its decisions are above. */
function WeekSection({ week, spaced }: { week: WeeklyCard; spaced: boolean }) {
  const router = useRouter();
  return (
    <View className={spaced ? 'mt-4' : undefined}>
      <View className="flex-row items-baseline justify-between">
        <Text className="font-label text-[10px] font-semibold uppercase tracking-[1.2px] text-ink-muted">
          Your week
        </Text>
        <Text className="font-mono text-[10px] text-ink-muted">{week.rangeLabel}</Text>
      </View>
      {week.read ? (
        <View className="mt-2 gap-1.5">
          {week.read.map((line, index) => (
            <Text key={index} className="font-serif text-[13px] leading-5 text-ink-secondary">
              {line}
            </Text>
          ))}
        </View>
      ) : (
        <Text className="mt-2 font-serif text-[13px] leading-5 text-ink-secondary">
          {week.reportId
            ? 'The Coach read the week and had nothing to add to the numbers.'
            : 'This week’s report was deleted from Data › Reports.'}
        </Text>
      )}
      {week.reportId ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`Open the weekly review, ${week.rangeLabel}`}
          onPress={() =>
            router.push({ pathname: '/report-view', params: { id: week.reportId ?? '' } })
          }
          className="mt-2 min-h-[44px] flex-row items-center gap-1 self-start active:opacity-70">
          <Text className="text-sm font-medium text-ink-secondary">Open the report</Text>
          <Ionicons name="chevron-forward" size={14} color={palette.inkSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}
