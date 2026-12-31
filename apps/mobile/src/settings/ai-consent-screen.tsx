/**
 * Settings > Privacy and AI on the phone (T-924, docs/design/T-924.md sections 4 and 5): the person's
 * answer, what AI may receive and what never leaves, and Allow AI or Not now as equal choices. The
 * answer carries the disclosure version that was shown, so a newer text is refused and read again.
 * Turning AI off stops new calls at once. The same routes and words as the website.
 */
import { useState } from 'react';
import {
  ANSWER_TEXT,
  CONSENT_FAILURE_TEXT,
  WITHDRAWN_TEXT,
  answerAiConsent,
  loadAiConsent,
  withdrawAiConsent,
  type AiConsentView,
} from '@autopilot/app-client/ai-consent';
import type { AiConsentAnswer } from '@autopilot/contracts';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { OldDataBanner } from '../shell/notes';
import {
  Badge,
  Button,
  Card,
  ErrorState,
  LoadingState,
  Page,
  PageHeader,
  Stack,
  Text,
} from '../ui';
import { AI_CONSENT_COPY } from './copy';
import { phoneClient } from './sending-screen';
import { WriteNotice } from './write-notice';

export const AI_CONSENT_SCREEN = '/more/settings/privacy';

const STATE_LABEL = { granted: 'AI is on', declined: 'AI is off' } as const;

function Lines({ title, items }: { readonly title: string; readonly items: readonly string[] }) {
  return (
    <Stack>
      <Text bold accessibilityRole="header">
        {title}
      </Text>
      {items.map((t) => (
        <Text key={t}>{t}</Text>
      ))}
    </Stack>
  );
}

function Disclosure({ view }: { readonly view: AiConsentView }) {
  const d = view.disclosure;
  return (
    <Stack>
      <Lines
        title="Who receives it"
        items={d.providers.map((p) => `${p.name}: ${p.does} Region: ${p.region}. ${p.training}`)}
      />
      <Lines title="What may be sent" items={d.sent} />
      <Lines title="What is never sent" items={d.neverSent} />
      <Lines title="What stops without AI" items={d.without} />
      <Text>{d.retention}</Text>
    </Stack>
  );
}

function Choice({
  view,
  onAnswer,
  onTurnOff,
}: {
  readonly view: AiConsentView;
  readonly onAnswer: (a: AiConsentAnswer) => void;
  readonly onTurnOff: () => void;
}) {
  if (view.answer === 'granted')
    return (
      <>
        <Text>{AI_CONSENT_COPY.turnOffNote}</Text>
        <Button variant="secondary" onPress={onTurnOff}>
          {AI_CONSENT_COPY.turnOffLabel}
        </Button>
      </>
    );
  return (
    <Stack>
      <Button
        variant="secondary"
        onPress={() => {
          onAnswer('granted');
        }}
      >
        {AI_CONSENT_COPY.allowLabel}
      </Button>
      <Button
        variant="secondary"
        onPress={() => {
          onAnswer('declined');
        }}
      >
        {AI_CONSENT_COPY.declineLabel}
      </Button>
    </Stack>
  );
}

function Choose({
  view,
  onChanged,
}: {
  readonly view: AiConsentView;
  readonly onChanged: () => void;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const answer = useWrite<AiConsentAnswer, AiConsentView | 'stale'>((call, a) =>
    answerAiConsent(call, { answer: a, version: view.version, client: phoneClient() }),
  );
  const off = useWrite<null, unknown>((call) => withdrawAiConsent(call, phoneClient()));
  return (
    <Card>
      <Stack>
        <WriteNotice state={answer.state} text={CONSENT_FAILURE_TEXT} />
        <WriteNotice state={off.state} text={CONSENT_FAILURE_TEXT} />
        <Text bold>Your choice</Text>
        <Badge tone={view.answer === 'granted' ? 'success' : 'neutral'}>
          {view.answer === null ? 'Not answered' : STATE_LABEL[view.answer]}
        </Badge>
        <Text>
          {view.answeredAt === null
            ? AI_CONSENT_COPY.notAnswered
            : `Answered ${new Date(view.answeredAt).toUTCString()} for version ${String(view.answeredVersion)} of the details below.`}
        </Text>
        {notice === null ? null : <Text accessibilityRole="alert">{notice}</Text>}
        <Disclosure view={view} />
        <Choice
          view={view}
          onAnswer={(a) => {
            void answer.run(a).then((res) => {
              if (res?.ok !== true) return res;
              setNotice(res.value === 'stale' ? CONSENT_FAILURE_TEXT.invalid : ANSWER_TEXT[a]);
              onChanged();
              return res;
            });
          }}
          onTurnOff={() => {
            void off.run(null).then((res) => {
              if (res?.ok === true) {
                setNotice(WITHDRAWN_TEXT);
                onChanged();
              }
              return res;
            });
          }}
        />
      </Stack>
    </Card>
  );
}

export function AiConsentScreen() {
  const query = useQuery<AiConsentView>(keyOf('aiConsent.get'), loadAiConsent);
  const s = query.state;
  return (
    <Page>
      <PageHeader title={AI_CONSENT_COPY.title} description={AI_CONSENT_COPY.intro} />
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title={AI_CONSENT_COPY.loadFailed}
          description={CONSENT_FAILURE_TEXT[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {s.status === 'ready' && s.old ? (
        <OldDataBanner fetchedAt={s.fetchedAt} now={Date.now()} onRetry={query.refresh} />
      ) : null}
      {s.status === 'ready' ? <Choose view={s.data} onChanged={query.refresh} /> : null}
    </Page>
  );
}
