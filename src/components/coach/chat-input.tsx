import Ionicons from '@expo/vector-icons/Ionicons';
import { useState } from 'react';
import { Alert, Image, Platform, Pressable, Text, TextInput, View } from 'react-native';

import { Divider } from '@/components/ui/block';
import { palette } from '@/constants/theme';
import { useDictation } from '@/hooks/use-dictation';
import { MAX_PHOTOS_PER_MESSAGE } from '@/lib/ai/chat-photos';
import { pickPhotoBase64, takePhotoBase64 } from '@/lib/media/photo-library';
import type { ChatImage } from '@/types/coach';

type Props = {
  /** Send the text and any photos attached (round 4, C6). */
  onSend: (text: string, images: ChatImage[]) => void;
  /**
   * A reply is streaming: sending is blocked, but the field stays open so the
   * owner can draft the next message while the Coach talks. Unchanged behaviour.
   */
  disabled?: boolean;
  /**
   * Set only when the composer must genuinely close — today, while a pending
   * write is awaiting a decision (00-design-spec.md §5: "the composer
   * disabled"). The string is shown above the field, because a control that
   * stops responding without saying why reads as a bug.
   */
  blockedReason?: string;
  /**
   * A draft the screen arrives holding — today, only the Protocols hub's empty
   * state, which routes here asking the Coach to draft a first protocol.
   *
   * Seeded, never SENT: arriving to find a question already asked would spend a
   * model call the user never authorised, on wording they never saw. Read once,
   * as the initial draft; the field owns its text after that, and the screen
   * keys this component on the incoming prompt so a second arrival reseeds
   * rather than being silently ignored.
   */
  initialText?: string;
};

/**
 * The message composer, pinned above the keyboard.
 *
 * Conformed Set treatment — the **recessed stock** of the `well` device: the
 * field is `paper-dim` inside a `paper-deep` edge, square, on a sheet-coloured
 * bar closed by a hairline. It is drawn with the well's own tokens rather than
 * wrapped in `<Block device="well">` because the Block carries fixed padding and
 * this field has to flex beside fixed 44pt buttons — same surface, same
 * reading, sized to the job.
 *
 * The send button is the screen's **one accent action**, and it holds the accent
 * only while it can actually be pressed. That is what keeps the budget honest
 * when the pending-write stamp is up: the stamp becomes the accent action and
 * this one drops to neutral, so the screen never shows two.
 *
 * "Neutral" is a **bordered recess** (`border-hairline` + `bg-paper-dim`), not a
 * `hairline` fill: muted ink on `hairline` is 2.98:1 and fails AA outright,
 * while on `paper-dim` it is the documented 5.17:1.
 *
 * ## The photo button and the mic (round 4, 2026-12-11)
 *
 * **Photo (C6)**, at the left of the field: Take photo or Choose from library,
 * up to three a message, shown as thumbnails above the field with a × each.
 * They are sent with the message and kept in the thread (0070).
 *
 * **Mic (C7)** — this file used to explain why there was NO mic glyph: ARC had
 * no voice input to hand it to, and a glyph that does nothing is chrome that
 * does not pay rent. There is one now: on-device speech recognition
 * (src/lib/voice/dictation.ts), so the mic arrived with the capability, as that
 * note said it would. It takes the send button's place while the field is
 * empty (the Log box's pattern, and iMessage's), neutral like every control
 * that is not the one primary action; while listening it becomes a stop
 * control and the label above the field says so. Speaking fills the field; it
 * never sends. On a binary without the module the tap says the next build
 * carries it.
 *
 * Owns its own draft text so a keystroke doesn't re-render the whole thread.
 */
export function ChatInput({ onSend, disabled = false, blockedReason, initialText }: Props) {
  const [text, setText] = useState(initialText ?? '');
  const [images, setImages] = useState<ChatImage[]>([]);
  const [photoNote, setPhotoNote] = useState<string | null>(null);
  const dictation = useDictation(text, setText);
  const blocked = blockedReason !== undefined;
  const hasContent = text.trim().length > 0 || images.length > 0;
  const canSend = hasContent && !disabled && !blocked;
  const showMic = !hasContent || dictation.listening;
  const canAttach = !blocked && images.length < MAX_PHOTOS_PER_MESSAGE;

  const submit = () => {
    if (!canSend) return;
    if (dictation.listening) dictation.stop();
    onSend(text, images);
    setText('');
    setImages([]);
    setPhotoNote(null);
  };

  const attach = async (source: 'camera' | 'library') => {
    const picked = source === 'camera' ? await takePhotoBase64() : await pickPhotoBase64();
    switch (picked.kind) {
      case 'photo':
        setImages((was) =>
          [
            ...was,
            { base64Jpeg: picked.base64Jpeg, width: picked.width, height: picked.height },
          ].slice(0, MAX_PHOTOS_PER_MESSAGE)
        );
        setPhotoNote(null);
        return;
      case 'canceled':
        return;
      case 'denied':
        setPhotoNote('Camera access is off for ARC. Turn it on in the Settings app.');
        return;
      case 'unavailable':
        setPhotoNote('Photos need the next app build. They aren’t in this one yet.');
        return;
      case 'failed':
        setPhotoNote('That photo could not be read. Try another.');
        return;
    }
  };

  const openPhotoChoice = () => {
    if (!canAttach) return;
    if (Platform.OS === 'web') {
      void attach('library');
      return;
    }
    Alert.alert('Add a photo', undefined, [
      { text: 'Take photo', onPress: () => void attach('camera') },
      { text: 'Choose from library', onPress: () => void attach('library') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const label = blocked
    ? blockedReason
    : dictation.listening
      ? 'Listening… tap stop when done'
      : null;
  const note = dictation.note ?? photoNote;

  return (
    <View className="bg-paper">
      {/* The composer's top edge, where the docked bar meets the thread. Drawn
          as a rule rather than a `border-t`, which would box the whole bar —
          see Divider. It sits outside the padding so it spans the full width. */}
      <Divider />
      <View className="px-5 pb-2 pt-2.5">
        {label ? (
          <Text className="mb-2 font-label text-[10px] font-semibold uppercase tracking-[1.2px] text-ink-muted">
            {label}
          </Text>
        ) : null}

        {images.length > 0 ? (
          <View className="mb-2 flex-row gap-2">
            {images.map((image, index) => (
              <View key={index} className="border border-paper-deep">
                <Image
                  source={{ uri: `data:image/jpeg;base64,${image.base64Jpeg}` }}
                  style={{ width: 56, height: 56 }}
                  accessibilityLabel={`Photo ${index + 1} to send`}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Remove photo ${index + 1}`}
                  hitSlop={10}
                  onPress={() => setImages((was) => was.filter((_, i) => i !== index))}
                  className="absolute right-0 top-0 h-5 w-5 items-center justify-center bg-paper active:opacity-60">
                  <Ionicons name="close" size={12} color={palette.inkSecondary} />
                </Pressable>
              </View>
            ))}
          </View>
        ) : null}

        <View className="flex-row items-end gap-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Add a photo"
            accessibilityState={{ disabled: !canAttach }}
            disabled={!canAttach}
            onPress={openPhotoChoice}
            className={
              canAttach
                ? 'h-11 w-11 items-center justify-center border border-hairline bg-paper-dim active:opacity-60'
                : 'h-11 w-11 items-center justify-center border border-hairline bg-paper-dim opacity-50'
            }>
            <Ionicons name="camera-outline" size={20} color={palette.inkSecondary} />
          </Pressable>

          <View
            className={
              blocked
                ? 'max-h-32 flex-1 justify-center border border-paper-deep bg-paper-dim px-3.5 opacity-60'
                : 'max-h-32 flex-1 justify-center border border-paper-deep bg-paper-dim px-3.5'
            }>
            <TextInput
              value={text}
              onChangeText={setText}
              editable={!blocked}
              placeholder="Message the Coach"
              placeholderTextColor={palette.inkMuted}
              multiline
              // Enter sends on web; Shift+Enter (and native return) still add a line.
              onKeyPress={
                Platform.OS === 'web'
                  ? (event) => {
                      const native = event.nativeEvent as { key?: string; shiftKey?: boolean };
                      if (native.key === 'Enter' && !native.shiftKey) {
                        event.preventDefault();
                        submit();
                      }
                    }
                  : undefined
              }
              className="py-2.5 font-serif text-[15px] leading-5 text-ink"
              accessibilityLabel="Message the Coach"
            />
          </View>

          {showMic ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={dictation.listening ? 'Stop dictation' : 'Dictate a message'}
              accessibilityState={{ disabled: blocked }}
              disabled={blocked}
              onPress={dictation.toggle}
              className="h-11 w-11 items-center justify-center border border-hairline bg-paper-dim active:opacity-60">
              <Ionicons
                name={dictation.listening ? 'stop' : 'mic-outline'}
                size={20}
                color={palette.inkSecondary}
              />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Send"
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={submit}
              className={
                canSend
                  ? 'h-11 w-11 items-center justify-center bg-pine active:opacity-70'
                  : 'h-11 w-11 items-center justify-center border border-hairline bg-paper-dim'
              }>
              <Ionicons
                name="arrow-up"
                size={20}
                color={canSend ? palette.pineOn : palette.inkMuted}
              />
            </Pressable>
          )}
        </View>

        {note ? (
          <Text className="mt-2 font-serif text-[12px] leading-5 text-ink-muted">{note}</Text>
        ) : null}
      </View>
    </View>
  );
}
