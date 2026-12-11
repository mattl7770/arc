/**
 * Voice dictation (round 4, C7, 2026-12-11) — the ONLY file that touches
 * `expo-speech-recognition`.
 *
 * Owner: *"mic button in the Coach composer and the Log box using on-device
 * iOS speech recognition (no audio leaves the phone). Needs an EAS build."*
 *
 * ## On the device, or not at all
 *
 * Every start passes `requiresOnDeviceRecognition: true`. The native module
 * only sets that flag on the request when the recognizer reports on-device
 * support (ExpoSpeechRecognizer.swift: `if recognizer.supportsOnDeviceRecognition`),
 * so on a phone or language without it the same call would quietly go to
 * Apple's servers. That is why {@link startDictation} checks
 * `supportsOnDeviceRecognition()` FIRST and refuses (`no-on-device`) rather
 * than starting. "No audio leaves the phone" is a property of this check, not
 * of the flag alone.
 *
 * The locale is the device's (the recognizer the support check builds is the
 * device-locale one, so the start uses the same).
 *
 * Only the MICROPHONE is asked for. With on-device recognition iOS does not
 * require the speech-recognition grant, and its standard dialog tells the user
 * speech is sent to Apple, which here would be untrue.
 *
 * ## Guarded, like the calendar and HealthKit seams
 *
 * The package calls `requireNativeModule` at import time, which throws on any
 * binary without it (every build before the next EAS one), on web and in the
 * headless suites. So it is required lazily, inside try/catch, once; when it
 * is absent everything here reports `unavailable` and nothing throws. Do not
 * "simplify" it into a top-level import.
 */

/** Why a start did not start. */
export type DictationRefusal = 'unavailable' | 'no-on-device' | 'denied' | 'error';

export type DictationHandlers = {
  /** The transcript so far (partial while he speaks, then final). */
  onText: (transcript: string, isFinal: boolean) => void;
  /** Recognition ended, for whatever reason. */
  onEnd: () => void;
  /** An error code from the recognizer ("no-speech", "not-allowed", …). */
  onError: (code: string) => void;
};

type Subscription = { remove: () => void };
type ResultEvent = { isFinal?: boolean; results?: { transcript?: string }[] };
type ErrorEvent = { error?: string };

/** The slice of the module ARC uses. */
type SpeechModule = {
  start: (options: Record<string, unknown>) => void;
  stop: () => void;
  abort: () => void;
  requestMicrophonePermissionsAsync: () => Promise<{ granted?: boolean }>;
  supportsOnDeviceRecognition: () => boolean;
  addListener: (event: string, listener: (event: never) => void) => Subscription;
};

let cached: SpeechModule | null = null;
let loaded = false;

function load(): SpeechModule | null {
  if (loaded) return cached;
  loaded = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-speech-recognition') as { ExpoSpeechRecognitionModule?: unknown };
    const m = mod.ExpoSpeechRecognitionModule as Partial<SpeechModule> | undefined;
    if (
      m &&
      typeof m.start === 'function' &&
      typeof m.stop === 'function' &&
      typeof m.abort === 'function' &&
      typeof m.requestMicrophonePermissionsAsync === 'function' &&
      typeof m.supportsOnDeviceRecognition === 'function' &&
      typeof m.addListener === 'function'
    ) {
      cached = m as SpeechModule;
    }
  } catch {
    cached = null;
  }
  return cached;
}

/** Whether this binary carries the speech module at all. */
export function isDictationInstalled(): boolean {
  return load() !== null;
}

/** The device's locale, as a BCP-47 tag; en-US when it cannot be read. */
export function deviceLocale(): string {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    return typeof locale === 'string' && locale.length > 0 ? locale : 'en-US';
  } catch {
    return 'en-US';
  }
}

/**
 * The start options. Exported so the suite can pin the one that matters:
 * recognition on the device.
 */
export function dictationOptions(lang: string): Record<string, unknown> {
  return {
    lang,
    interimResults: true,
    requiresOnDeviceRecognition: true,
    addsPunctuation: true,
    // Stops on its own after a pause; the stop control ends it sooner.
    continuous: false,
  };
}

/**
 * Join what was already in the field with what was said. A space between
 * them unless the field is empty or already ends in whitespace.
 */
export function mergeDictation(base: string, transcript: string): string {
  const spoken = transcript.trim();
  if (spoken.length === 0) return base;
  if (base.length === 0 || /\s$/.test(base)) return `${base}${spoken}`;
  return `${base} ${spoken}`;
}

/** A recognizer error code, in a short line for under the field. */
export function dictationErrorLine(code: string): string | null {
  switch (code) {
    case 'aborted':
      return null;
    case 'no-speech':
    case 'speech-timeout':
      return 'Didn’t catch anything. Tap the mic and try again.';
    case 'not-allowed':
      return 'Microphone access is off for ARC. Turn it on in the Settings app.';
    case 'language-not-supported':
    case 'service-not-allowed':
      return 'This iPhone can’t recognise speech on the device for your language.';
    default:
      return 'Voice stopped. Tap the mic to try again.';
  }
}

/** A refusal before starting, in words. */
export function dictationRefusalLine(refusal: DictationRefusal): string {
  switch (refusal) {
    case 'unavailable':
      return 'Voice needs the next app build. It isn’t in this one yet.';
    case 'no-on-device':
      return 'This iPhone can’t recognise speech on the device for your language, and ARC won’t send audio off the phone.';
    case 'denied':
      return 'Microphone access is off for ARC. Turn it on in the Settings app.';
    case 'error':
      return 'Voice couldn’t start. Try again.';
  }
}

/**
 * Start listening. Resolves to a stop function once started, or the reason it
 * did not start. Never throws.
 */
export async function startDictation(
  handlers: DictationHandlers
): Promise<
  { ok: true; stop: () => void; cancel: () => void } | { ok: false; reason: DictationRefusal }
> {
  const speech = load();
  if (!speech) return { ok: false, reason: 'unavailable' };
  try {
    if (!speech.supportsOnDeviceRecognition()) return { ok: false, reason: 'no-on-device' };
    const permission = await speech.requestMicrophonePermissionsAsync();
    if (!permission?.granted) return { ok: false, reason: 'denied' };

    const subs: Subscription[] = [];
    const cleanup = () => {
      while (subs.length > 0) subs.pop()?.remove();
    };
    subs.push(
      speech.addListener('result', ((event: ResultEvent) => {
        const transcript = event.results?.[0]?.transcript ?? '';
        handlers.onText(transcript, event.isFinal === true);
      }) as (event: never) => void),
      speech.addListener('error', ((event: ErrorEvent) => {
        handlers.onError(event.error ?? 'unknown');
      }) as (event: never) => void),
      speech.addListener('end', (() => {
        cleanup();
        handlers.onEnd();
      }) as (event: never) => void)
    );
    speech.start(dictationOptions(deviceLocale()));
    return {
      ok: true,
      stop: () => {
        try {
          speech.stop();
        } catch {
          cleanup();
          handlers.onEnd();
        }
      },
      cancel: () => {
        try {
          speech.abort();
        } catch {
          // Nothing to stop.
        }
        cleanup();
      },
    };
  } catch {
    return { ok: false, reason: 'error' };
  }
}
