import { Button, Card } from '@autopilot/ui';
import type { ReactNode } from 'react';

interface Props {
  readonly title: string;
  readonly intro: string;
  /** Hidden `action` value the "send me a code" form posts back, naming the step-up action to resume. */
  readonly action: string;
  readonly challenge: string | undefined;
  readonly requestCode: (form: FormData) => Promise<void>;
  /** The action that ran first and was asked for a step-up; submitting it again with the code resumes it. */
  readonly resume: (form: FormData) => Promise<void>;
  readonly confirmLabel: string;
  readonly danger?: boolean;
  /** Extra fields of the resumed action (a hidden id, or a typed confirmation), inside the code form. */
  readonly children?: ReactNode;
  /** Hidden fields the "send me a code" form carries back to its action, when the action needs more than the name. */
  readonly requestFields?: ReactNode;
}

/**
 * The "confirm it is you" prompt (T-723 AC 2). Shown when the API answered `step_up_required`: one
 * button sends a code, then the code box resubmits the original action with the challenge and code.
 * It decides nothing; the API does.
 */
export function StepUpPrompt(p: Props) {
  return (
    <Card>
      <h2>{p.title}</h2>
      <p>{p.intro}</p>
      {p.challenge === undefined ? (
        <form action={p.requestCode}>
          <input type="hidden" name="action" value={p.action} />
          {p.requestFields}
          <Button type="submit">Send me a code</Button>
        </form>
      ) : (
        <form action={p.resume}>
          <input type="hidden" name="challenge" value={p.challenge} />
          {p.children}
          <label>
            Code from your authenticator app{' '}
            <input
              name="code"
              inputMode="numeric"
              pattern="\d{6}"
              maxLength={6}
              autoComplete="one-time-code"
              required
            />
          </label>
          <Button type="submit" {...(p.danger === true ? { variant: 'danger' as const } : {})}>
            {p.confirmLabel}
          </Button>
        </form>
      )}
    </Card>
  );
}
