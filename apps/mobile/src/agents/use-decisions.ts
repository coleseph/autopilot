import { useCallback, useState } from 'react';
import {
  AGENTS_FAILURE_TEXT,
  DENIAL_TEXT,
  approveAction,
  executeAction,
  rejectAction,
  type Decided,
  type Handoff,
} from '@autopilot/app-client/agents';
import type { Outcome } from '@autopilot/app-client';
import { useWrite, type Write } from '../data';
import type { StepUp } from '../session/step-up';
import { useStepUp } from '../session/step-up/prompt';
import { handOver, type HandoffResult } from './handoff';
import type { AgentsPorts } from './ports';

export const AGENTS_SCREEN = '/more/agents';

export interface Decisions {
  readonly approve: Write<string, Decided<true>>;
  readonly reject: Write<string, Decided<true>>;
  readonly execute: Write<string, Decided<Handoff>>;
  readonly busy: boolean;
  /** One line about the last decision, or null. Fixed wording from the shared client. */
  readonly notice: string | null;
  /** The hand-over the person asked for. Held here only: never cached, never in a route. */
  readonly handoff: { readonly id: string; readonly result: HandoffResult } | null;
  readonly onApprove: (id: string) => void;
  readonly onReject: (id: string) => void;
  readonly onHandOver: (id: string) => void;
  readonly dismissHandoff: () => void;
}

/** What a decision's answer says, in the closed wording web uses. */
function noticeFor(out: Outcome<Decided<unknown>> | undefined): string | null {
  if (out === undefined) return null;
  if (!out.ok) {
    return out.reason === 'step_up_required' ? null : AGENTS_FAILURE_TEXT[out.reason];
  }
  return out.value.denied === null ? null : DENIAL_TEXT[out.value.denied];
}

function useDraftWrites(stepUp: StepUp) {
  const approve = useWrite<string, Decided<true>>((call, id, ctx) =>
    stepUp.perform(
      {
        label: 'Approve this draft',
        run: (grant) => approveAction(grant === undefined ? call : ctx.callWith(grant), id),
      },
      AGENTS_SCREEN,
    ),
  );
  const reject = useWrite<string, Decided<true>>((call, id) => rejectAction(call, id));
  const execute = useWrite<string, Decided<Handoff>>((call, id) => executeAction(call, id));
  return { approve, reject, execute };
}

/**
 * The three decisions on a draft (T-930 D3 to D5). Approve runs through the shared step-up prompt
 * and is sent again with the grant; reject and hand-over need none. After any answer the list is
 * loaded again, so what is on screen is what the server holds.
 */
export function useDecisions(ports: AgentsPorts, reload: () => void): Decisions {
  const stepUp = useStepUp();
  const [notice, setNotice] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<Decisions['handoff']>(null);
  const [handingOver, setHandingOver] = useState(false);
  const { approve, reject, execute } = useDraftWrites(stepUp);
  const settle = useCallback(
    (out: Outcome<Decided<unknown>> | undefined) => {
      if (out === undefined) return;
      setNotice(noticeFor(out));
      reload();
    },
    [reload],
  );
  const onHandOver = useCallback(
    (id: string) => {
      // Busy until the mail app has been asked to open, not only until the server answered.
      setHandingOver(true);
      void execute
        .run(id)
        .then(async (out) => {
          if (out?.ok === true && out.value.denied === null) {
            const result = await handOver(out.value.value, ports);
            setHandoff({ id, result });
          }
          settle(out);
        })
        .finally(() => {
          setHandingOver(false);
        });
    },
    [execute, ports, settle],
  );
  return {
    approve,
    reject,
    execute,
    busy: handingOver || [approve, reject, execute].some((w) => w.state.status === 'pending'),
    notice,
    handoff,
    onApprove: (id) => {
      void approve.run(id).then(settle);
    },
    onReject: (id) => {
      void reject.run(id).then(settle);
    },
    onHandOver,
    dismissHandoff: () => {
      setHandoff(null);
    },
  };
}
