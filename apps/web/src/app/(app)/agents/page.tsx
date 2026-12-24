import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { HandoffForm } from '../../../components/handoff-form.js';
import { StepUpPrompt } from '../../../components/step-up-prompt.js';
import { loadAgentActions, type AgentActionView } from '../../../lib/agents-api.js';
import {
  AGENTS_FAILURE_TEXT,
  AGENTS_NOTICES,
  AGENT_LABEL,
  DENIAL_TEXT,
  STATUS_TEXT,
  asStepUp,
  groupActions,
  isAgentDenial,
  isAgentsNotice,
} from '../../../lib/agents-view.js';
import { TurnOnAi } from '../../../components/turn-on-ai.js';
import { getSession } from '../../../lib/session.js';
import { serverDeps } from '../../../lib/server-api.js';
import type { FailureReason } from '../../../lib/support-api.js';
import {
  approveDraftAction,
  executeDraftAction,
  rejectDraftAction,
  requestCodeAction,
} from './actions.js';

export const metadata: Metadata = { title: 'Agents' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;
const when = (iso: string) => new Date(iso).toUTCString();
const UUID = /^[0-9a-f-]{36}$/i;

function Banner({ q }: { q: Record<string, string | string[] | undefined> }) {
  const denied = one(q.denied);
  if (denied !== undefined && isAgentDenial(denied)) {
    return <p role="alert">{DENIAL_TEXT[denied]}</p>;
  }
  const error = one(q.error);
  if (error !== undefined) {
    const text = Object.hasOwn(AGENTS_FAILURE_TEXT, error)
      ? AGENTS_FAILURE_TEXT[error as FailureReason]
      : AGENTS_FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  const notice = one(q.notice);
  return isAgentsNotice(notice) ? <p role="status">{AGENTS_NOTICES[notice]}</p> : null;
}

function Draft({ a }: { a: AgentActionView }) {
  return (
    <Card>
      <h3>
        {AGENT_LABEL[a.agentType]}
        {a.recipientName === null ? '' : ` to ${a.recipientName}`}
      </h3>
      <p>
        <Badge tone="info">{STATUS_TEXT[a.status]}</Badge>{' '}
        {a.recipientEmailMasked === null ? null : <span>{a.recipientEmailMasked}</span>}
      </p>
      {a.subject === null ? null : (
        <p>
          <strong>Subject:</strong> {a.subject}
        </p>
      )}
      {a.body === null
        ? null
        : a.body.split('\n').map((line, n) => (
            // A draft's lines never reorder, so the position is a stable key.
            <p key={n}>{line}</p>
          ))}
      <p>
        Written <time dateTime={a.createdAt}>{when(a.createdAt)}</time>
        {a.expiresAt !== null && a.status === 'pending_approval'
          ? `. Expires ${when(a.expiresAt)}`
          : ''}
      </p>
    </Card>
  );
}

function Pending({ a }: { a: AgentActionView }) {
  return (
    <li>
      <Draft a={a} />
      <form action={approveDraftAction}>
        <input type="hidden" name="actionId" value={a.id} />
        <Button type="submit">Approve this draft</Button>
      </form>
      <form action={rejectDraftAction}>
        <input type="hidden" name="actionId" value={a.id} />
        <Button type="submit" variant="secondary">
          Reject
        </Button>
      </form>
    </li>
  );
}

export default async function AgentsPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadAgentActions(await serverDeps());
  const aiAllowed = (await getSession())?.aiAllowed === true;
  const draft = one(q.draft);
  const stepUp = asStepUp(one(q.stepup)) !== undefined && draft !== undefined && UUID.test(draft);
  const groups = res.ok ? groupActions(res.value, new Date()) : null;
  return (
    <>
      <h1>Agents</h1>
      <p>
        Agents only draft. Nothing is sent, and nothing is handed over, until you approve it here.{' '}
        <Link href="/contacts">Manage your contacts</Link>
      </p>
      {aiAllowed ? null : (
        <TurnOnAi what="Agents cannot write new drafts while AI is off. Drafts that already exist can still be approved." />
      )}
      <Banner q={q} />
      {stepUp ? (
        <StepUpPrompt
          title="Confirm it is you"
          intro="Approving a draft needs a recent check that it is you."
          action={`approve:${draft}`}
          challenge={one(q.challenge)}
          requestCode={requestCodeAction}
          resume={approveDraftAction}
          confirmLabel="Confirm and approve"
        >
          <input type="hidden" name="actionId" value={draft} />
        </StepUpPrompt>
      ) : null}
      {groups === null || !res.ok ? (
        <ErrorState
          title="Could not load your drafts"
          description={AGENTS_FAILURE_TEXT[res.ok ? 'unavailable' : res.reason]}
        />
      ) : (
        <>
          <section aria-labelledby="pending-heading">
            <h2 id="pending-heading">Waiting for you</h2>
            {groups.pending.length === 0 ? (
              <EmptyState
                title="No drafts waiting"
                description="When an agent writes something for you, it shows up here to approve or reject."
              />
            ) : (
              <ul>
                {groups.pending.map((a) => (
                  <Pending key={a.id} a={a} />
                ))}
              </ul>
            )}
          </section>
          {groups.approved.length === 0 ? null : (
            <section aria-labelledby="approved-heading">
              <h2 id="approved-heading">Approved, ready to hand over</h2>
              <ul>
                {groups.approved.map((a) => (
                  <li key={a.id}>
                    <Draft a={a} />
                    <HandoffForm actionId={a.id} execute={executeDraftAction} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section aria-labelledby="history-heading">
            <h2 id="history-heading">History</h2>
            {groups.history.length === 0 ? (
              <p>Nothing decided yet.</p>
            ) : (
              <ul>
                {groups.history.map((a) => (
                  <li key={a.id}>
                    <Draft a={a} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}
