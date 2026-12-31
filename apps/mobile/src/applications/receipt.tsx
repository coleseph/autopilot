/**
 * What the employer received in the app, when they opened it, and taking it back (T-969 part 4c).
 * Labels and dates only. The rules and words are web's, from `@autopilot/app-client/applications`.
 */
import { useState } from 'react';
import type { Call } from '@autopilot/app-client';
import {
  RECEIPT_HEADING,
  RECEIPT_LIST_LABEL,
  RECEIPT_UNAVAILABLE,
  WITHDRAWN,
  WITHDRAW_INTRO,
  WITHDRAW_NOTE,
  WITHDRAW_TEXT,
  canWithdraw,
  loadReceipt,
  receiptLines,
  withdrawApplication,
  type PipelineApplication,
  type WithdrawOutcome,
} from '@autopilot/app-client/applications';
import { applicationsReceipt } from '@autopilot/contracts';
import { keyOf, useQuery, useWrite } from '../data';
import { WriteNote } from '../shell/notes';
import { Button, InlineStatus, Section, Stack, Text } from '../ui';

export const receiptKey = (applicationId: string): string =>
  keyOf(applicationsReceipt.id, { params: { applicationId } });

const send = (call: Call, applicationId: string) => withdrawApplication(call, applicationId);

/** Two presses: the first says what it does and what it cannot do (condition 13), the second acts. */
function Withdraw({ applicationId, done }: { applicationId: string; done: () => void }) {
  const [asking, setAsking] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const write = useWrite<string, WithdrawOutcome>(send);
  const run = async () => {
    setFailure(null);
    const res = await write.run(applicationId);
    if (res === undefined) return;
    if (res.ok && res.value.ok) done();
    else if (res.ok) setFailure(WITHDRAW_TEXT.state);
    else if (res.reason !== 'signed_out') setFailure(WITHDRAW_TEXT.unavailable);
  };
  const lost = write.state.status === 'failed' && write.state.unknownOutcome;
  if (!asking)
    return (
      <Button
        variant="secondary"
        onPress={() => {
          setAsking(true);
        }}
      >
        Take this application back
      </Button>
    );
  return (
    <Stack gap="2">
      <Text accessibilityLiveRegion="polite">{`${WITHDRAW_INTRO} ${WITHDRAW_NOTE}`}</Text>
      <Button
        variant="danger"
        pending={write.state.status === 'pending'}
        onPress={() => void run()}
      >
        Withdraw application
      </Button>
      <Button
        variant="secondary"
        onPress={() => {
          setAsking(false);
        }}
      >
        Keep it
      </Button>
      {failure === null || lost ? null : <InlineStatus tone="danger">{failure}</InlineStatus>}
      <WriteNote state={write.state} />
    </Stack>
  );
}

export function ReceiptSection({
  app,
  reload,
}: {
  readonly app: PipelineApplication;
  readonly reload: () => void;
}) {
  const q = useQuery(receiptKey(app.id), (call) => loadReceipt(call, app.id));
  const [taken, setTaken] = useState(false);
  const s = q.state;
  if (s.status === 'loading') return null;
  if (s.status === 'error')
    return (
      <Section title={RECEIPT_HEADING}>
        <Text>{RECEIPT_UNAVAILABLE}</Text>
      </Section>
    );
  const receipt = s.data;
  return (
    <Section title={RECEIPT_HEADING}>
      <Stack gap="2">
        {receiptLines(receipt).map((line) => (
          <Text key={line}>{line}</Text>
        ))}
        <Text bold>{RECEIPT_LIST_LABEL}</Text>
        {receipt.sharedFields.map((label, i) => (
          <Text key={`${String(i)}-${label}`}>{label}</Text>
        ))}
        {taken ? <InlineStatus tone="success">{WITHDRAWN}</InlineStatus> : null}
        {!taken && canWithdraw(app.state, receipt) ? (
          <Withdraw
            applicationId={app.id}
            done={() => {
              setTaken(true);
              q.refresh();
              reload();
            }}
          />
        ) : null}
      </Stack>
    </Section>
  );
}
