'use client';

/**
 * The phone hand-off in the browser (T-902). The app puts its request in the URL fragment, which
 * no server ever receives. This component reads it once, removes it from the address bar and the
 * history entry, and hands it to the server actions, which check it again on every call. The
 * code for the app is never shown: the browser goes straight to the allowlisted return link.
 */
import { Button, Card, ErrorState } from '@autopilot/ui';
import { useEffect, useState, useTransition } from 'react';
import { SignOutButton } from '../../components/sign-out-button.js';
import { HANDOFF_KEYS, handoffFailureText } from '../../lib/mobile-pair-text.js';
import type { HandoffKind } from '../../lib/mobile-pair-text.js';
import {
  approvePairAction,
  codeStepUpAction,
  codeVerifyStepUpAction,
  completeStepUpAction,
  declineAction,
  openHandoffAction,
  passkeyStepUpAction,
  type HandoffParams,
  type HandoffStep,
} from './actions.js';

export type View =
  | { readonly kind: 'loading' }
  | { readonly kind: 'missing' }
  | { readonly kind: 'step'; readonly step: HandoffStep };

/** The parts of `window` the hand-off touches, so tests can pass their own. */
export interface PageWindow {
  readonly location: {
    readonly hash: string;
    readonly pathname: string;
    assign(url: string): void;
  };
  readonly history: { replaceState(data: null, unused: string, url: string): void };
}

export function readFragment(win: PageWindow): HandoffParams | null {
  const hash = win.location.hash.slice(1);
  if (hash === '') return null;
  // The request leaves the URL before anything else runs, so it is not kept in history.
  win.history.replaceState(null, '', win.location.pathname);
  const query = new URLSearchParams(hash);
  // Only the known keys, by name: no key from the URL ever becomes a property name.
  return Object.fromEntries(
    HANDOFF_KEYS.flatMap((k) => {
      const v = query.get(k);
      return v === null ? [] : [[k, v] as const];
    }),
  );
}

/** A full navigation for sign-in or the return link, so the app's claimed link can take it. */
export function follow(step: HandoffStep, win: Pick<PageWindow, 'location'>): void {
  if (step.status === 'sign_in') win.location.assign(step.to);
  else if (step.status === 'return') win.location.assign(step.url);
}

export function HandoffEntry({ kind }: { readonly kind: HandoffKind }) {
  const [params, setParams] = useState<HandoffParams | null>(null);
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [busy, start] = useTransition();

  const run = (fn: () => Promise<HandoffStep>) => {
    start(async () => {
      const step = await fn();
      follow(step, window);
      setView({ kind: 'step', step });
    });
  };

  useEffect(() => {
    const p = readFragment(window);
    if (p === null) {
      setView({ kind: 'missing' });
      return;
    }
    setParams(p);
    run(() => openHandoffAction(kind, p));
    // Runs once per page load, on purpose.
  }, []);

  return <HandoffView kind={kind} view={view} params={params} busy={busy} run={run} />;
}

/** What the page shows for each step: no state of its own beyond the form fields. */
export function HandoffView({
  kind,
  view,
  params,
  busy,
  run,
}: {
  readonly kind: HandoffKind;
  readonly view: View;
  readonly params: HandoffParams | null;
  readonly busy: boolean;
  readonly run: (fn: () => Promise<HandoffStep>) => void;
}) {
  if (view.kind === 'missing')
    return (
      <ErrorState
        title="Open this from the Autopilot app"
        description="This page only works when the Autopilot app on your phone opens it. Go back to the app and try again."
      />
    );
  if (view.kind === 'loading' || params === null) return <p role="status">Checking…</p>;
  const step = view.step;
  if (step.status === 'sign_in' || step.status === 'return')
    return (
      <p role="status">{step.status === 'return' ? 'Going back to the app…' : 'Signing in…'}</p>
    );
  const error = step.status === 'error' ? handoffFailureText(step.reason) : null;
  if (step.status === 'error' && (step.reason === 'invalid' || step.reason === 'link_pending'))
    return <ErrorState title="This can't continue" description={error ?? ''} />;
  return kind === 'pair' ? (
    <PairCard
      params={params}
      label={step.status === 'ready' ? step.deviceLabel : null}
      error={error}
      busy={busy}
      run={run}
    />
  ) : (
    <StepUpCard params={params} step={step} error={error} busy={busy} run={run} />
  );
}

interface CardProps {
  readonly params: HandoffParams;
  readonly error: string | null;
  readonly busy: boolean;
  readonly run: (fn: () => Promise<HandoffStep>) => void;
}

function PairCard({
  params,
  label,
  error,
  busy,
  run,
}: CardProps & { readonly label: string | null }) {
  const [name, setName] = useState(label ?? 'My phone');
  return (
    <Card>
      <h1>Connect the Autopilot app</h1>
      {error === null ? null : <p role="alert">{error}</p>}
      <p>
        The Autopilot app on your phone is asking to sign in as you. Only continue if you just chose
        Sign in in the app yourself. You can disconnect the phone at any time from your devices
        list.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run(() => approvePairAction(params, name));
        }}
      >
        <label>
          Name for this phone{' '}
          <input
            name="deviceLabel"
            maxLength={80}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            autoComplete="off"
          />
        </label>
        <Button type="submit" disabled={busy}>
          Connect this phone
        </Button>
      </form>
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => {
          run(() => declineAction('pair', params));
        }}
      >
        Don&apos;t connect
      </Button>
      <SignOutButton />
    </Card>
  );
}

function StepUpCard({
  params,
  step,
  error,
  busy,
  run,
}: CardProps & { readonly step: HandoffStep }) {
  return (
    <Card>
      <h1>Confirm it is you</h1>
      {error === null ? null : <p role="alert">{error}</p>}
      <p>The Autopilot app on your phone asked to confirm it is you before a sensitive change.</p>
      {step.status === 'code' ? (
        <CodeForm params={params} challengeId={step.challengeId} busy={busy} run={run} />
      ) : (
        <StepUpChoices params={params} busy={busy} run={run} />
      )}
      <Button
        variant="secondary"
        disabled={busy}
        onClick={() => {
          run(() => declineAction('step-up', params));
        }}
      >
        Cancel
      </Button>
      <SignOutButton />
    </Card>
  );
}

type ActionProps = Omit<CardProps, 'error'>;

function CodeForm({
  params,
  challengeId,
  busy,
  run,
}: ActionProps & { readonly challengeId: string }) {
  const [code, setCode] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        run(() => codeVerifyStepUpAction(params, challengeId, code));
      }}
    >
      <label>
        Code from your authenticator app{' '}
        <input
          name="code"
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => {
            setCode(e.target.value);
          }}
        />
      </label>
      <Button type="submit" disabled={busy}>
        Confirm
      </Button>
    </form>
  );
}

function StepUpChoices({ params, busy, run }: ActionProps) {
  const choices = [
    { label: 'Continue', variant: undefined, act: () => completeStepUpAction(params) },
    { label: 'Use a passkey', variant: 'secondary', act: () => passkeyStepUpAction(params) },
    {
      label: 'Use an authenticator code',
      variant: 'secondary',
      act: () => codeStepUpAction(params),
    },
  ] as const;
  return (
    <>
      {choices.map((c) => (
        <Button
          key={c.label}
          {...(c.variant === undefined ? {} : { variant: c.variant })}
          disabled={busy}
          onClick={() => {
            run(c.act);
          }}
        >
          {c.label}
        </Button>
      ))}
    </>
  );
}
