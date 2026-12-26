import { ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { SendApprovalPanel } from '../../../../components/send-approval-panel.js';
import { loadProfiles } from '../../../../lib/profiles-api.js';
import { loadSendApproval } from '../../../../lib/send-approval-api.js';
import { SEND_FAILURE_TEXT, sendNotice } from '../../../../lib/send-approval-view.js';
import { serverDeps } from '../../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Sending' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function SendingPage({ searchParams }: Props) {
  const q = await searchParams;
  const deps = await serverDeps();
  const [view, profiles] = await Promise.all([loadSendApproval(deps), loadProfiles(deps, false)]);
  const error = typeof q.error === 'string' && Object.hasOwn(SEND_FAILURE_TEXT, q.error);
  const notice = sendNotice(q.sending);
  return (
    <>
      <PageHeader
        title="Sending"
        description="Whether we send applications for you, within limits you set, or show you each one first."
      />
      {notice === undefined ? null : <p role="status">{notice}</p>}
      {error ? (
        <p role="alert">{SEND_FAILURE_TEXT[q.error as keyof typeof SEND_FAILURE_TEXT]}</p>
      ) : null}
      {view.ok && profiles.ok ? (
        <SendApprovalPanel
          view={view.value}
          profiles={profiles.value}
          q={q}
          back="/settings/sending"
        />
      ) : (
        <ErrorState
          title="Could not load your sending choice"
          description={
            SEND_FAILURE_TEXT[
              view.ok ? (profiles.ok ? 'unavailable' : profiles.reason) : view.reason
            ]
          }
        />
      )}
    </>
  );
}
