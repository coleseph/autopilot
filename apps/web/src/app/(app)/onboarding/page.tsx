import type { OnboardingView } from '@autopilot/contracts';
import { ActionForm, Badge, Card, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadOnboarding } from '../../../lib/onboarding-api.js';
import {
  FAILURE_TEXT,
  STATUS_LABEL,
  STEP_COPY,
  progressText,
} from '../../../lib/onboarding-view.js';
import { recordStepAction } from './actions.js';
import { serverDeps } from '../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Get started' };
export const dynamic = 'force-dynamic';

type Step = OnboardingView['steps'][number];

function Outcome({
  step,
  outcome,
  label,
  secondary,
}: {
  step: Step;
  outcome: 'done' | 'skipped';
  label: string;
  secondary?: boolean;
}) {
  return (
    <ActionForm
      action={recordStepAction}
      submitLabel={label}
      variant={secondary === true ? 'secondary' : 'primary'}
      pendingText="Saving…"
    >
      <input type="hidden" name="step" value={step.id} />
      <input type="hidden" name="outcome" value={outcome} />
    </ActionForm>
  );
}

function StepCard({ s }: { s: Step }) {
  const copy = STEP_COPY[s.id];
  const current = s.status === 'current';
  return (
    <li aria-current={current ? 'step' : undefined}>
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
            <Outcome step={s} outcome="done" label="I have finished this step" />
            {s.skippable ? (
              <Outcome step={s} outcome="skipped" label="Skip for now" secondary />
            ) : null}
            {s.skippable && copy.skipNote !== undefined ? <p>{copy.skipNote}</p> : null}
          </>
        ) : null}
      </Card>
    </li>
  );
}

export default async function OnboardingPage() {
  const res = await loadOnboarding(await serverDeps());
  if (!res.ok) {
    return (
      <>
        <PageHeader title="Get started" />
        <ErrorState title="Could not load your progress" description={FAILURE_TEXT[res.reason]} />
      </>
    );
  }
  return (
    <>
      <PageHeader
        title="Get started"
        description="Your progress is saved after every step, so you can leave and come back to the same place."
      />
      {/* The step that was just recorded stops being current and its form goes away, so the
          result is announced here, where the page re-renders in place. */}
      <p role="status">{progressText(res.value)}.</p>
      <ol aria-label="Steps">
        {res.value.steps.map((s) => (
          <StepCard key={s.id} s={s} />
        ))}
      </ol>
    </>
  );
}
