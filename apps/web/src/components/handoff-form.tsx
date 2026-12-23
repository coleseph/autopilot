'use client';

import { Button } from '@autopilot/ui';
import { useActionState } from 'react';
import type { HandoffState } from '../lib/agents-view.js';

interface Props {
  readonly actionId: string;
  readonly execute: (prev: HandoffState, form: FormData) => Promise<HandoffState>;
}

const IDLE: HandoffState = { kind: 'idle' };

/**
 * "Get my message" for an approved draft. Shows the hand-off in place: a `mailto:` link that opens
 * the visitor's own mail app, or text to copy. Nothing is sent from here.
 */
export function HandoffForm({ actionId, execute }: Props) {
  const [state, formAction, pending] = useActionState(execute, IDLE);
  return (
    <form action={formAction}>
      <input type="hidden" name="actionId" value={actionId} />
      <Button type="submit" disabled={pending}>
        Get my message
      </Button>
      <div aria-live="polite">
        {state.kind === 'error' ? <p role="alert">{state.message}</p> : null}
        {state.kind === 'mailto' ? (
          <p>
            <a href={state.url}>Open in my email app</a>
          </p>
        ) : null}
        {state.kind === 'copy' ? (
          <label>
            Copy this text
            <textarea readOnly rows={8} value={state.text} />
          </label>
        ) : null}
      </div>
    </form>
  );
}
