import { Badge, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PipelineUnavailableError, getPipelineSource } from '../../../../pipeline/source.js';
import { LANE_LABEL, STATE_LABEL, clampScore } from '../../../../pipeline/view.js';

export const metadata: Metadata = { title: 'Application' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTOR = { you: 'You', system: 'Autopilot', agent: 'Agent (draft only)' } as const;

interface Props {
  readonly params: Promise<{ applicationId: string }>;
}

export default async function ApplicationPage({ params }: Props) {
  const { applicationId } = await params;
  if (!UUID.test(applicationId)) notFound();
  try {
    const app = await getPipelineSource().get(applicationId);
    if (app === null) notFound();
    return (
      <>
        <p>
          <Link href="/applications">All applications</Link>
        </p>
        <h1>
          {app.title}, {app.company}
        </h1>
        <p>
          <Badge tone={app.state === 'needs_you' ? 'attention' : 'neutral'}>
            {STATE_LABEL[app.state]}
          </Badge>{' '}
          Profile {app.profile}. Lane {app.lane === null ? 'not set' : LANE_LABEL[app.lane]}.
        </p>
        <section aria-labelledby="strength">
          <h2 id="strength">Strength</h2>
          {app.strength === null ? (
            <p>Not scored yet.</p>
          ) : (
            <>
              <p>Overall {clampScore(app.strength)} of 100.</p>
              <ul>
                {app.strengthParts.map((p) => (
                  <li key={p.label}>
                    {p.label}: {clampScore(p.score)} of 100
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
        <section aria-labelledby="timeline">
          <h2 id="timeline">Timeline</h2>
          <ol>
            {app.timeline.map((t) => (
              <li key={t.at + t.label}>
                <time dateTime={t.at}>{t.at.slice(0, 10)}</time> {t.label} ({ACTOR[t.actor]})
              </li>
            ))}
          </ol>
        </section>
        <section aria-labelledby="emails">
          <h2 id="emails">Linked emails</h2>
          {app.emails.length === 0 ? (
            <p>No emails are linked to this application.</p>
          ) : (
            <ul>
              {app.emails.map((e) => (
                <li key={e.id}>
                  {e.kindLabel}, received{' '}
                  <time dateTime={e.receivedAt}>{e.receivedAt.slice(0, 10)}</time>
                </li>
              ))}
            </ul>
          )}
        </section>
        {app.state === 'manual_prep' ? (
          <p>
            <Link href={`/applications/${app.id}/copy`}>Open the copy sheet</Link>
          </p>
        ) : null}
        {app.state === 'awaiting_review' || app.state === 'needs_you' ? (
          <p>
            <Link href={`/review/${app.id}`}>Open the review screen</Link>
          </p>
        ) : null}
      </>
    );
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
    return (
      <>
        <h1>Application</h1>
        <ErrorState
          title="This application is not available yet"
          description="This screen is not connected to your applications yet. Nothing was changed."
        />
      </>
    );
  }
}
