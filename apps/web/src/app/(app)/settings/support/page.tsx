import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import {
  loadSupportPage,
  type FailureReason,
  type SupportPageData,
} from '../../../../lib/support-api.js';
import {
  DURATION_OPTIONS,
  FAILURE_TEXT,
  SCOPE_OPTIONS,
  describeActivity,
  grantStatus,
  scopeLabels,
} from '../../../../lib/support-view.js';
import { createGrantAction, requestCodeAction, revokeGrantAction } from './actions.js';

export const metadata: Metadata = { title: 'Support access' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;
const when = (iso: string) => new Date(iso).toUTCString();

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) {
    const text = Object.hasOwn(FAILURE_TEXT, error)
      ? FAILURE_TEXT[error as FailureReason]
      : FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  if (notice === 'created')
    return <p role="status">Support access is on. You can end it at any time.</p>;
  if (notice === 'revoked') return <p role="status">Support access has ended.</p>;
  return null;
}

function NewGrantForm({ challenge }: { challenge: string | undefined }) {
  return (
    <Card>
      <h2>Allow support to look</h2>
      <p>
        Nobody at support can see your data unless you allow it here. Each choice lasts for the time
        you pick, shows up in the history below, and can be ended at any time. Support never sees
        your answers, resume text, email text or any sensitive field.
      </p>
      <form action={createGrantAction}>
        <fieldset>
          <legend>What support may see</legend>
          {SCOPE_OPTIONS.map((s) => (
            <div key={s.value}>
              <label>
                <input type="checkbox" name="scopes" value={s.value} /> <strong>{s.label}</strong>
              </label>
              <p>
                Sees: {s.sees} Never: {s.never}
              </p>
            </div>
          ))}
        </fieldset>
        <label>
          For how long{' '}
          <select name="duration" defaultValue="24h">
            {DURATION_OPTIONS.map((d) => (
              <option key={d.value} value={d.value}>
                {d.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Ticket number (optional){' '}
          <input name="ticketRef" maxLength={64} pattern="[A-Za-z0-9\-]{1,64}" autoComplete="off" />
        </label>
        {challenge === undefined ? null : (
          <>
            <input type="hidden" name="challenge" value={challenge} />
            <label>
              Code from your authenticator app{' '}
              <input
                name="code"
                inputMode="numeric"
                pattern="\d{6}"
                maxLength={6}
                autoComplete="one-time-code"
              />
            </label>
          </>
        )}
        <Button type="submit">Allow access</Button>
      </form>
      {challenge === undefined ? (
        <form action={requestCodeAction}>
          <p>Allowing access needs a recent check that it is you.</p>
          <Button type="submit" variant="secondary">
            Check it is me
          </Button>
        </form>
      ) : null}
    </Card>
  );
}

function Grants({ data, now }: { data: SupportPageData; now: Date }) {
  const active = data.grants.filter((g) => grantStatus(g, now) === 'active');
  return (
    <section aria-labelledby="active-heading">
      <h2 id="active-heading">Access you have allowed</h2>
      {active.length === 0 ? (
        <EmptyState
          title="Support has no access"
          description="Nothing is shared with support right now."
        />
      ) : (
        <ul>
          {active.map((g) => (
            <li key={g.id}>
              <Card>
                <Badge tone="attention">Active</Badge> {scopeLabels(g.scopes)}
                <p>
                  Until {when(g.expiresAt)}
                  {g.ticketRef === null ? '' : ` · ticket ${g.ticketRef}`}
                </p>
                <form action={revokeGrantAction}>
                  <input type="hidden" name="grantId" value={g.id} />
                  <Button type="submit" variant="danger">
                    End access now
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

function History({ data }: { data: SupportPageData }) {
  return (
    <section aria-labelledby="history-heading">
      <h2 id="history-heading">History</h2>
      {data.activity.length === 0 ? (
        <p>Nothing yet. Every time support looks at your data, it is listed here.</p>
      ) : (
        <ol>
          {data.activity.map((a) => (
            <li key={a.id}>
              {describeActivity(a)} · <time dateTime={a.at}>{when(a.at)}</time>
            </li>
          ))}
        </ol>
      )}
      {data.hasMore ? <p>Older entries are not shown here.</p> : null}
    </section>
  );
}

export default async function SupportAccessPage({ searchParams }: Props) {
  const q = await searchParams;
  const jar = await cookies();
  const res = await loadSupportPage({
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  });
  return (
    <>
      <h1>Support access</h1>
      <p>
        You decide whether support can look at your account, and you can see every time they do.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {res.ok ? (
        <>
          <Grants data={res.value} now={new Date()} />
          <NewGrantForm challenge={one(q.challenge)} />
          <History data={res.value} />
        </>
      ) : (
        <ErrorState title="Could not load support access" description={FAILURE_TEXT[res.reason]} />
      )}
    </>
  );
}
