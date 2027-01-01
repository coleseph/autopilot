'use client';

import { Button } from '@autopilot/ui';
import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import { NOTE_IDLE, type NoteFormState } from '../lib/experience-notes-view.js';

/**
 * A by-hand form with the screen on its text (T-741 D11). The server action either redirects (it
 * saved, or failed in the usual way) or answers with the screen's state: one fixed question, with
 * a "Yes" that sends the same fields again with `aboutWork`, or the same fields without the part
 * that cannot be saved. The words are put back into the fields in the page's memory only. The form
 * is not reset, so an edit is never lost, and no sentence says what was cut.
 */
export function ScreenedForm({
  action,
  children,
}: {
  readonly action: (prev: NoteFormState, form: FormData) => Promise<NoteFormState>;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  // A real form action: React renders it as a POST that works before hydration and without
  // JavaScript, so the person's words never go into an address (D3). "Yes" is a second submit
  // button carrying `aboutWork`, so no handler is needed.
  const [state, formAction, pending] = useActionState(action, NOTE_IDLE);

  // React resets an uncontrolled form after its action; put the words back in the page's memory.
  useEffect(() => {
    const form = ref.current;
    if (form === null || Object.keys(state.values).length === 0) return;
    for (const el of Array.from(form.elements)) {
      if (
        !(
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
        ) ||
        el.name === ''
      )
        continue;
      if (el instanceof HTMLInputElement && el.type === 'checkbox')
        el.checked = el.name in state.values;
      else if (el instanceof HTMLInputElement && el.type === 'hidden') continue;
      else if (el.name in state.values) el.value = state.values[el.name] ?? '';
    }
  }, [state]);

  return (
    <form ref={ref} action={formAction} aria-busy={pending} noValidate>
      {children}
      <div aria-live="polite">
        {state.error === null ? null : <p role="alert">{state.error}</p>}
        {state.askAboutWork ? (
          <p>
            <Button type="submit" name="aboutWork" value="1" disabled={pending}>
              Yes, it is about my work
            </Button>{' '}
            If not, change the words and press the button again.
          </p>
        ) : null}
      </div>
    </form>
  );
}
