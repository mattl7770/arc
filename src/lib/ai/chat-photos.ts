/**
 * Photos in the Coach chat (round 4, C6, 2026-12-11) — the pure half.
 *
 * Owner: *"Photos in chat: camera + library button in the composer; photo sent
 * with that message and kept in the thread on the phone (rides the encrypted
 * backup); if food, the Coach can offer to log it through the usual card."*
 *
 * PURE — no expo, no database — so db/coach-memory.test.mjs runs it as is.
 *
 * ## Three rules this file holds
 *
 * 1. **A photo is sent with its message, and replayed only while it is
 *    recent.** Every later turn re-sends the history, and an image re-sent on
 *    each of the next thirty turns would cost its tokens thirty times for a
 *    question asked once. So a photo rides the wire while its message is among
 *    the last {@link PHOTO_REPLAY_MESSAGES} messages of the window (his message,
 *    the reply, and his answer to it: "yes, log it"), and after that the turn
 *    carries a one-line stand-in, so the model still knows a photo was there.
 *    The photo itself stays in the thread on the phone either way.
 *
 * 2. **A turn with a photo never saves at once.** "Save simple logs at once"
 *    is for figures and words he typed (write-gate.ts). Anything read off a
 *    photo is the model's estimate, so every write in that turn goes to the
 *    usual card. coach-service.ts applies it; {@link turnHasPhoto} decides it.
 *
 * 3. **What to do with a food photo is the model's call** (the standing
 *    principle: no judgment hard-coded). The turn context says a photo is
 *    attached and how logging from one works; it never says "log this".
 */
import type { ChatImage, ChatMessage } from '@/types/coach';

/** At most this many photos on one message. */
export const MAX_PHOTOS_PER_MESSAGE = 3;

/** A photo is re-sent while its message is within this many of the newest. */
export const PHOTO_REPLAY_MESSAGES = 3;

/** What an older photo turn carries instead of its image. */
export function photoStandIn(count: number): string {
  return count === 1
    ? '[He sent a photo with this message; it is no longer attached.]'
    : `[He sent ${count} photos with this message; they are no longer attached.]`;
}

/** Does the turn being answered carry a photo? */
export function turnHasPhoto(history: readonly ChatMessage[]): boolean {
  const latest = history[history.length - 1];
  return latest?.role === 'user' && (latest.images?.length ?? 0) > 0;
}

/**
 * The uncached turn-context line for a turn with a photo. Facts and the
 * rule, never a verdict on what the photo shows.
 */
export const PHOTO_TURN_NOTE =
  'Photo: his latest message has a photo attached. Look at it before you answer. If it shows ' +
  'food he ate or is about to eat, you may offer to log it; a meal you estimate from a photo ' +
  'goes through the usual confirmation card, never saved at once, and its items are your ' +
  'estimate, so say what you assumed about portions.';

/** One image block, as the Messages API takes it. */
export type WireImageBlock = {
  type: 'image';
  source: { type: 'base64'; media_type: 'image/jpeg'; data: string };
};

export function imageBlock(image: ChatImage): WireImageBlock {
  return {
    type: 'image',
    source: { type: 'base64', media_type: 'image/jpeg', data: image.base64Jpeg },
  };
}

/**
 * A user turn's wire content: the images first (the API reads an image best
 * ahead of the question about it), then the text, when there is any. A text
 * block is never empty, which the API rejects.
 */
export function userContentWithImages(
  text: string,
  images: readonly ChatImage[]
): ({ type: 'text'; text: string } | WireImageBlock)[] {
  const blocks: ({ type: 'text'; text: string } | WireImageBlock)[] = images.map(imageBlock);
  if (text.trim().length > 0) blocks.push({ type: 'text', text });
  return blocks;
}
