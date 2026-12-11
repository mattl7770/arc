import Ionicons from '@expo/vector-icons/Ionicons';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import { Block, Divider } from '@/components/ui/block';
import { Screen } from '@/components/ui/screen';
import { SectionLabel } from '@/components/ui/section-label';
import { StackHeader } from '@/components/ui/stack-header';
import { palette } from '@/constants/theme';
import { useUnitPreferences } from '@/hooks/use-unit-preferences';
import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import {
  deleteTemplate,
  listTemplateItems,
  listTemplates,
  logMealFromTemplate,
  templateItemsToLog,
} from '@/lib/db/repositories/meal-templates';
import { confirmCaffeine } from '@/lib/nutrition/caffeine-confirm';
import { logDayFromParam, logTimeFor } from '@/lib/nutrition/log-day';
import { fmtAmount, fmtInt, fmtQty, macroLine, portionLabel } from '@/lib/nutrition/format';
import type { MealTemplateItemRow, MealTemplateSummary } from '@/lib/nutrition/types';
import type { VolumeUnit } from '@/lib/user/types';

/**
 * Meal templates (0015) — reusable named meals, logged in one tap.
 *
 * Templates are captured retroactively: "Save as template" on a meal's detail
 * screen. Here they're browsed, expanded to see what's inside, and logged onto
 * today. Logging a template stamps out fresh meal_items (snapshots, not links),
 * so editing or deleting a template never touches meals already logged from it.
 *
 * Conformed Set treatment — one **ruled plate**: a list of records is a table,
 * so the templates are ruled rows of a single plate rather than a stack of
 * cards, and an expanded template opens *inside* its own row (devices never
 * nest, so the expansion carries no device of its own).
 *
 * **The ledger rule.** A template's summary kcal is `sum(ti.kcal)` over its
 * items (`listTemplates`), and expanding shows exactly those items with exactly
 * those numbers — so the row header is the sum of what the expansion reveals.
 *
 * **Accent budget: one.** "Log now" on the expanded template — and only one
 * template is ever expanded, so only one accent is ever on screen.
 */

/** "2 eggs (100 g)" / "150 g" / "250 ml" / "1.5 ×" — a template item's portion,
 * best-effort without the catalog serving name (template_items snapshot the
 * food, not its serving), and under the user's volume preference. A line
 * counted in its own pieces reads as a count first (0065), through the same
 * `portionLabel` → `piecesLabel` every logged row reads through, so a template
 * and the meal it logs say `2 eggs` the same way. */
function itemPortion(item: MealTemplateItemRow, volume: VolumeUnit): string | null {
  if (item.serving_qty != null && item.piece_name != null) {
    return portionLabel({ ...item, food_serving_name: null }, volume);
  }
  if (item.amount != null) return fmtAmount(item.amount, item.unit, volume);
  if (item.serving_qty != null) return `${fmtQty(item.serving_qty)} ×`;
  return null;
}

/** "1,240 kcal · 4 items" — the row's measured summary. */
function summaryLine(t: MealTemplateSummary): string {
  const count = `${t.itemCount} item${t.itemCount === 1 ? '' : 's'}`;
  return t.kcal != null ? `${fmtInt(t.kcal)} kcal · ${count}` : count;
}

export default function MealTemplatesScreen() {
  const router = useRouter();
  // The Eat tab's day in view (round 4, E4); absent means today.
  const { date } = useLocalSearchParams<{ date?: string }>();
  const [templates, setTemplates] = useState<MealTemplateSummary[]>(() => listTemplates(getDb()));
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [items, setItems] = useState<MealTemplateItemRow[]>([]);
  const [deleteArmed, setDeleteArmed] = useState(false);
  // Display-only: whether a millilitre portion READS as ml or oz.
  const { units } = useUnitPreferences();

  const reload = useCallback(() => {
    setTemplates(listTemplates(getDb()));
    setDeleteArmed(false);
  }, []);
  useFocusEffect(reload);

  const toggle = (id: string) => {
    setDeleteArmed(false);
    if (expandedId === id) {
      setExpandedId(null);
      return;
    }
    setItems(listTemplateItems(getDb(), id));
    setExpandedId(id);
  };

  /** Log it now — past his caffeine cut-off before a timed workout (item 72)
   *  it asks first, over the very items the template logs. */
  const logNow = (id: string) => {
    const day = logDayFromParam(date, todayISODate());
    const write = () => {
      logMealFromTemplate(getDb(), id, day, logTimeFor(day, todayISODate(), new Date()));
      router.back();
    };
    // The cut-off guards tonight's sleep; a past day's meal cannot move it.
    if (day !== todayISODate()) return write();
    confirmCaffeine(templateItemsToLog(getDb(), id), write);
  };

  const remove = (id: string) => {
    if (!deleteArmed) {
      setDeleteArmed(true);
      return;
    }
    deleteTemplate(getDb(), id);
    setExpandedId(null);
    reload();
  };

  return (
    <Screen scroll>
      <View className="pt-2">
        <StackHeader title="Meal templates" />
      </View>

      {templates.length === 0 ? (
        <View className="mt-4">
          <Block device="margin">
            <Text className="font-serif text-[15px] leading-6 text-ink">No templates yet.</Text>
            <Text className="mt-2 font-serif text-[14px] leading-6 text-ink-secondary">
              A meal saved from its detail screen appears here.
            </Text>
          </Block>
        </View>
      ) : (
        <View className="mt-4">
          <Block device="plate">
            <SectionLabel label="Your templates" note={`${templates.length} saved`} />
            <View className="mt-1">
              {templates.map((t, index) => {
                const expanded = expandedId === t.template.id;
                return (
                  <View key={t.template.id}>
                    <Divider first={index === 0} />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t.template.name}
                      accessibilityState={{ expanded }}
                      onPress={() => toggle(t.template.id)}
                      className="min-h-[44px] flex-row items-center gap-3 py-3 active:opacity-60">
                      <View className="flex-1">
                        <Text className="font-serif text-[15px] leading-5 text-ink">
                          {t.template.name}
                        </Text>
                        <Text className="mt-0.5 font-mono text-[10px] text-ink-muted">
                          {summaryLine(t)}
                        </Text>
                      </View>
                      <Ionicons
                        name={expanded ? 'chevron-up' : 'chevron-down'}
                        size={16}
                        color={palette.inkMuted}
                      />
                    </Pressable>

                    {/* The expansion sits inside the plate row and draws no
                        device of its own — devices never nest. Its items are
                        the arithmetic behind the summary line above. */}
                    {expanded ? (
                      <View className="pb-3 pl-3">
                        {items.map((item, itemIndex) => {
                          const portion = itemPortion(item, units.volume);
                          const line = macroLine(item);
                          return (
                            <View key={item.id}>
                              <Divider first={itemIndex === 0} />
                              <View className="flex-row items-baseline gap-3 py-2">
                                <View className="flex-1">
                                  <Text className="font-serif text-[14px] leading-5 text-ink">
                                    {item.name}
                                  </Text>
                                  {portion || line ? (
                                    <Text className="mt-0.5 font-mono text-[10px] text-ink-muted">
                                      {[portion, line].filter(Boolean).join(' · ')}
                                    </Text>
                                  ) : null}
                                </View>
                                <Text className="font-mono text-[12px] text-ink-secondary">
                                  {item.kcal != null ? fmtInt(item.kcal) : '—'}
                                </Text>
                              </View>
                            </View>
                          );
                        })}

                        <View className="mt-3 flex-row items-center gap-2">
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`Log ${t.template.name} now`}
                            onPress={() => logNow(t.template.id)}
                            className="min-h-[44px] flex-1 items-center justify-center rounded-btn bg-pine active:opacity-70">
                            <Text className="font-label text-[12px] font-semibold uppercase tracking-[1.2px] text-pine-on">
                              Log now
                            </Text>
                          </Pressable>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={
                              deleteArmed ? 'Tap again to delete template' : 'Delete template'
                            }
                            onPress={() => remove(t.template.id)}
                            className="min-h-[44px] items-center justify-center rounded-btn border border-hairline px-4 active:opacity-60">
                            <Text
                              className={
                                deleteArmed
                                  ? 'font-label text-[12px] font-semibold uppercase tracking-[1.2px] text-ink'
                                  : 'font-label text-[12px] uppercase tracking-[1.2px] text-ink-muted'
                              }>
                              {deleteArmed ? 'Confirm' : 'Delete'}
                            </Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </Block>
        </View>
      )}
    </Screen>
  );
}
