import { Badge, Button, Card, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { StepUpPrompt } from '../../../../components/step-up-prompt.js';
import { loadBilling } from '../../../../lib/billing-api.js';
import {
  BILLING_FAILURE_TEXT,
  PLAN_LABEL,
  asBillingStepUp,
  limitRows,
  needsAttention,
  periodSentence,
  statusLabel,
} from '../../../../lib/billing-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import type { BillingView } from '../../../../lib/billing-api.js';
import type { FailureReason } from '../../../../lib/support-api.js';
import { checkoutAction, portalAction, requestCodeAction } from './actions.js';

export const metadata: Metadata = { title: 'Billing' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Plan({ view }: { view: BillingView }) {
  const sentence = periodSentence(view);
  return (
    <Card>
      <h2>Your plan</h2>
      <p>
        <strong>{PLAN_LABEL[view.plan]}</strong>
        {view.subscription === null ? null : (
          <>
            {' '}
            <Badge tone={needsAttention(view.subscription.status) ? 'attention' : 'info'}>
              {statusLabel(view.subscription.status)}
            </Badge>
          </>
        )}
      </p>
      {sentence === null ? null : <p>{sentence}</p>}
      {view.subscription !== null && needsAttention(view.subscription.status) ? (
        <p role="alert">
          Your last payment did not go through. Open the billing portal to update your card.
        </p>
      ) : null}
      {view.plan === 'free' ? (
        <form action={checkoutAction}>
          <Button type="submit">Upgrade to Pro</Button>
        </form>
      ) : null}
      {view.subscription === null ? null : (
        <form action={portalAction}>
          <Button type="submit" variant="secondary">
            Manage payment and plan
          </Button>
        </form>
      )}
    </Card>
  );
}

function Limits({ view }: { view: BillingView }) {
  return (
    <section aria-labelledby="limits-heading">
      <h2 id="limits-heading">What your plan includes</h2>
      <dl>
        {limitRows(view).map((r) => (
          <div key={r.label}>
            <dt>{r.label}</dt>
            <dd>{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export default async function BillingPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadBilling(await serverDeps());
  const error = one(q.error);
  const errorText =
    error === undefined
      ? null
      : Object.hasOwn(BILLING_FAILURE_TEXT, error)
        ? BILLING_FAILURE_TEXT[error as FailureReason]
        : BILLING_FAILURE_TEXT.unavailable;
  return (
    <>
      <h1>Billing</h1>
      <p>Your plan, what it includes, and where to change your payment details.</p>
      {errorText === null ? null : <p role="alert">{errorText}</p>}
      {asBillingStepUp(one(q.stepup)) === 'portal' ? (
        <StepUpPrompt
          title="Confirm it is you"
          intro="Changing payment details needs a recent check that it is you."
          action="portal"
          challenge={one(q.challenge)}
          requestCode={requestCodeAction}
          resume={portalAction}
          confirmLabel="Confirm and open the billing portal"
        />
      ) : null}
      {res.ok ? (
        <>
          <Plan view={res.value} />
          <Limits view={res.value} />
        </>
      ) : (
        <ErrorState title="Could not load billing" description={BILLING_FAILURE_TEXT[res.reason]} />
      )}
    </>
  );
}
