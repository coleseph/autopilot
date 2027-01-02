import { Badge, Button, Card, ErrorState, PageHeader, Section, Stack } from '@autopilot/ui';
import Link from 'next/link';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { SelfSentSection } from './self-sent-section.js';
import { PipelineUnavailableError, getPipelineSource } from '../../../../pipeline/source.js';
import {
  ACTOR_LABEL,
  LANE_LABEL,
  OWN_SEND_LABEL,
  REPLIES_TO_INBOX_NOTE,
  STATE_LABEL,
  clampScore,
  isApplicationId,
  nextStepOf,
  ownSendLead,
  ownSendOffered,
  stateTone,
} from '../../../../pipeline/view.js';
import { ReceiptSection } from './receipt.js';

export const metadata: Metadata = { title: 'Application' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly params: Promise<{ applicationId: string }>;
}

export default async function ApplicationPage({ params }: Props) {
  const { applicationId } = await params;
  if (!isApplicationId(applicationId)) notFound();
  try {
    const app = await getPipelineSource().get(applicationId);
    if (app === null) notFound();
    const receipt = app.hasReceipt ? await getPipelineSource().receipt(app.id) : null;
    // CO-16 and the state rule live in app-client, so the phone offers the same next step.
    const next = nextStepOf(app);
    return (
      <>
        <PageHeader
          title={`${app.title}, ${app.company}`}
          description={`Profile ${app.profile}. Lane ${app.lane === null ? 'not set' : LANE_LABEL[app.lane]}.`}
          back={{ href: '/applications', label: 'All applications' }}
          actions={
            next === null ? undefined : (
              <Button asChild>
                <Link
                  href={
                    next.kind === 'review' ? `/review/${app.id}` : `/applications/${app.id}/copy`
                  }
                >
                  {next.label}
                </Link>
              </Button>
            )
          }
        />
        <Stack gap="4">
          {app.postingUnderReview ? (
            <Card>
              <p role="status">
                <Badge tone="attention">Under review</Badge> This posting is being checked and
                cannot be filled or approved right now. Nothing was sent to the employer. You can
                skip or withdraw this application.
              </p>
            </Card>
          ) : null}
          <p>
            <Badge tone={stateTone(app.state)}>{STATE_LABEL[app.state]}</Badge>
          </p>
          <SelfSentSection app={app} />
          {ownSendOffered(app) ? (
            <Card>
              <p>{ownSendLead(app)}</p>
              <p>
                <Link href={`/applications/${app.id}/copy`}>{OWN_SEND_LABEL}</Link>
              </p>
            </Card>
          ) : null}
          {app.hasReceipt ? <ReceiptSection app={app} receipt={receipt} /> : null}
          <Section id="strength" title="Strength">
            {app.strength === null ? (
              <p>Not scored yet.</p>
            ) : (
              <Card>
                <p>Overall {clampScore(app.strength)} of 100.</p>
                <ul>
                  {app.strengthParts.map((p) => (
                    <li key={p.label}>
                      {p.label}: {clampScore(p.score)} of 100
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </Section>
          <Section id="timeline" title="Timeline">
            <ol>
              {app.timeline.map((t) => (
                <li key={t.at + t.label}>
                  <time dateTime={t.at}>{t.at.slice(0, 10)}</time> {t.label} ({ACTOR_LABEL[t.actor]}
                  )
                </li>
              ))}
            </ol>
          </Section>
          <Section id="emails" title="Linked emails">
            {app.repliesToInbox ? <p>{REPLIES_TO_INBOX_NOTE}</p> : null}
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
          </Section>
        </Stack>
      </>
    );
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
    return (
      <>
        <PageHeader
          title="Application"
          back={{ href: '/applications', label: 'All applications' }}
        />
        <ErrorState
          title="This application is not available yet"
          description="This screen is not connected to your applications yet. Nothing was changed."
        />
      </>
    );
  }
}
