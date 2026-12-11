import { Alert } from 'react-native';

import { getDb } from '@/lib/db/client';
import { todayISODate } from '@/lib/db/date';
import { chooseRotationSession, type RotationToday } from '@/lib/db/repositories/rotations';
import { sessionChoices } from '@/lib/home/rotation-view';
import { syncReminderNotifications } from '@/lib/notifications/reminders';

const REFUSED: Record<string, string> = {
  'not-today': 'This rotation is not on today any more.',
  settled: 'Today’s session is already marked. Put it back first to change it.',
  owner: 'Already chosen.',
  session: 'That session is no longer in the rotation.',
};

/**
 * His tap on a rotation (round 4, P2): every session in order, then a rest
 * day. His choice changes today only, never the protocol, and a later Coach
 * pass does not overrule it. The native action list, because the choices are
 * a short list of names and nothing else.
 */
export function openSessionChooser(rotation: RotationToday, onDone: () => void): void {
  const choices = sessionChoices(rotation);
  Alert.alert('Today’s session', rotation.title, [
    ...choices.map((choice) => ({
      text: choice.current ? `${choice.label} · today` : choice.label,
      onPress: () => {
        const db = getDb();
        const result = chooseRotationSession(
          db,
          todayISODate(),
          rotation.protocolId,
          rotation.itemId,
          choice.session,
          'owner'
        );
        if (!result.ok) Alert.alert('Not changed', REFUSED[result.reason] ?? '');
        void syncReminderNotifications(db);
        onDone();
      },
    })),
    { text: 'Cancel', style: 'cancel' as const },
  ]);
}
