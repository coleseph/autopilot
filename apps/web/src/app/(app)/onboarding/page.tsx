import { Badge, Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { loadOnboarding } from '../../../lib/onboarding-api.js';
import {
  FAILURE_TEXT,
  STATUS_LABEL,
  STEP_COPY,
  progressText,
} from '../../../lib/onboarding-view.js';
import { recordStepAction } from './actions.js';

export const metadata: Metadata = { title: 'Get started' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

export default async function OnboardingPage({ searchParams }: Props) {
  const q = await searchParams;
  const jar = await cookies();
  const res = await loadOnboarding({
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  });
  const error = one(q.error);
  return (
    <>
      <h1>Get started</h1>
      {error === undefined ? null : (
        <p role="alert">
          {Object.hasOwn(FAILURE_TEXT, error)
            ? FAILURE_TEXT[error as keyof typeof FAILURE_TEXT]
            : FAILURE_TEXT.unavailable}
        </p>
      )}
      {!res.ok ? (
        <ErrorState title="Could not load your progress" description={FAILURE_TEXT[res.reason]} />
      ) : (
        <>
          <p>
            Your progress is saved after every step, so you can leave and come back to the same
            place. {progressText(res.value)}.
          </p>
          <ol aria-label="Steps">
            {res.value.steps.map((s) => {
              const copy = STEP_COPY[s.id];
              const current = s.status === 'current';
              return (
                <li key={s.id} aria-current={current ? 'step' : undefined}>
                  <Card>
                    <h2>
                      {s.label} <Badge>{STATUS_LABEL[s.status]}</Badge>
                    </h2>
                    {current ? (
                      <>
                        <p>{copy.what}</p>
                        <p>
                          <a href={copy.href}>{copy.linkLabel}</a>
                        </p>
                        <form action={recordStepAction}>
                          <input type="hidden" name="step" value={s.id} />
                          <Button type="submit" name="outcome" value="done">
                            I have finished this step
                          </Button>
                          {s.skippable ? (
                            <Button
                              type="submit"
                              name="outcome"
                              value="skipped"
                              variant="secondary"
                            >
                              Skip for now
                            </Button>
                          ) : null}
                        </form>
                        {s.skippable && copy.skipNote !== undefined ? <p>{copy.skipNote}</p> : null}
                      </>
                    ) : null}
                  </Card>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </>
  );
}
