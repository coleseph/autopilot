/**
 * T-816: the state machine's whole behaviour, written out as a reviewed golden file. The exhaustive
 * tests in transition.test.ts read TRANSITIONS to decide what to expect, so a wrong edge in the table
 * passes them; mutation testing showed it. This file lists every outcome from first principles: for
 * every state and event, every kind of actor and every reason, and every resume, undo and revert
 * target, the resulting state and side effects or the refusal code. A change to any rule changes
 * `__golden__/outcomes.txt`, and that diff is what a reviewer reads. Regenerate with
 * `npx vitest run --project unit packages/core/src/state-machine/oracle.test.ts -u` and review it line
 * by line.
 */
import {
  APPLICATION_EVENTS,
  APPLICATION_STATES,
  LANES,
  TRANSITION_REASONS,
  type Actor,
  type ApplicationEvent,
  type ApplicationState,
  type Lane,
  type TransitionReason,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { TRANSITIONS } from './table.js';
import {
  EMAIL_OUTCOME_ACTOR,
  EMPLOYER_STAGE_ACTOR,
  InvalidTransitionError,
  transition,
  type TransitionInput,
} from './transition.js';

const APP = '0190a0b0-0000-7000-8000-000000000001';
const USER = '0190a0b0-0000-7000-8000-000000000002';
const EMAIL = '0190a0b0-0000-7000-8000-000000000003';

const ACTORS: readonly Actor[] = [
  `user:${USER}`,
  'worker:drafts',
  EMAIL_OUTCOME_ACTOR,
  EMPLOYER_STAGE_ACTOR,
  'agent:outreach',
  'system',
];
const USER_ACTOR = ACTORS[0] as (typeof ACTORS)[number];
const short = (a: Actor): string => (a.startsWith('user:') ? 'user' : a);

/** An effect as the golden file shows it: its topic plus any payload beyond the two ids. */
function effectLine(e: { readonly topic: string; readonly payload: unknown }): string {
  const p = e.payload as Record<string, unknown>;
  const extra = Object.keys(p)
    .filter((k) => k !== 'applicationId' && k !== 'userId')
    .sort()
    .map((k) => `${k}=${String(p[k])}`);
  if (p.applicationId !== APP || p.userId !== USER) extra.push('WRONG_IDS');
  return extra.length > 0 ? `${e.topic}(${extra.join(',')})` : e.topic;
}

/** A refusal as the golden file shows it: its code, flagged when the error's fields are off. */
function refusalLine(err: InvalidTransitionError, state: ApplicationState, input: TransitionInput) {
  const fields =
    err.name === 'InvalidTransitionError' &&
    err.from === state &&
    err.event === input.event &&
    err.message === `invalid transition: ${input.event} from ${state} (${err.code})`;
  return `x ${err.code}${fields ? '' : ' BAD_ERROR'}`;
}

function outcome(
  state: ApplicationState,
  input: TransitionInput,
  lane: Lane | null = 'one_tap',
): string {
  try {
    const r = transition({ id: APP, userId: USER, state, lane }, input);
    const effects = r.effects.map(effectLine);
    const same = r.from === state && r.event === input.event && r.actor === input.actor;
    return `-> ${r.to} reason=${String(r.reason)} [${effects.join(' ')}]${same ? '' : ' MISMATCH'}`;
  } catch (err) {
    if (!(err instanceof InvalidTransitionError)) throw err;
    return refusalLine(err, state, input);
  }
}

/** Collapse a list of `label: outcome` into runs that share an outcome, so the file stays readable. */
function grouped(rows: readonly (readonly [string, string])[]): string[] {
  const by = new Map<string, string[]>();
  for (const [label, out] of rows) by.set(out, [...(by.get(out) ?? []), label]);
  return [...by].map(([out, labels]) => `    ${labels.join(' ')} ${out}`);
}

function lines(): string[] {
  const out: string[] = [];
  out.push('# edges: event -> from states (table order) => target');
  for (const event of APPLICATION_EVENTS) {
    const e = TRANSITIONS[event];
    out.push(`${event}: ${e.from.join(',')} => ${e.to}`);
  }

  out.push('', '# every state x event, user actor, the reason each event needs');
  for (const event of APPLICATION_EVENTS) {
    out.push(`${event}:`);
    const reason = defaultReason(event);
    out.push(
      ...grouped(
        APPLICATION_STATES.map(
          (s) =>
            [s, outcome(s, { event, actor: USER_ACTOR, ...reason, ...targets(event) })] as const,
        ),
      ),
    );
  }

  out.push('', '# every event x actor x reason, from the first state the event leaves');
  for (const event of APPLICATION_EVENTS) {
    const from = TRANSITIONS[event].from[0] as ApplicationState;
    for (const actor of ACTORS) {
      const rows = (['none', ...TRANSITION_REASONS] as const).map((r) => {
        const input: TransitionInput = {
          event,
          actor,
          ...(r === 'none' ? {} : { reason: r }),
          ...targets(event),
          ...(actor === EMAIL_OUTCOME_ACTOR ? { emailEventId: EMAIL } : {}),
        };
        return [r, outcome(from, input)] as const;
      });
      out.push(`${event} from ${from} by ${short(actor)}:`, ...grouped(rows));
    }
  }

  out.push('', '# email event id without the email actor, and the email actor without one');
  for (const event of ['acknowledge', 'rejected'] as const) {
    out.push(
      `${event} user+emailEventId ${outcome('submitted', { event, actor: USER_ACTOR, reason: 'email_signal', emailEventId: EMAIL })}`,
      `${event} email-actor no emailEventId ${outcome('submitted', { event, actor: EMAIL_OUTCOME_ACTOR, reason: 'email_signal' })}`,
    );
  }

  out.push('', '# route_to_lane by lane');
  for (const lane of [...LANES, null]) {
    out.push(
      `${String(lane)} ${outcome('drafted', { event: 'route_to_lane', actor: 'worker:drafts' }, lane)}`,
    );
  }

  out.push('', '# resume, undo and revert to every state, by user and by worker');
  for (const [event, key, from] of [
    ['resolve_needs_you', 'resumeTo', 'needs_you'],
    ['undo_observed_submit', 'undoTo', 'submitted'],
    ['undo_email_outcome', 'revertTo', 'rejected'],
  ] as const) {
    for (const actor of [USER_ACTOR, 'worker:drafts'] as const) {
      const rows = (['none', ...APPLICATION_STATES] as const).map(
        (t) => [t, outcome(from, { event, actor, ...(t === 'none' ? {} : { [key]: t }) })] as const,
      );
      out.push(`${event} by ${short(actor)}:`, ...grouped(rows));
    }
  }

  out.push(...systemMoveLines(), ...selfSentLines());
  return out;
}

/** T-1021: mark_submitted_manually from every state that takes it, every actor x reason. */
function selfSentLines(): string[] {
  const out: string[] = ['', '# T-1021 mark_submitted_manually, every actor x reason'];
  for (const from of ['awaiting_review', 'auto_ready', 'needs_you', 'submitting'] as const) {
    for (const actor of [USER_ACTOR, 'worker:drafts'] as const) {
      const rows = (['none', ...TRANSITION_REASONS] as const).map((r) => {
        const input: TransitionInput = {
          event: 'mark_submitted_manually',
          actor,
          ...(r === 'none' ? {} : { reason: r }),
        };
        return [r, outcome(from, input)] as const;
      });
      out.push(`mark_submitted_manually from ${from} by ${short(actor)}:`, ...grouped(rows));
    }
  }
  return out;
}

/** T-956: skip and defer_send from drafted and auto_ready, and undo_system_skip, in full. */
function systemMoveLines(): string[] {
  const out: string[] = [];
  out.push(
    '',
    '# T-956 system moves: skip and defer_send from drafted and auto_ready, every actor x reason',
  );
  for (const event of ['skip', 'defer_send'] as const) {
    for (const from of ['drafted', 'auto_ready'] as const) {
      for (const actor of ACTORS) {
        const rows = (['none', ...TRANSITION_REASONS] as const).map((r) => {
          const input: TransitionInput = { event, actor, ...(r === 'none' ? {} : { reason: r }) };
          return [r, outcome(from, input, 'auto')] as const;
        });
        out.push(`${event} from ${from} by ${short(actor)}:`, ...grouped(rows));
      }
    }
  }

  out.push('', '# T-956 undo_system_skip by the skip it takes back, by user and by worker');
  for (const actor of [USER_ACTOR, 'worker:drafts', 'system'] as const) {
    const rows = (['none', ...TRANSITION_REASONS] as const).map(
      (r) =>
        [
          r,
          outcome(
            'skipped',
            { event: 'undo_system_skip', actor, ...(r === 'none' ? {} : { systemSkipReason: r }) },
            'auto',
          ),
        ] as const,
    );
    out.push(`undo_system_skip by ${short(actor)}:`, ...grouped(rows));
  }
  return out;
}

function defaultReason(event: ApplicationEvent): { reason?: TransitionReason } {
  if (event === 'raise_needs_you' || event === 'submit_interrupted' || event === 'demote_lane')
    return { reason: 'missing_answer' };
  if (event === 'skip') return { reason: 'skip_other' };
  if (event === 'defer_send') return { reason: 'daily_limit' };
  if (event === 'revise') return { reason: 'draft_edited' };
  return {};
}

function targets(event: ApplicationEvent): Partial<TransitionInput> {
  if (event === 'resolve_needs_you') return { resumeTo: 'drafting' };
  if (event === 'undo_observed_submit') return { undoTo: 'approved' };
  if (event === 'undo_email_outcome') return { revertTo: 'acknowledged' };
  if (event === 'undo_system_skip') return { systemSkipReason: 'weak_match' };
  return {};
}

describe('state machine oracle (T-816)', () => {
  it('matches the reviewed golden file of every outcome', async () => {
    await expect(lines().join('\n') + '\n').toMatchFileSnapshot('__golden__/outcomes.txt');
  });
});
