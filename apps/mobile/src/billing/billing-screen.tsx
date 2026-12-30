/**
 * Settings > Billing on the phone (T-933). Plan, limits and the subscription always show. Upgrade and
 * Manage payment show only while `linkDecision` allows them: a US storefront from the store and the
 * platform's switch not on. Otherwise the screen says nothing about where to buy (docs/design/T-933.md
 * sections 1 to 3). The payment pages open only in the system browser, and only when the URL is a
 * Stripe one.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  BILLING_FAILURE_TEXT,
  LINK_OUT_FAILED,
  LINK_OUT_SHEET,
  PLAN_LABEL,
  isStripeUrl,
  limitRows,
  linkDecision,
  loadBilling,
  needsAttention,
  openAppPortal,
  periodSentence,
  startAppCheckout,
  statusLabel,
  type BillingView,
  type Storefront,
} from '@autopilot/app-client/billing';
import type { Call, Outcome } from '@autopilot/app-client';
import { AppState } from 'react-native';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { useStepUp } from '../session/step-up/prompt';
import { BILLING_COPY } from '../settings/copy';
import { WriteNotice } from '../settings/write-notice';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  LoadingState,
  Page,
  PageHeader,
  Section,
  Sheet,
  Text,
} from '../ui';
import { useReturnPoll } from './return-poll';
import {
  STORE_TIMEOUT_MS,
  useStoreLinks,
  withTimeout,
  type LaunchResult,
  type StoreLinks,
} from './store-links';

/** The store's answer, read when the screen opens and again each time the app returns to the front. */
export function useStorefront(links: StoreLinks): {
  storefront: Storefront;
  /** Asks the store again right now (before a link-out) and shows what it says. */
  reread: () => Promise<Storefront>;
} {
  const [storefront, setStorefront] = useState<Storefront>('unknown');
  const reread = useCallback(async () => {
    const now = await withTimeout(links.storefront(), STORE_TIMEOUT_MS, 'unknown');
    setStorefront(now);
    return now;
  }, [links]);
  useEffect(() => {
    void reread();
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') void reread();
    });
    return () => {
      sub.remove();
    };
  }, [reread]);
  return { storefront, reread };
}

function PlanCard({
  view,
  upgrade,
  manage,
}: {
  view: BillingView;
  upgrade: (() => void) | null;
  manage: (() => void) | null;
}) {
  const sentence = periodSentence(view);
  const sub = view.subscription;
  return (
    <Card>
      <Text variant="lg" bold>
        {PLAN_LABEL[view.plan]}
      </Text>
      {sub === null ? null : (
        <Badge tone={needsAttention(sub.status) ? 'warning' : 'neutral'}>
          {statusLabel(sub.status)}
        </Badge>
      )}
      {sentence === null ? null : <Text>{sentence}</Text>}
      {sub !== null && needsAttention(sub.status) && manage !== null ? (
        <Text accessibilityRole="alert">{BILLING_COPY.paymentFailed}</Text>
      ) : null}
      {upgrade === null ? null : <Button onPress={upgrade}>{BILLING_COPY.upgradeLabel}</Button>}
      {manage === null ? null : (
        <Button variant="secondary" onPress={manage}>
          {BILLING_COPY.manageLabel}
        </Button>
      )}
    </Card>
  );
}

function Limits({ view }: { view: BillingView }) {
  return (
    <Section title="What your plan includes">
      {limitRows(view).map((r) => (
        <Text key={r.label}>
          {r.label}: {r.value}
        </Text>
      ))}
    </Section>
  );
}

type Action = { kind: 'checkout' } | { kind: 'portal' };

function LinkOutSheet({ onContinue, onCancel }: { onContinue: () => void; onCancel: () => void }) {
  return (
    <Sheet
      visible
      title={LINK_OUT_SHEET.title}
      closeLabel={LINK_OUT_SHEET.cancelLabel}
      onClose={onCancel}
    >
      <Text>{LINK_OUT_SHEET.body}</Text>
      <Button onPress={onContinue}>{LINK_OUT_SHEET.continueLabel}</Button>
    </Sheet>
  );
}

/** Upgrade and Manage payment: the store is asked again, the URL is checked, and only then it opens. */
function useLinkOut(
  links: StoreLinks,
  poll: { linkedOut: () => void },
  reread: () => Promise<Storefront>,
) {
  const stepUp = useStepUp();
  const [launch, setLaunch] = useState<LaunchResult | null>(null);
  const send = async (call: Call, action: Action): Promise<Outcome<string>> => {
    if (action.kind === 'portal') return openAppPortal(call, links.platform);
    if (links.platform === 'ios') return startAppCheckout(call, { client: 'ios' });
    // A fresh token for every link-out; none means Play would not report it, so no link.
    const playToken = await links.androidLinkToken();
    if (playToken === null) return { ok: false, reason: 'unavailable' };
    return startAppCheckout(call, { client: 'android', playToken });
  };
  const write = useWrite<Action, string>(async (call, action, ctx) => {
    // Manage payment changes payment details, so it asks for a step-up first.
    const out =
      action.kind === 'portal'
        ? await stepUp.perform(
            {
              label: BILLING_COPY.manageLabel,
              run: (grant) => send(grant === undefined ? call : ctx.callWith(grant), action),
            },
            'billing',
          )
        : await send(call, action);
    if (!out.ok) return out;
    if (!isStripeUrl(out.value)) return { ok: false, reason: 'unavailable' };
    const result = await links.open(out.value);
    setLaunch(result);
    if (result === 'opened') poll.linkedOut();
    return out;
  });
  const go = (action: Action) => {
    setLaunch(null);
    void (async () => {
      // The store is asked again just before the link-out (section 2). A changed answer wins and the
      // links simply go away: there is nothing to say about where to buy.
      if ((await reread()) !== 'US') return;
      await write.run(action);
    })();
  };
  return { write, launch, go };
}

export function BillingScreen() {
  const links = useStoreLinks();
  const query = useQuery<BillingView>(keyOf('billing.get'), loadBilling);
  const { storefront, reread } = useStorefront(links);
  const [sheet, setSheet] = useState(false);
  const s = query.state;
  const view = s.status === 'ready' ? s.data : undefined;
  const poll = useReturnPoll(view?.plan, query.refresh);
  const { write, launch, go } = useLinkOut(links, poll, reread);
  const decision = linkDecision({
    storefront,
    linksOff: view === undefined || !view.purchaseLinks[links.platform],
    platform: links.platform,
  });
  const upgrade =
    decision.allowed && view?.plan === 'free'
      ? () => {
          setSheet(true);
        }
      : null;
  const manage =
    decision.allowed && view?.subscription != null
      ? () => {
          go({ kind: 'portal' });
        }
      : null;
  return (
    <Page>
      <PageHeader title={BILLING_COPY.title} description={BILLING_COPY.intro} />
      <WriteNotice state={write.state} text={BILLING_FAILURE_TEXT} />
      {launch === 'failed' ? <Text accessibilityRole="alert">{LINK_OUT_FAILED}</Text> : null}
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title="Could not load billing"
          description={BILLING_FAILURE_TEXT[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {view === undefined ? null : (
        <>
          <PlanCard view={view} upgrade={upgrade} manage={manage} />
          <Limits view={view} />
        </>
      )}
      {sheet && decision.allowed ? (
        <LinkOutSheet
          onContinue={() => {
            setSheet(false);
            go({ kind: 'checkout' });
          }}
          onCancel={() => {
            setSheet(false);
          }}
        />
      ) : null}
    </Page>
  );
}
