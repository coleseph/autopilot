import { GMAIL_CONSENT_DISCLOSURE, USER_DATA_POLICY_URL } from '@autopilot/contracts';
import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadInbox, type InboxData } from '../../../lib/inbox-api.js';
import {
  INBOX_FAILURE_TEXT,
  INBOX_NOTICES,
  MODE_LABEL,
  activitySentence,
  canConnect,
  canDisconnect,
  canUndo,
  isInboxNotice,
  statusText,
  type GmailModeValue,
} from '../../../lib/inbox-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import type { FailureReason } from '../../../lib/support-api.js';
import { connectAction, disconnectAction, modeAction, undoAction } from './actions.js';

export const metadata: Metadata = { title: 'Inbox' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) {
    const text = Object.hasOwn(INBOX_FAILURE_TEXT, error)
      ? INBOX_FAILURE_TEXT[error as FailureReason]
      : INBOX_FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  return isInboxNotice(notice) ? <p role="status">{INBOX_NOTICES[notice]}</p> : null;
}

/** The disclosure Google requires immediately before consent: what is read, what is done, who sees it. */
function Disclosure() {
  const d = GMAIL_CONSENT_DISCLOSURE;
  return (
    <section aria-labelledby="disclosure-heading">
      <h2 id="disclosure-heading">{d.title}</h2>
      <ul>
        {d.points.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <p>
        {d.limitedUse}{' '}
        <a href={USER_DATA_POLICY_URL} rel="noreferrer noopener">
          Google API Services User Data Policy
        </a>
      </p>
    </section>
  );
}

function Connect() {
  return (
    <Card>
      <Disclosure />
      <form action={connectAction}>
        <Button type="submit">Continue to Google</Button>
      </form>
    </Card>
  );
}

function Mode({ mode }: { mode: GmailModeValue | null }) {
  return (
    <section aria-labelledby="mode-heading">
      <h2 id="mode-heading">What Autopilot does with your mail</h2>
      <form action={modeAction}>
        <fieldset>
          <legend>Mode</legend>
          {(['dry_run', 'active'] as const).map((m) => (
            <label key={m}>
              <input type="radio" name="mode" value={m} defaultChecked={mode === m} />{' '}
              {MODE_LABEL[m]}
            </label>
          ))}
        </fieldset>
        <Button type="submit">Save mode</Button>
      </form>
    </section>
  );
}

function Activity({ data }: { data: InboxData }) {
  const now = new Date();
  return (
    <section aria-labelledby="activity-heading">
      <h2 id="activity-heading">Recent activity</h2>
      {data.activity.length === 0 ? (
        <EmptyState
          title="Nothing sorted yet"
          description="New job-search mail shows up here once it arrives."
        />
      ) : (
        <ul>
          {data.activity.map((a) => (
            <li key={a.id}>
              {activitySentence(a)}{' '}
              <time dateTime={a.createdAt}>{new Date(a.createdAt).toUTCString()}</time>
              {a.undoneAt === null ? null : <Badge tone="info">Undone</Badge>}
              {canUndo(a, now) ? (
                <form action={undoAction}>
                  <input type="hidden" name="eventId" value={a.id} />
                  <Button type="submit" variant="secondary">
                    Undo
                  </Button>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Connected({ data }: { data: InboxData }) {
  const s = data.status;
  return (
    <>
      <p>
        Gmail: <Badge tone="info">{statusText(s)}</Badge>
        {s.lastSyncAt === null ? '' : ` Last checked ${new Date(s.lastSyncAt).toUTCString()}.`}
      </p>
      {s.status === 'active' ? <Mode mode={s.mode} /> : null}
      {s.status === 'active' ? <Activity data={data} /> : null}
      {canDisconnect(s) ? (
        <section aria-labelledby="disconnect-heading">
          <h2 id="disconnect-heading">Disconnect Gmail</h2>
          <p>
            This revokes Autopilot&apos;s access and deletes the sorting history. Labels already in
            your mailbox stay.
          </p>
          <form action={disconnectAction}>
            <Button type="submit" variant="danger">
              Disconnect Gmail
            </Button>
          </form>
        </section>
      ) : null}
    </>
  );
}

export default async function InboxPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadInbox(await serverDeps());
  return (
    <>
      <h1>Inbox</h1>
      <p>Autopilot sorts your job-search email into labels, and you can undo anything it does.</p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {res.ok ? (
        <>
          <Connected data={res.value} />
          {canConnect(res.value.status) ? <Connect /> : null}
        </>
      ) : (
        <ErrorState
          title="Could not load your inbox settings"
          description={INBOX_FAILURE_TEXT[res.reason]}
        />
      )}
    </>
  );
}
