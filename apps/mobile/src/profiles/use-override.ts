import { useState } from 'react';
import {
  NOTICE_TEXT,
  deleteOverride,
  failureText,
  fieldErrors,
  putOverride,
} from '@autopilot/app-client/profiles';
import { useWrite } from '../data';
import { overrideInput } from './override-input';

/** Save and Clear for one question (T-921 D9). Each is one single-flight write; the API's field message is kept. */
export function useOverride(
  profileId: string,
  key: string,
  text: string,
  onText: (v: string) => void,
  reload: () => void,
) {
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const save = useWrite(async (call, value: string) => {
    const out = await putOverride(call, profileId, key, value);
    // The API's field message rides on the failed outcome; keep it for the field.
    setError(out.ok ? undefined : fieldErrors(out.issues).value);
    return out;
  });
  const clear = useWrite((call) => deleteOverride(call, profileId, key));
  const busy = save.state.status === 'pending' || clear.state.status === 'pending';

  const onSave = async (): Promise<void> => {
    const built = overrideInput(text);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setError(undefined);
    const out = await save.run(built.value);
    if (out === undefined) return;
    setNotice(out.ok ? (NOTICE_TEXT.answer_saved ?? null) : failureText(out.reason));
    if (out.ok) {
      onText('');
      reload();
    }
  };
  const onClear = async (): Promise<void> => {
    const out = await clear.run(undefined);
    if (out === undefined) return;
    setNotice(out.ok ? (NOTICE_TEXT.answer_cleared ?? null) : failureText(out.reason));
    if (out.ok) reload();
  };
  return { error, notice, save, clear, busy, onSave, onClear };
}
