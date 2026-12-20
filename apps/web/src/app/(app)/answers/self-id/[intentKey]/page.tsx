import { Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadSelfId, revealSelfId } from '../../../../../lib/answers-api.js';
import { chosenLabels, failureText } from '../../../../../lib/answers-view.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { requestRevealCodeAction, verifyRevealCodeAction } from '../../actions.js';

export const metadata: Metadata = { title: 'Your saved choice', robots: { index: false } };
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

interface Props {
  readonly params: Promise<{ intentKey: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

/**
 * Shows one saved self-ID choice as its option labels. The API only answers after a fresh
 * step-up; without one this page asks for it. The choice is rendered into this response only: it
 * is never in the URL (only the question key is) and never written to client storage.
 */
export default async function RevealSelfIdPage({ params, searchParams }: Props) {
  const { intentKey } = await params;
  if (!/^[a-z0-9_]{1,80}$/.test(intentKey)) notFound();
  const q = await searchParams;
  const deps = await serverDeps();
  const status = await loadSelfId(deps);
  if (!status.ok) {
    return (
      <ErrorState title="Could not load this question" description={failureText(status.reason)} />
    );
  }
  const question = status.value.questions.find((x) => x.intentKey === intentKey);
  if (question === undefined) notFound();
  const revealed = question.answered ? await revealSelfId(deps, intentKey) : null;
  const back = <Link href="/answers/self-id">Back to Self-ID</Link>;

  if (revealed === null) {
    return (
      <>
        <h1>{question.label}</h1>
        <p>You have not answered this question yet.</p>
        <p>{back}</p>
      </>
    );
  }
  if (revealed.ok) {
    const labels = chosenLabels(question, revealed.value);
    return (
      <>
        <h1>{question.label}</h1>
        <Card>
          <p>Your saved choice:</p>
          {labels.length === 0 ? (
            <p>
              The options for this question changed. Choose your answer again on the Self-ID page.
            </p>
          ) : (
            <ul>
              {labels.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
        </Card>
        <p>{back}</p>
      </>
    );
  }
  if (revealed.reason !== 'step_up_required' && revealed.reason !== 'enroll_factor') {
    return (
      <>
        <h1>{question.label}</h1>
        <ErrorState title="Could not show your choice" description={failureText(revealed.reason)} />
        <p>{back}</p>
      </>
    );
  }
  const challenge = one(q.challenge);
  const error = one(q.error);
  return (
    <>
      <h1>{question.label}</h1>
      {error === undefined ? null : <p role="alert">{failureText(error)}</p>}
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
            <Button type="submit">Show my choice</Button>
          </form>
        )}
      </Card>
      <p>{back}</p>
    </>
  );
}
