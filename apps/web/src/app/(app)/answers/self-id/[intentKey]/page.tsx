import { Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RevealField } from '../../../../../components/copy-value.js';
import { loadSelfId } from '../../../../../lib/answers-api.js';
import {
  OPTIONS_CHANGED,
  OPTIONS_CHANGED_TEXT,
  SELF_ID_HIDDEN_NOTE,
  failureText,
} from '../../../../../lib/answers-view.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import {
  requestRevealCodeAction,
  revealSelfIdAction,
  verifyRevealCodeAction,
} from '../../actions.js';

export const metadata: Metadata = { title: 'Your saved choice', robots: { index: false } };
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

interface Props {
  readonly params: Promise<{ intentKey: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function StepUpCard({
  intentKey,
  challenge,
}: {
  intentKey: string;
  challenge: string | undefined;
}) {
  return (
    <Card>
      <p>Showing a saved answer needs a recent check that it is you.</p>
      {challenge === undefined ? (
        <form action={requestRevealCodeAction}>
          <input type="hidden" name="intentKey" value={intentKey} />
          <Button type="submit">Check it is me</Button>
        </form>
      ) : (
        <form action={verifyRevealCodeAction}>
          <input type="hidden" name="intentKey" value={intentKey} />
          <input type="hidden" name="challenge" value={challenge} />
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
          <Button type="submit">Confirm code</Button>
        </form>
      )}
    </Card>
  );
}

/**
 * One saved self-ID choice. This page never reads the choice: it renders the question and a
 * "Show" button, and the choice is read by a server action on that tap only (a POST), as option
 * labels. So it is never in this document, the URL (only the question key is) or client storage,
 * a reload or prefetch spends nothing from the shared reveal budget, and each audited read is a
 * deliberate tap. When the API wants a fresh step-up the button sends the person to `?stepup=1`,
 * which shows the code box; after the check they tap "Show" again.
 */
export default async function RevealSelfIdPage({ params, searchParams }: Props) {
  const { intentKey } = await params;
  if (!/^[a-z0-9_]{1,80}$/.test(intentKey)) notFound();
  const q = await searchParams;
  const status = await loadSelfId(await serverDeps());
  if (!status.ok) {
    return (
      <ErrorState title="Could not load this question" description={failureText(status.reason)} />
    );
  }
  const question = status.value.questions.find((x) => x.intentKey === intentKey);
  if (question === undefined) notFound();
  const back = (
    <p>
      <Link className="ap-link-target" href="/answers/self-id">
        Back to Self-ID
      </Link>
    </p>
  );
  if (!question.answered) {
    return (
      <>
        <h1>{question.label}</h1>
        <p>You have not answered this question yet.</p>
        {back}
      </>
    );
  }
  const challenge = one(q.challenge);
  const error = one(q.error);
  const stepUp = challenge !== undefined || one(q.stepup) === '1' || error !== undefined;
  return (
    <>
      <h1>{question.label}</h1>
      {error === undefined ? null : <p role="alert">{failureText(error)}</p>}
      {stepUp ? (
        <StepUpCard intentKey={intentKey} challenge={challenge} />
      ) : (
        <Card>
          <p>{SELF_ID_HIDDEN_NOTE}</p>
          <RevealField
            label="my choice"
            reveal={revealSelfIdAction.bind(null, intentKey)}
            stepUpHref={`/answers/self-id/${intentKey}?stepup=1`}
            messages={{ [OPTIONS_CHANGED]: OPTIONS_CHANGED_TEXT }}
          />
        </Card>
      )}
      {back}
    </>
  );
}
