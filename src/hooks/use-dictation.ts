import { useCallback, useEffect, useRef, useState } from 'react';

import {
  dictationErrorLine,
  dictationRefusalLine,
  mergeDictation,
  startDictation,
} from '@/lib/voice/dictation';

export type Dictation = {
  listening: boolean;
  /** One line under the field: why voice did not start or stopped, else null. */
  note: string | null;
  /** Tap the mic: start listening, or stop when already listening. */
  toggle: () => void;
  /** Stop listening (keeps what was heard). */
  stop: () => void;
};

/**
 * Dictation into a text field the caller owns (round 4, C7): the Coach
 * composer and the Log box. What he says is appended to what was already in
 * the field when he tapped the mic, live as he speaks, and the text is his to
 * edit and send. Nothing is sent by speaking. The seam is
 * src/lib/voice/dictation.ts, which refuses anything but on-device recognition.
 */
export function useDictation(text: string, setText: (next: string) => void): Dictation {
  const [listening, setListening] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const session = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const starting = useRef(false);
  // The field's text when he tapped, so each partial result replaces the last
  // one rather than piling up.
  const baseRef = useRef('');
  const textRef = useRef(text);
  useEffect(() => {
    textRef.current = text;
  }, [text]);

  useEffect(
    () => () => {
      session.current?.cancel();
      session.current = null;
    },
    []
  );

  const stop = useCallback(() => {
    session.current?.stop();
  }, []);

  const toggle = useCallback(() => {
    if (session.current) {
      session.current.stop();
      return;
    }
    if (starting.current) return;
    starting.current = true;
    setNote(null);
    baseRef.current = textRef.current;
    void startDictation({
      onText: (transcript) => setText(mergeDictation(baseRef.current, transcript)),
      onEnd: () => {
        session.current = null;
        setListening(false);
      },
      onError: (code) => setNote(dictationErrorLine(code)),
    }).then((result) => {
      starting.current = false;
      if (result.ok) {
        session.current = { stop: result.stop, cancel: result.cancel };
        setListening(true);
      } else {
        setNote(dictationRefusalLine(result.reason));
      }
    });
  }, [setText]);

  return { listening, note, toggle, stop };
}
