/**
 * Send it from here, on the phone (T-1011 part 2). Shown only where the server offers it. Each
 * statement the form asks the person to agree to is shown word for word with an empty box: the
 * ticks live only in this component's state, start empty and are cleared whenever the offer
 * changes, so nothing is ever agreed for the person (AC 4). One tap is one call, never retried.
 */
import { useEffect, useState } from 'react';
import type { Call } from '@autopilot/app-client';
import {
  SEND_OUTCOME_TEXT,
  SEND_TEXT,
  loadSendOffer,
  pressSend,
  sendModel,
  type ReviewView,
  type SendModel,
  type SendOutcome,
  type SendView,
} from '@autopilot/app-client/review';
import { applicationsPressOffer } from '@autopilot/contracts';
import { keyOf, useQuery, useWrite } from '../data';
import { Button, Card, Checkbox, Section, Stack, Text } from '../ui';
import { clientKeyOf } from './copy';
import type { DecisionNote } from './decision';
import { DecisionStatus } from './parts';

export const sendOfferKey = (applicationId: string): string =>
  keyOf(applicationsPressOffer.id, { params: { applicationId } });

interface PressArgs {
  readonly offer: SendView;
  readonly agreed: readonly string[];
  readonly withCover: boolean;
}

export interface SendOnPhone {
  /** The person has pressed Send for this application: the hand-off to a computer is not shown. */
  readonly pressed: boolean;
  readonly section: React.JSX.Element | null;
}

function usePress(applicationId: string, reload: () => void) {
  const write = useWrite<PressArgs, SendOutcome>((call: Call, a, ctx) =>
    pressSend(call, applicationId, a.offer, a.agreed, clientKeyOf(ctx.idempotencyKey), a.withCover),
  );
  const [note, setNote] = useState<DecisionNote | null>(null);
  const run = async (args: PressArgs) => {
    setNote(null);
    const res = await write.run(args);
    if (res === undefined) return;
    if (!res.ok) {
      // No usable answer: the press may have been stored, so it is never "nothing was sent".
      if (res.reason !== 'signed_out')
        setNote({ tone: 'danger', text: SEND_OUTCOME_TEXT.unconfirmed });
      return;
    }
    // Whatever the answer, what is on screen may be old: read the offer and the review again.
    reload();
    setNote(
      res.value.ok
        ? { tone: 'success', text: SEND_TEXT.done }
        : { tone: 'danger', text: SEND_OUTCOME_TEXT[res.value.kind] },
    );
  };
  // A press with no response must not say "nothing was sent".
  const shown = write.state.status === 'failed' && write.state.unknownOutcome ? null : note;
  return { state: write.state, note: shown, run };
}

const agreeLabel = (i: number, of: number): string =>
  of === 1 ? SEND_TEXT.agree : `${SEND_TEXT.agree} (statement ${String(i + 1)} of ${String(of)})`;

function SendForm({
  model,
  press,
  onToggle,
  onSend,
}: {
  readonly model: SendModel;
  readonly press: Pick<ReturnType<typeof usePress>, 'state' | 'note'>;
  readonly onToggle: (key: string, on: boolean) => void;
  readonly onSend: () => void;
}) {
  return (
    <Section title={SEND_TEXT.heading} description={SEND_TEXT.lead}>
      <Stack gap="2">
        {model.statements.length > 0 ? <Text>{SEND_TEXT.statementsLead}</Text> : null}
        {model.statements.map((s, i) => (
          <Card key={s.key}>
            <Text>{s.text}</Text>
            {s.options.length > 0 ? (
              <Text color="textMuted">{`Choices on the form: ${s.options.join(', ')}`}</Text>
            ) : null}
            <Checkbox
              label={agreeLabel(i, model.statements.length)}
              checked={s.agreed}
              onChange={(on) => {
                onToggle(s.key, on);
              }}
            />
          </Card>
        ))}
        {model.blocker === null ? null : <Text>{model.blocker}</Text>}
        <Button
          disabled={!model.canSend}
          pending={press.state.status === 'pending'}
          onPress={onSend}
        >
          {SEND_TEXT.button}
        </Button>
        <DecisionStatus state={press.state} note={press.note} />
      </Stack>
    </Section>
  );
}

/** The Send section for one review, and whether the person has already pressed. */
export function useSendOnPhone(
  applicationId: string,
  view: ReviewView | null,
  reloadReview: () => void,
): SendOnPhone {
  const q = useQuery(sendOfferKey(applicationId), (call) => loadSendOffer(call, applicationId));
  const offer = q.state.status === 'ready' ? q.state.data : null;
  const [agreed, setAgreed] = useState<readonly string[]>([]);
  const hash = offer?.viewHash ?? null;
  // A new offer is a new page: every box starts empty again.
  useEffect(() => {
    setAgreed([]);
  }, [hash]);
  const press = usePress(applicationId, () => {
    q.refresh();
    reloadReview();
  });
  // A job an employer wrote in the app has its own Send (T-969): never two on one screen.
  if (view === null || offer === null || view.send !== null)
    return { pressed: false, section: null };
  const model = sendModel(offer, agreed, view.canApprove);
  if (model.pressed)
    return {
      pressed: true,
      section: (
        <Section title={SEND_TEXT.heading}>
          <Text accessibilityLiveRegion="polite">{SEND_TEXT.pressed}</Text>
        </Section>
      ),
    };
  if (!model.offered || view.approved) {
    const section =
      press.note === null && (model.notice === null || view.approved) ? null : (
        <Section title={SEND_TEXT.heading}>
          {model.notice === null || view.approved ? null : <Text>{model.notice}</Text>}
          <DecisionStatus state={press.state} note={press.note} />
        </Section>
      );
    return { pressed: false, section };
  }
  const toggle = (key: string, on: boolean) => {
    setAgreed((now) =>
      on ? [...now.filter((k) => k !== key), key] : now.filter((k) => k !== key),
    );
  };
  const send = () =>
    void press.run({
      offer,
      agreed,
      withCover: view.coverLetter?.firstApprovalPending === true,
    });
  return {
    pressed: false,
    section: <SendForm model={model} press={press} onToggle={toggle} onSend={send} />,
  };
}
