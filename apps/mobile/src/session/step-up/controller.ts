/**
 * The one shared step-up prompt's logic (T-913). A call that answers `step_up_required` is parked
 * here with the label the person will see. On their confirm the browser step-up runs, and the very
 * same action is sent again with the grant. Leaving the screen, cancelling, signing out or a failed
 * confirm leaves everything as it was: the action is never run a second time without a grant, and a
 * grant is never kept for any call but that one.
 */
import { fail, type Outcome, type StepUpGrant } from '@autopilot/app-client';
import { ENROLL_PATH } from './copy';
import { confirmInBrowser } from './flow';
import type { SessionConfig, SessionPorts } from '../ports';
import type { BearerTransport } from '../transport';

export interface StepUpAction<T> {
  /** What the prompt says is about to happen, e.g. "Delete your account". Fixed text from the screen. */
  readonly label: string;
  /** The call. Without a grant it is the first try; with one it is the resumed action. */
  readonly run: (grant?: StepUpGrant) => Promise<Outcome<T>>;
}

export type StepUpView =
  | { readonly status: 'idle' }
  | { readonly status: 'asking'; readonly label: string; readonly failed: boolean }
  | { readonly status: 'confirming'; readonly label: string }
  | { readonly status: 'enroll'; readonly label: string };

export interface StepUp {
  view: () => StepUpView;
  subscribe: (listener: (view: StepUpView) => void) => () => void;
  /** Runs an action. If the API asks for a step-up, shows the prompt and resumes it on confirm. */
  perform<T>(action: StepUpAction<T>, screen: string): Promise<Outcome<T>>;
  /** The person tapped confirm. */
  confirm(): Promise<void>;
  /** The person cancelled or closed the prompt. */
  dismiss: () => void;
  /** The route changed: a prompt opened on another screen is cancelled. */
  screenChanged(screen: string): void;
  /** Where a person with no second factor goes to add one (on the web, in the browser). */
  enrollUrl: () => string;
}

interface Pending {
  readonly label: string;
  readonly screen: string;
  readonly resume: (grant: StepUpGrant) => Promise<Outcome<unknown>>;
  readonly settle: (outcome: Outcome<unknown>) => void;
}

const IDLE: StepUpView = { status: 'idle' };
const NEEDS_STEP_UP = fail('step_up_required');

/** The prompt's current view and who listens to it. */
function createViewStore() {
  let view: StepUpView = IDLE;
  const listeners = new Set<(v: StepUpView) => void>();
  return {
    view: (): StepUpView => view,
    show: (next: StepUpView): void => {
      view = next;
      for (const l of listeners) l(next);
    },
    subscribe: (listener: (v: StepUpView) => void): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** An action waiting for the person's confirm; `settle` answers the caller that is waiting on it. */
function park<T>(
  action: StepUpAction<T>,
  screen: string,
  resolve: (outcome: Outcome<T>) => void,
): Pending {
  return {
    label: action.label,
    screen,
    resume: (grant) => action.run(grant),
    settle: (outcome) => {
      resolve(outcome as Outcome<T>);
    },
  };
}

/** Sends the parked action again with the grant; a throw is an `unavailable` answer. */
async function resumeWith(mine: Pending, grant: StepUpGrant): Promise<void> {
  try {
    mine.settle(await mine.resume(grant));
  } catch {
    mine.settle(fail('unavailable'));
  }
}

export function createStepUp(input: {
  readonly ports: SessionPorts;
  readonly config: SessionConfig;
  readonly transport: BearerTransport;
}): StepUp {
  const store = createViewStore();
  const { show } = store;
  let pending: Pending | null = null;

  /** Ends the prompt without running anything: the parked caller gets step_up_required back. */
  const cancel = (): void => {
    const was = pending;
    pending = null;
    show(IDLE);
    was?.settle(NEEDS_STEP_UP);
  };

  return {
    view: store.view,
    subscribe: store.subscribe,
    enrollUrl: () => `${input.config.webOrigin}${ENROLL_PATH}`,

    async perform<T>(action: StepUpAction<T>, screen: string): Promise<Outcome<T>> {
      const first = await action.run();
      if (first.ok) return first;
      if (first.reason !== 'step_up_required' && first.reason !== 'enroll_factor') return first;
      // One prompt at a time: a second sensitive call while it is open is simply refused.
      if (pending !== null || store.view().status !== 'idle') return NEEDS_STEP_UP;
      if (first.reason === 'enroll_factor') {
        show({ status: 'enroll', label: action.label });
        return first;
      }
      return new Promise<Outcome<T>>((resolve) => {
        pending = park(action, screen, resolve);
        show({ status: 'asking', label: action.label, failed: false });
      });
    },

    async confirm() {
      const mine = pending;
      if (mine === null || store.view().status !== 'asking') return;
      show({ status: 'confirming', label: mine.label });
      const result = await confirmInBrowser(input);
      // Cancelled, or the screen changed, while the browser was open: the grant is dropped unused.
      if (pending !== mine) return;
      if (!result.ok) {
        if (result.reason === 'cancelled') cancel();
        else show({ status: 'asking', label: mine.label, failed: true });
        return;
      }
      pending = null;
      show(IDLE);
      await resumeWith(mine, result.grant);
    },

    dismiss() {
      if (pending !== null) cancel();
      else if (store.view().status !== 'idle') show(IDLE);
    },

    screenChanged(screen) {
      if (pending !== null && pending.screen !== screen) cancel();
      else if (pending === null && store.view().status === 'enroll') show(IDLE);
    },
  };
}
