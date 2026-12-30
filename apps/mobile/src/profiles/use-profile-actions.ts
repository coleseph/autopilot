import { useCallback, useRef, useState } from 'react';
import {
  NOTICE_TEXT,
  createProfile,
  failureText,
  fieldErrors,
  runProfileAction,
  type NewProfile,
} from '@autopilot/app-client/profiles';
import { useWrite } from '../data';
import { ConfirmDialog } from '../ui';
import type { RowAction } from './profile-card';

const NOTICE_FOR: Readonly<Record<RowAction, string>> = {
  duplicate: 'duplicated',
  make_default: 'made_default',
  archive: 'archived',
};

const ARCHIVE_CONFIRM = {
  title: 'Archive this profile?',
  message: 'Its applications stay where they are.',
  confirmLabel: 'Archive',
  destructive: true,
} as const;

/** Create and the three row actions (T-921 D3). The list reloads after every answer. */
export function useProfileActions(reload: () => void) {
  const [notice, setNotice] = useState<string | null>(null);
  // One confirm dialog at a time: a second tap while one is open is ignored.
  const asking = useRef(false);
  const [serverErrors, setServerErrors] = useState<Readonly<Record<string, string>>>({});
  const create = useWrite(async (call, input: NewProfile) => {
    const out = await createProfile(call, input);
    // The API's field messages ride on the failed outcome; keep them for the form's fields.
    setServerErrors(out.ok ? {} : fieldErrors(out.issues));
    return out;
  });
  const row = useWrite((call, args: { action: RowAction; id: string }) =>
    runProfileAction(call, args.action, args.id),
  );
  const busy = create.state.status === 'pending' || row.state.status === 'pending';

  const onCreate = useCallback(
    async (input: NewProfile): Promise<boolean> => {
      const out = await create.run(input);
      if (out === undefined) return false;
      if (out.ok) setNotice(NOTICE_TEXT.created ?? null);
      else setNotice(failureText(out.reason));
      reload();
      return out.ok;
    },
    [create, reload],
  );

  const onAction = useCallback(
    (action: RowAction, id: string): void => {
      const go = async (): Promise<void> => {
        if (action === 'archive') {
          if (asking.current) return;
          asking.current = true;
          const confirmed = await ConfirmDialog(ARCHIVE_CONFIRM).finally(() => {
            asking.current = false;
          });
          if (!confirmed) return;
        }
        const out = await row.run({ action, id });
        if (out === undefined) return;
        setNotice(out.ok ? (NOTICE_TEXT[NOTICE_FOR[action]] ?? null) : failureText(out.reason));
        reload();
      };
      void go();
    },
    [row, reload],
  );

  return { notice, serverErrors, create, row, busy, onCreate, onAction };
}
