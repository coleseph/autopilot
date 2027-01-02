/**
 * Send, for a job an employer wrote in the app (T-969 part 4c, D5): the statements the person
 * certifies in full, then one press that approves and sends. The rules, the refusals and most words
 * are web's, from `@autopilot/app-client/review`.
 */
import { useState } from 'react';
import type { Call } from '@autopilot/app-client';
import {
  CERTIFY_HEADING,
  EMPLOYER_CONFIRM_SEND_LABEL,
  SEND_MOVED_ON,
  SEND_UNKNOWN,
  SENT,
  sendNote,
  sendRefusalText,
  sendReview,
  type ReviewView,
  type InAppSendOutcome,
  type InAppSendPress,
  type InAppSendView,
} from '@autopilot/app-client/review';
import { useWrite } from '../data';
import { Button, Stack, Text } from '../ui';
import { SEND_CHANGED_PHONE, clientKeyOf } from './copy';
import type { DecisionNote } from './decision';
import { DecisionStatus, EmployerConfirm } from './parts';

type Press = Omit<InAppSendPress, 'clientKey'>;
const send = (call: Call, press: Press, ctx: { readonly idempotencyKey: string }) =>
  sendReview(call, { ...press, clientKey: clientKeyOf(ctx.idempotencyKey) });

const RELOADS: ReadonlySet<string> = new Set([
  ...Object.keys(SEND_CHANGED_PHONE),
  'employer_confirm_needed',
]);

/** What the phone says after a press. Where web asks for a reload, the phone has already loaded. */
function noteOf(out: InAppSendOutcome): DecisionNote {
  if (out.ok) return { tone: 'success', text: SENT };
  const text = Object.hasOwn(SEND_CHANGED_PHONE, out.kind)
    ? SEND_CHANGED_PHONE[out.kind as keyof typeof SEND_CHANGED_PHONE]
    : sendRefusalText(out.kind);
  return { tone: 'danger', text };
}

function Certifications({ statements }: { readonly statements: readonly string[] }) {
  if (statements.length === 0) return null;
  return (
    <>
      <Text bold accessibilityRole="header">
        {CERTIFY_HEADING}
      </Text>
      {statements.map((text) => (
        <Text key={text}>{text}</Text>
      ))}
    </>
  );
}

/** One press with what is on screen, and what came of it. */
function useSendPress(view: ReviewView, reload: () => void) {
  const write = useWrite<Press, InAppSendOutcome>(send);
  const [note, setNote] = useState<DecisionNote | null>(null);
  const press = async (formVersionId: string, confirmEmployer: boolean) => {
    setNote(null);
    const res = await write.run({
      applicationId: view.applicationId,
      draftVersion: view.draftVersion,
      formVersionId,
      withCoverTemplate: view.coverLetter?.firstApprovalPending === true,
      confirmEmployer,
    });
    if (res === undefined) return;
    if (!res.ok) {
      if (res.reason !== 'signed_out') setNote({ tone: 'danger', text: SEND_UNKNOWN });
      return;
    }
    // What changed since the screen was loaded, or a warning it does not show yet, is loaded again.
    if (res.value.ok || RELOADS.has(res.value.kind)) reload();
    setNote(noteOf(res.value));
  };
  return { state: write.state, note, press };
}

export function SendInApp({
  view,
  send: s,
  reload,
}: {
  readonly view: ReviewView;
  readonly send: InAppSendView;
  readonly reload: () => void;
}) {
  const { state, note, press } = useSendPress(view, reload);
  const [confirmed, setConfirmed] = useState(false);
  // With no response the data layer's own note says that it may have gone through.
  const lost = state.status === 'failed' && state.unknownOutcome;
  const status = <DecisionStatus state={state} note={lost ? null : note} />;
  if (!s.waiting)
    return (
      <Stack gap="2">
        <Text accessibilityLiveRegion="polite">{SEND_MOVED_ON}</Text>
        {status}
      </Stack>
    );
  const { formVersionId } = s;
  return (
    <Stack gap="2">
      <Text>{sendNote(view.company)}</Text>
      <Certifications statements={s.certifications} />
      {s.blocker === null ? null : <Text>{s.blocker}</Text>}
      <EmployerConfirm
        warning={view.employerWarning}
        label={EMPLOYER_CONFIRM_SEND_LABEL}
        checked={confirmed}
        onChange={setConfirmed}
      />
      <Button
        disabled={
          s.blocker !== null ||
          formVersionId === null ||
          (view.employerWarning !== null && !confirmed)
        }
        pending={state.status === 'pending'}
        onPress={() => {
          if (formVersionId !== null)
            void press(formVersionId, view.employerWarning !== null && confirmed);
        }}
      >
        Send
      </Button>
      {status}
    </Stack>
  );
}
