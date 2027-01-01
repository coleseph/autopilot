'use client';

import { Button } from '@autopilot/ui';
import { useActionState } from 'react';

export type ShownCode =
  | { readonly kind: 'idle' }
  | { readonly kind: 'code'; readonly code: string }
  | { readonly kind: 'none' };

interface Props {
  readonly execute: (prev: ShownCode) => Promise<ShownCode>;
}

/**
 * "Show the code": Gmail's confirmation code, once (T-1017, ADR-0043). The code stays in this page's
 * memory only. The person types it into Gmail themselves; nothing of ours ever does.
 */
export function ShowCodeForm({ execute }: Props) {
  const [state, formAction, pending] = useActionState(execute, { kind: 'idle' });
  return (
    <form action={formAction}>
      {state.kind === 'code' ? (
        <p aria-live="polite">
          Your code is <strong>{state.code}</strong>. It is shown once: copy it into Gmail now.
        </p>
      ) : (
        <Button type="submit" disabled={pending}>
          Show the code
        </Button>
      )}
      {state.kind === 'none' ? (
        <p role="alert">
          There is no code to show. It has not come yet, it was shown already, or the set-up ended.
        </p>
      ) : null}
    </form>
  );
}
