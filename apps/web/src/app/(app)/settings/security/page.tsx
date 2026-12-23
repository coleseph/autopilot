import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadSecurity, type SecurityPageData } from '../../../../lib/security-api.js';
import {
  SECURITY_FAILURE_TEXT,
  SECURITY_NOTICES,
  asStepUpAction,
  hasOtherSessions,
  isSecurityNotice,
  methodLabel,
  orderDevices,
  orderSessions,
} from '../../../../lib/security-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import type { FailureReason } from '../../../../lib/support-api.js';
import {
  requestCodeAction,
  revokeDeviceAction,
  revokeOthersAction,
  revokeSessionAction,
} from './actions.js';

export const metadata: Metadata = { title: 'Security' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;
const when = (iso: string) => new Date(iso).toUTCString();

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) {
    const text = Object.hasOwn(SECURITY_FAILURE_TEXT, error)
      ? SECURITY_FAILURE_TEXT[error as FailureReason]
      : SECURITY_FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  return isSecurityNotice(notice) ? <p role="status">{SECURITY_NOTICES[notice]}</p> : null;
}

/** The "it is you" prompt: shown when the API asked for a step-up, and resumes the same action. */
function StepUpPrompt({ challenge }: { challenge: string | undefined }) {
  return (
    <Card>
      <h2>Confirm it is you</h2>
      <p>Signing out your other sessions needs a recent check that it is you.</p>
      {challenge === undefined ? (
        <form action={requestCodeAction}>
          <input type="hidden" name="action" value="revoke_others" />
          <Button type="submit">Send me a code</Button>
        </form>
      ) : (
        <form action={revokeOthersAction}>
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
          <Button type="submit" variant="danger">
            Confirm and sign out other sessions
          </Button>
        </form>
      )}
    </Card>
  );
}

function Sessions({ data }: { data: SecurityPageData }) {
  const sessions = orderSessions(data.sessions);
  return (
    <section aria-labelledby="sessions-heading">
      <h2 id="sessions-heading">Where you are signed in</h2>
      {sessions.length === 0 ? (
        <EmptyState title="No sessions" description="Nothing is signed in right now." />
      ) : (
        <ul>
          {sessions.map((s) => (
            <li key={s.id}>
              <Card>
                <strong>{s.device}</strong>{' '}
                {s.current ? <Badge tone="info">This session</Badge> : null}
                <p>
                  {methodLabel(s.authMethod)} · network {s.ipPrefix} · started{' '}
                  <time dateTime={s.createdAt}>{when(s.createdAt)}</time> · last active{' '}
                  <time dateTime={s.lastActiveAt}>{when(s.lastActiveAt)}</time>
                </p>
                {s.current ? null : (
                  <form action={revokeSessionAction}>
                    <input type="hidden" name="sessionId" value={s.id} />
                    <Button type="submit" variant="secondary">
                      Sign out this session
                    </Button>
                  </form>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
      {hasOtherSessions(sessions) ? (
        <form action={revokeOthersAction}>
          <Button type="submit" variant="danger">
            Sign out all other sessions
          </Button>
        </form>
      ) : null}
    </section>
  );
}

function Devices({ data }: { data: SecurityPageData }) {
  const devices = orderDevices(data.devices);
  return (
    <section aria-labelledby="devices-heading">
      <h2 id="devices-heading">Paired browser extensions</h2>
      {devices.length === 0 ? (
        <EmptyState
          title="No paired devices"
          description="A browser extension you pair with your account shows up here."
        />
      ) : (
        <ul>
          {devices.map((d) => (
            <li key={d.pairingId}>
              <Card>
                <strong>{d.deviceLabel}</strong>
                <p>
                  Paired <time dateTime={d.pairedAt}>{when(d.pairedAt)}</time> · last used{' '}
                  <time dateTime={d.lastRefreshAt}>{when(d.lastRefreshAt)}</time>
                </p>
                <form action={revokeDeviceAction}>
                  <input type="hidden" name="pairingId" value={d.pairingId} />
                  <Button type="submit" variant="danger">
                    Remove this device
                  </Button>
                </form>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Confirmation({ data }: { data: SecurityPageData }) {
  return (
    <section aria-labelledby="stepup-heading">
      <h2 id="stepup-heading">Confirming it is you</h2>
      <p>
        {data.stepUpFresh
          ? 'You confirmed it is you a moment ago, so sensitive changes go through without another check.'
          : 'Sensitive changes, such as signing out other sessions or allowing support access, ask for a code from your authenticator app first.'}
      </p>
    </section>
  );
}

export default async function SecurityPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadSecurity(await serverDeps());
  return (
    <>
      <h1>Security</h1>
      <p>See where your account is signed in and remove anything you do not recognise.</p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {asStepUpAction(one(q.stepup)) === 'revoke_others' ? (
        <StepUpPrompt challenge={one(q.challenge)} />
      ) : null}
      {res.ok ? (
        <>
          <Sessions data={res.value} />
          <Devices data={res.value} />
          <Confirmation data={res.value} />
        </>
      ) : (
        <ErrorState
          title="Could not load your security settings"
          description={SECURITY_FAILURE_TEXT[res.reason]}
        />
      )}
    </>
  );
}
