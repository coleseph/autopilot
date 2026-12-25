import { Badge, Button, Card, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { ConsentNotice } from '../../../../components/consent-notice.js';
import { ConsentChoice, Disclosure } from '../../../../components/ai-consent.js';
import { loadAiConsent } from '../../../../lib/ai-consent-api.js';
import { CONSENT_FAILURE_TEXT } from '../../../../lib/ai-consent-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { withdrawConsentAction } from '../../ai-consent-actions.js';

export const metadata: Metadata = { title: 'Privacy and AI' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function PrivacyPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadAiConsent(await serverDeps());
  return (
    <>
      <PageHeader
        title="Privacy and AI"
        description="Whether AI may use your profile text, and exactly what that covers."
      />
      <ConsentNotice code={q.consent} />
      {res.ok ? (
        <Card>
          <h2>
            Your choice{' '}
            <Badge>
              {res.value.answer === 'granted'
                ? 'AI is on'
                : res.value.answer === 'declined'
                  ? 'AI is off'
                  : 'Not answered'}
            </Badge>
          </h2>
          {res.value.answeredAt === null ? (
            <p>You have not answered yet. Until you do, AI features stay off.</p>
          ) : (
            <p>
              Answered{' '}
              <time dateTime={res.value.answeredAt}>
                {new Date(res.value.answeredAt).toUTCString()}
              </time>{' '}
              for version {String(res.value.answeredVersion)} of the details below.
            </p>
          )}
          <Disclosure view={res.value} />
          {res.value.answer === 'granted' ? (
            <>
              <p>
                Turning AI off also deletes your profile embeddings. Drafts already made stay until
                you delete them.
              </p>
              <form action={withdrawConsentAction}>
                <Button type="submit" variant="secondary">
                  Turn AI off
                </Button>
              </form>
            </>
          ) : (
            <ConsentChoice view={res.value} returnTo="/settings/privacy" />
          )}
        </Card>
      ) : (
        <ErrorState
          title="Could not load your AI choice"
          description={CONSENT_FAILURE_TEXT[res.reason]}
        />
      )}
    </>
  );
}
