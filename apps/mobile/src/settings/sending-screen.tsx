/**
 * Settings > Sending on the phone (T-955 part 3, docs/design/T-955.md section 7): whether automatic
 * sending is on, and the one Stop button. Turning it on or changing its limits stays on the web until
 * the full page lands, because granting needs the step-up flow and the text in front of the person.
 * Stopping needs no step-up and takes effect at once. Wording and rules come from app-client.
 */
import { useState } from 'react';
import { Platform } from 'react-native';
import {
  SEND_FAILURE_TEXT,
  isSendingOn,
  loadSendApproval,
  statusLine,
  withdrawSendApproval,
  type SendApprovalView,
  type SendApprovalWithdrawn,
} from '@autopilot/app-client/send-approval';
import type { SendApprovalClient } from '@autopilot/contracts';
import { keyOf, referenceOf, useQuery, useWrite } from '../data';
import { Badge, Button, Card, ErrorState, LoadingState, Page, PageHeader, Text } from '../ui';
import { SENDING_COPY } from './copy';
import { WriteNotice } from './write-notice';

export const SENDING_SCREEN = '/more/settings/sending';

/** Which phone is stopping it, for the audit record. */
export const phoneClient = (os: string = Platform.OS): SendApprovalClient =>
  os === 'android' ? 'android' : 'ios';

function Status({
  view,
  onStop,
  stopped,
}: {
  view: SendApprovalView;
  onStop: () => void;
  stopped: string | null;
}) {
  const on = isSendingOn(view);
  return (
    <Card>
      <Text bold>How applications are sent</Text>
      <Badge tone={on ? 'success' : 'neutral'}>{on ? 'Automatic' : 'You review each one'}</Badge>
      <Text accessibilityRole="text">{stopped ?? statusLine(view)}</Text>
      {on ? (
        <Button variant="danger" onPress={onStop}>
          {SENDING_COPY.stopLabel}
        </Button>
      ) : null}
      {on ? <Text color="textMuted">{SENDING_COPY.limitCounts}</Text> : null}
      <Text color="textMuted">{SENDING_COPY.onWeb}</Text>
    </Card>
  );
}

export function SendingScreen() {
  const query = useQuery<SendApprovalView>(keyOf('sendApproval.get'), loadSendApproval);
  const write = useWrite<null, SendApprovalWithdrawn>((call) =>
    withdrawSendApproval(call, phoneClient()),
  );
  const stop = async () => {
    const res = await write.run(null);
    if (res !== undefined) query.refresh();
    return res;
  };
  const [stopped, setStopped] = useState<string | null>(null);
  const s = query.state;
  return (
    <Page>
      <PageHeader title={SENDING_COPY.title} description={SENDING_COPY.intro} />
      <WriteNotice state={write.state} text={SEND_FAILURE_TEXT} />
      {s.status === 'loading' ? <LoadingState /> : null}
      {s.status === 'error' ? (
        <ErrorState
          title="Could not load your sending choice"
          description={SEND_FAILURE_TEXT[s.reason]}
          reference={referenceOf(s.traceId)}
          onRetry={query.refresh}
        />
      ) : null}
      {s.status === 'ready' ? (
        <Status
          view={s.data}
          stopped={stopped}
          onStop={() => {
            void stop().then((res) => {
              if (res?.ok === true) {
                setStopped(
                  res.value.alreadySending > 0
                    ? SENDING_COPY.stoppedWithSending
                    : SENDING_COPY.stopped,
                );
              }
            });
          }}
        />
      ) : null}
    </Page>
  );
}
