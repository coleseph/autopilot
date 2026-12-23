'use client';

/**
 * A form around a server action (T-719 section 7.9): React 19 `useActionState`, a pending submit
 * button, an inline status, field errors delivered to named `Field`s, an error summary that takes
 * focus on failure, and a toast with the result. No navigation, so scroll position is kept. It
 * replaces the redirect plus query-string banner pattern.
 */
import { useActionState, type ReactNode } from 'react';
import { Button } from './components.js';
import { ErrorSummary, FormErrorsContext } from './field.js';
import { InlineStatus } from './controls.js';
import { useToast } from './toast.js';

export interface ActionResult {
  readonly ok: boolean;
  /** Plain-language result, shown inline and as a toast. Never an exception message. */
  readonly message?: string;
  /** Error text per field name (see `fieldErrorsFrom`). */
  readonly fieldErrors?: Readonly<Record<string, string>>;
  /** Problems that belong to no field. */
  readonly summary?: readonly string[];
}

export function ActionForm({
  action,
  submitLabel,
  initial = { ok: true },
  className,
  variant = 'primary',
  pendingText = 'Saving…',
  disabled = false,
  children,
  successNote,
}: {
  readonly action: (previous: ActionResult, formData: FormData) => Promise<ActionResult>;
  readonly submitLabel: string;
  readonly initial?: ActionResult;
  readonly className?: string;
  /** `secondary` for a quiet action beside a primary one (a skip next to an add), `danger` for ending or removing. */
  readonly variant?: 'primary' | 'secondary' | 'danger';
  readonly pendingText?: string;
  /** Keeps the submit button off, for an action the user cannot take yet. */
  readonly disabled?: boolean;
  readonly children: ReactNode;
  /** Shown under the button after a successful result, for copy that varies by screen width. */
  readonly successNote?: ReactNode;
}) {
  const toast = useToast();
  // The toast is raised when the result arrives, not from an effect after the render: a result
  // that removes this form (a resolved item leaves its list) would unmount it before the effect ran.
  const [state, formAction, pending] = useActionState(
    async (previous: ActionResult, formData: FormData): Promise<ActionResult> => {
      const result = await action(previous, formData);
      if (result.message) toast({ tone: result.ok ? 'success' : 'danger', title: result.message });
      return result;
    },
    initial,
  );
  const fieldErrors = state.fieldErrors ?? {};
  const problems = [
    ...Object.entries(fieldErrors).map(([name, message]) => ({ name, message })),
    ...(state.summary ?? []).map((message) => ({ message })),
  ];
  return (
    <form action={formAction} className={className} noValidate>
      {!state.ok ? <ErrorSummary errors={problems} focusKey={state} /> : null}
      <FormErrorsContext value={fieldErrors}>{children}</FormErrorsContext>
      <div className="ap-form-actions">
        <Button type="submit" variant={variant} pending={pending} disabled={disabled}>
          {submitLabel}
        </Button>
        <InlineStatus tone={state.ok ? 'success' : 'danger'}>
          {pending ? pendingText : (state.message ?? '')}
        </InlineStatus>
      </div>
      {successNote !== undefined && state.ok && state.message !== undefined && !pending ? (
        <div className="ap-form-note">{successNote}</div>
      ) : null}
    </form>
  );
}
