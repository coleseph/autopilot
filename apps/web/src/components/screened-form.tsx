'use client';

import { Button } from '@autopilot/ui';
import { useRef, useState, useTransition, type ReactNode } from 'react';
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
  readonly action: (form: FormData) => Promise<NoteFormState | undefined>;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<NoteFormState>(NOTE_IDLE);
  const [pending, start] = useTransition();

  const run = (yes: boolean): void => {
    const form = ref.current;
    if (form === null) return;
    const data = new FormData(form);
    if (yes) data.set('aboutWork', '1');
    start(async () => {
      const next = await action(data);
      if (next === undefined) return;
      setState(next);
      for (const [name, value] of Object.entries(next.values)) {
        const el = form.elements.namedItem(name);
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.value = value;
      }
    });
  };

  return (
    <form
      ref={ref}
      noValidate
      aria-busy={pending}
      onSubmit={(e) => {
        e.preventDefault();
        setState(NOTE_IDLE);
        run(false);
      }}
    >
      {children}
      <div aria-live="polite">
        {state.error === null ? null : <p role="alert">{state.error}</p>}
        {state.askAboutWork ? (
          <p>
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                run(true);
              }}
            >
              Yes, it is about my work
            </Button>{' '}
            If not, change the words and press the button again.
          </p>
        ) : null}
      </div>
    </form>
  );
}
