import type { OnboardingView } from '@autopilot/contracts';
import { ActionForm, Badge, Button, Card, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { ConsentNotice } from '../../../components/consent-notice.js';
import { KeepLine } from '../../../components/keep-line.js';
import { SendApprovalPanel } from '../../../components/send-approval-panel.js';
import { ConsentChoice, Disclosure } from '../../../components/ai-consent.js';
import { loadAiConsent } from '../../../lib/ai-consent-api.js';
import { loadOnboarding } from '../../../lib/onboarding-api.js';
import { loadProfiles } from '../../../lib/profiles-api.js';
import { loadSendApproval } from '../../../lib/send-approval-api.js';
import { SEND_FAILURE_TEXT, sendNotice } from '../../../lib/send-approval-view.js';
import {
  FAILURE_TEXT,
  STATUS_LABEL,
  STEP_COPY,
  progressText,
} from '../../../lib/onboarding-view.js';
import { reviewFirstAction } from '../settings/sending/actions.js';
import { recordStepAction } from './actions.js';
import { FirstJobs, StartCard } from './start-card.js';
import { FactReviewCard, PaceCard, ResumeCard } from './evidence-cards.js';

const TICKED_TEXT =
  'This step is ticked by itself once it is done. Come back here when you are ready.';
import {
  START_CARD_STEPS,
  progressLine,
  showFirstJobs,
  startProgress,
} from '../../../lib/onboarding-start.js';
import { START_STEPS, stepSpec } from '@autopilot/core';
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

/** The consent step: the disclosure and two equal choices. Either one finishes the step (D5). */
async function ConsentStep() {
  const res = await loadAiConsent(await serverDeps());
  if (!res.ok) return <p role="alert">{FAILURE_TEXT[res.reason]}</p>;
  return (
    <>
      <p>{STEP_COPY.ai_consent.what}</p>
      <Disclosure view={res.value} />
      <ConsentChoice view={res.value} returnTo="/onboarding" />
    </>
  );
}

/**
 * The sending step (T-955 D14): "Send for me, within my limits" opens the scope form and, after a
 * step-up, grants; "Show me each one first" is simply no approval. Two equal choices, neither chosen.
 */
async function SendingStep({ q }: { q: Record<string, string | string[] | undefined> }) {
  const deps = await serverDeps();
  const [view, profiles] = await Promise.all([loadSendApproval(deps), loadProfiles(deps, false)]);
  if (!view.ok) return <p role="alert">{SEND_FAILURE_TEXT[view.reason]}</p>;
  if (!profiles.ok) return <p role="alert">{SEND_FAILURE_TEXT[profiles.reason]}</p>;
  const carrying = q.stepup === 'grant';
  return (
    <>
      <p>{STEP_COPY.send_approval.what}</p>
      <SendApprovalPanel view={view.value} profiles={profiles.value} q={q} back="/onboarding" />
      {carrying ? null : (
        <form action={reviewFirstAction}>
          <Button type="submit" variant="secondary">
            Show me each one first
          </Button>
        </form>
      )}
    </>
  );
}

const onStartCard = (id: Step['id']) => (START_CARD_STEPS as readonly string[]).includes(id);

function StepCard({
  s,
  q,
  view,
}: {
  s: Step;
  q: Record<string, string | string[] | undefined>;
  view: OnboardingView;
}) {
  const copy = STEP_COPY[s.id];
  const current = s.status === 'current';
  return (
    <li aria-current={current ? 'step' : undefined}>
      <Card>
        <h2>
          {s.label} <Badge>{STATUS_LABEL[s.status]}</Badge>
        </h2>
        {current ? <p>{stepSpec(s.id).why}</p> : null}
        {current && onStartCard(s.id) ? (
          <StartCard
            q={q}
            titlesOpen={view.steps.find((x) => x.id === 'titles')?.status !== 'done'}
            placeOpen={view.steps.find((x) => x.id === 'targets')?.status !== 'done'}
          />
        ) : current && s.id === 'resume' ? (
          <ResumeCard q={q} />
        ) : current && s.id === 'fact_review' ? (
          <FactReviewCard q={q} />
        ) : current && s.id === 'ai_consent' ? (
          <ConsentStep />
        ) : current && s.id === 'send_approval' ? (
          <SendingStep q={q} />
        ) : current && s.id === 'autonomy' ? (
          <PaceCard />
        ) : current ? (
          <>
            <p>{copy.what}</p>
            <p>
              <a href={copy.href}>{copy.linkLabel}</a>
            </p>
            {copy.also === undefined ? null : (
              <p>
                <a href={copy.also.href}>{copy.also.linkLabel}</a>
              </p>
            )}
            {/* No step is finished on the person's word (T-853 AC 2): the server ticks it once the
                work is really done, and only a step that may be left can be skipped here. */}
            <p>{TICKED_TEXT}</p>
            {s.skippable ? (
              <Outcome step={s} outcome="skipped" label="Skip for now" secondary />
            ) : null}
            {s.skippable && copy.skipNote !== undefined ? <p>{copy.skipNote}</p> : null}
          </>
        ) : null}
      </Card>
      {current && showFirstJobs(view) ? <FirstJobs view={view} /> : null}
    </li>
  );
}

/** "Step 2 of 6, about 4 minutes left" while the start lasts; the count of steps after it (D5). */
function Progress({ view }: { view: OnboardingView }) {
  const start = startProgress(view);
  const inStart = view.currentStep !== null && START_STEPS.includes(view.currentStep);
  if (inStart) return <p role="status">{progressLine(start)}.</p>;
  return (
    <>
      <p role="status">{progressText(view)}.</p>
      {start.done && !view.complete ? (
        <p>
          You are set up, and your <a href="/jobs">jobs</a> are ready. The questions below are asked
          when they are needed, and you can answer them now.
        </p>
      ) : null}
    </>
  );
}

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function OnboardingPage({ searchParams }: Props) {
  const q = await searchParams;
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
      <ConsentNotice code={q.consent} />
      <KeepLine searchParams={searchParams} />
      {sendNotice(q.sending) === undefined ? null : <p role="status">{sendNotice(q.sending)}</p>}
      {typeof q.error === 'string' && Object.hasOwn(SEND_FAILURE_TEXT, q.error) ? (
        <p role="alert">{SEND_FAILURE_TEXT[q.error as keyof typeof SEND_FAILURE_TEXT]}</p>
      ) : null}
      {q.start === 'saved' ? <p role="status">Saved. Here are jobs that fit you.</p> : null}
      <Progress view={res.value} />
      <ol aria-label="Steps">
        {res.value.steps.map((s) => (
          <StepCard key={s.id} s={s} q={q} view={res.value} />
        ))}
      </ol>
    </>
  );
}
