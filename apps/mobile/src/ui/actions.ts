/**
 * Field errors and the action hook (T-907 section 2, "ActionForm" and "fieldErrorsFrom").
 *
 * `fieldErrorsFrom` is web's pure mapper from the API's `field_issues` to per-field messages; it is
 * copied here because the app cannot import packages/ui, and a test pins it to web's results.
 * `useAction` is the typed stub of what T-904's app-client will provide: pending state and the same
 * result shape, so screens written now keep working when it lands.
 */
import { useCallback, useState } from 'react';
import { haptic } from './haptics';

export interface FieldIssue {
  readonly path: readonly string[];
  readonly message: string;
}

export interface FieldErrors {
  readonly fields: Record<string, string>;
  readonly other: readonly string[];
}

export function fieldErrorsFrom(
  issues: readonly FieldIssue[],
  knownFields: readonly string[],
): FieldErrors {
  const fields: Record<string, string> = {};
  const other: string[] = [];
  for (const issue of issues) {
    const head = issue.path[0];
    if (head !== undefined && knownFields.includes(head)) fields[head] ??= issue.message;
    else other.push(issue.message);
  }
  return { fields, other };
}

export interface ActionResult {
  readonly ok: boolean;
  /** Plain-language result. Never an exception message. */
  readonly message?: string;
  readonly fieldErrors?: Readonly<Record<string, string>>;
  readonly summary?: readonly string[];
}

export interface ActionState {
  readonly pending: boolean;
  readonly result: ActionResult | undefined;
  readonly run: () => Promise<ActionResult>;
}

/** Runs `call`, tracks the pending state, and gives the success haptic when it succeeds. */
export function useAction(call: () => Promise<ActionResult>): ActionState {
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ActionResult | undefined>(undefined);
  const run = useCallback(async () => {
    setPending(true);
    try {
      const out = await call();
      setResult(out);
      if (out.ok) void haptic('success');
      return out;
    } catch {
      const failed: ActionResult = {
        ok: false,
        message: 'Something went wrong. Nothing you entered was lost. Try again.',
      };
      setResult(failed);
      return failed;
    } finally {
      setPending(false);
    }
  }, [call]);
  return { pending, result, run };
}
