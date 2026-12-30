import { useState } from 'react';
import {
  ADD_NOTICE,
  addContact,
  failureText,
  markContactSuppressed,
} from '@autopilot/app-client/contacts';
import { useWrite } from '../data';
import { ConfirmDialog } from '../ui';
import type { NewContact } from './contact-form';

const MARK_CONFIRM = {
  title: 'Mark as do not contact?',
  message:
    'Nobody will be able to contact this address through Autopilot. This cannot be undone here.',
  confirmLabel: 'Mark do not contact',
  destructive: true,
} as const;

/** The two contact writes (T-930 D9): add, and mark do-not-contact after one confirmation. */
export function useContactActions(reload: () => void) {
  const [notice, setNotice] = useState<string | null>(null);
  const add = useWrite((call, input: NewContact) => addContact(call, input));
  const mark = useWrite((call, id: string) => markContactSuppressed(call, id));
  const busy = add.state.status === 'pending' || mark.state.status === 'pending';
  const onAdd = async (input: NewContact): Promise<boolean> => {
    const out = await add.run(input);
    if (out === undefined) return false;
    setNotice(out.ok ? (ADD_NOTICE[out.value] ?? null) : failureText(out.reason));
    reload();
    return out.ok && out.value === 'added';
  };
  const onSuppress = (id: string): void => {
    void ConfirmDialog(MARK_CONFIRM).then((yes) => {
      if (!yes) return;
      void mark.run(id).then((out) => {
        if (out === undefined) return;
        setNotice(out.ok ? (ADD_NOTICE.marked ?? null) : failureText(out.reason));
        reload();
      });
    });
  };
  return { notice, add, mark, busy, onAdd, onSuppress };
}
