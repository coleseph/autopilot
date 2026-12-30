import { useCallback, useState } from 'react';
import { failureText, fieldErrors } from '@autopilot/app-client/profiles';
import type { Call, FormOutcome } from '@autopilot/app-client';
import { useWrite } from '../data';

type Values = Readonly<Record<string, string>>;
type Built<I> =
  | { readonly ok: true; readonly input: I }
  | { readonly ok: false; readonly errors: Readonly<Record<string, string>> };

const same = (a: Values, b: Values): boolean => Object.keys(a).every((k) => a[k] === b[k]);

/**
 * The one form engine (T-921 D4, D6). Field values are strings; `build` turns them into the request
 * (refusing what it cannot send, beside the field); `save` is one `useWrite`, so it is single-flight
 * and never retried. The API's field messages are kept per field. `dirty` is false while saving and
 * after a save, which is what the discard guard needs. Nothing here is logged or stored.
 */
export function useProfileForm<F extends Values, I, R>(
  initial: F,
  build: (form: F) => Built<I>,
  save: (call: Call, input: I) => Promise<FormOutcome<R>>,
  after: () => void,
) {
  const [values, setValues] = useState<F>(initial);
  const [baseline, setBaseline] = useState<F>(initial);
  const [local, setLocal] = useState<Values>({});
  const [remote, setRemote] = useState<Values>({});
  const [notice, setNotice] = useState<string | null>(null);
  const write = useWrite<I, R>(async (call, input) => {
    const out = await save(call, input);
    // The API's field messages ride on the failed outcome; keep them for the form's fields.
    setRemote(out.ok ? {} : fieldErrors(out.issues));
    return out;
  });
  const saving = write.state.status === 'pending';

  const set = useCallback((key: keyof F & string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setNotice(null);
  }, []);

  const submit = useCallback(async (): Promise<void> => {
    const built = build(values);
    setLocal(built.ok ? {} : built.errors);
    if (!built.ok) return;
    const out = await write.run(built.input);
    if (out === undefined) return;
    setNotice(out.ok ? 'Saved.' : failureText(out.reason));
    if (out.ok) {
      setBaseline(values);
      after();
    }
  }, [build, values, write, after]);

  return {
    values,
    set,
    errors: { ...remote, ...local },
    dirty: !saving && !same(values, baseline),
    saving,
    submit,
    notice,
    state: write.state,
  };
}
