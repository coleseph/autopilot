'use client';

import { Button, Card, VisuallyHidden } from '@autopilot/ui';
import { useActionState } from 'react';
import type { ChatState } from '../lib/start-chat.js';

/** Words the page shows that are not sentences of the chat. Passed in, so this file imports no client library. */
export interface StartCopyProps {
  readonly heading: string;
  readonly hint: string;
  readonly examples: readonly string[];
  readonly send: string;
  readonly skip: string;
  readonly clear: string;
  readonly formInstead: string;
  readonly panelHeading: string;
  readonly panelEmpty: string;
  readonly remove: string;
  readonly save: string;
  readonly saveHint: string;
  readonly jobsHeading: string;
  readonly unavailable: string;
  readonly busy: string;
  readonly payBase: string;
  readonly payTotal: string;
}

interface Props {
  readonly initial: ChatState;
  readonly copy: StartCopyProps;
  /** The line under the box: software, and which AI reads the message (D-31). */
  readonly notice: string;
  readonly saveHref: string;
  readonly act: (prev: ChatState, form: FormData) => Promise<ChatState>;
}

const json = (v: unknown): string => JSON.stringify(v);

function Question({ state, copy }: { state: ChatState; copy: StartCopyProps }) {
  const next = state.answer.next;
  if (next?.is !== 'ask') return null;
  return (
    <>
      {next.questions.map((q) => (
        <fieldset key={q.fact}>
          <legend>{q.line.text}</legend>
          {q.answers.map((a) => (
            <Button key={a.label} type="submit" name="tap" value={json({ [q.fact]: a.value })}>
              {a.label}
            </Button>
          ))}
          <Button type="submit" name="skip" value={q.fact}>
            {copy.skip}
          </Button>
        </fieldset>
      ))}
    </>
  );
}

function Choice({ state }: { state: ChatState }) {
  const choice = state.answer.choice;
  if (choice === null) return null;
  const modes = state.answer.state.facts.where?.value.modes ?? ['onsite'];
  return (
    <fieldset>
      <legend>{choice.name}</legend>
      {choice.options.map((o) => (
        <Button
          key={o.id}
          type="submit"
          name="tap"
          value={json(
            choice.fact === 'titles'
              ? { titles: [o.id] }
              : { where: { modes, places: [{ placeId: o.id, radiusKm: 50 }], states: [] } },
          )}
        >
          {o.name}
        </Button>
      ))}
    </fieldset>
  );
}

function Widening({ state }: { state: ChatState }) {
  const next = state.answer.next;
  if (next?.is !== 'widen') return null;
  return (
    <p>
      <Button type="submit" name="tap" value={json(next.set)}>
        {next.line.text}
      </Button>
      <Button type="submit" name="decline" value={next.offer.kind}>
        No thanks
      </Button>
    </p>
  );
}

function PayQuestion({ state, copy }: { state: ChatState; copy: StartCopyProps }) {
  const pay = state.answer.payCheck;
  if (pay === null) return null;
  return (
    <p>
      <Button type="submit" name="payBasis" value={json({ pay, basis: 'base' })}>
        {copy.payBase}
      </Button>
      <Button type="submit" name="payBasis" value={json({ pay, basis: 'total' })}>
        {copy.payTotal}
      </Button>
    </p>
  );
}

function Panel({ state, copy }: { state: ChatState; copy: StartCopyProps }) {
  const lines = state.answer.panel;
  return (
    <aside aria-labelledby="start-panel">
      <h2 id="start-panel">{copy.panelHeading}</h2>
      {lines.length === 0 ? (
        <p>{copy.panelEmpty}</p>
      ) : (
        <ul>
          {lines.map((l) => (
            <li key={l.fact}>
              <strong>{l.label}:</strong> {l.text}{' '}
              <Button type="submit" name="remove" value={l.fact}>
                {copy.remove}
                <VisuallyHidden> {l.label}</VisuallyHidden>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}

function Jobs({ state, copy }: { state: ChatState; copy: StartCopyProps }) {
  if (state.view.cards.length === 0) return null;
  return (
    <section aria-labelledby="start-jobs">
      <h2 id="start-jobs">{copy.jobsHeading}</h2>
      <ul>
        {state.view.cards.map((c) => (
          <li key={c.id}>
            <strong>{c.title}</strong>, {c.company}. {c.place}. {c.pay}.
            {c.posted === null ? null : ` ${c.posted}.`}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Composer({
  copy,
  notice,
  pending,
  empty,
}: {
  copy: StartCopyProps;
  notice: string;
  pending: boolean;
  empty: boolean;
}) {
  return (
    <>
      <label>
        <VisuallyHidden>{copy.heading}</VisuallyHidden>
        <textarea name="text" rows={3} maxLength={2000} placeholder={copy.examples[0]} />
      </label>
      <Button type="submit" name="intent" value="message" disabled={pending}>
        {copy.send}
      </Button>
      <p id="start-notice">{notice}</p>
      {empty ? (
        <p>
          {copy.examples.map((e) => (
            <Button key={e} type="submit" name="example" value={e}>
              {e}
            </Button>
          ))}
        </p>
      ) : null}
    </>
  );
}

function PlainForm({ copy }: { copy: StartCopyProps }) {
  return (
    <details>
      <summary>{copy.formInstead}</summary>
      <label>
        Work <input name="plainWork" maxLength={120} />
      </label>
      <label>
        Place <input name="plainPlace" maxLength={120} />
      </label>
      <label>
        Lowest base pay <input name="plainPay" maxLength={30} />
      </label>
      <Button type="submit" name="intent" value="message">
        {copy.send}
      </Button>
    </details>
  );
}

function SaveCard({
  state,
  copy,
  saveHref,
}: {
  state: ChatState;
  copy: StartCopyProps;
  saveHref: string;
}) {
  return state.view.canSave ? (
    <Card>
      <p>{copy.saveHint}</p>
      <Button asChild>
        <a href={saveHref}>{copy.save}</a>
      </Button>
    </Card>
  ) : null;
}

function Transcript({ turns }: { turns: ChatState['turns'] }) {
  return (
    <section id="latest" aria-label="Conversation" role="log" aria-live="polite" tabIndex={-1}>
      {turns.map((t, i) => (
        <p key={`${String(i)}-${t.who}`}>
          <VisuallyHidden>{t.who === 'you' ? 'You said: ' : 'Autopilot: '}</VisuallyHidden>
          {t.who === 'you' ? <em>{t.text}</em> : t.text}
        </p>
      ))}
    </section>
  );
}

const failureText = (state: ChatState, copy: StartCopyProps): string | null =>
  state.failure === null ? null : state.failure === 'busy' ? copy.busy : copy.unavailable;

export function StartChat({ initial, copy, notice, saveHref, act }: Props) {
  const [state, formAction, pending] = useActionState(act, initial);
  const failure = failureText(state, copy);
  return (
    <main id="main" className="ap-shell__main">
      <h1>{copy.heading}</h1>
      <p>{copy.hint}</p>
      <form action={formAction} aria-busy={pending}>
        <input type="hidden" name="shown" value={state.view.shownFits ?? ''} />
        <Composer
          copy={copy}
          notice={notice}
          pending={pending}
          empty={state.answer.state.facts.titles === undefined}
        />
        <Transcript turns={state.turns} />
        {failure === null ? null : <p role="alert">{failure}</p>}
        {state.view.fits === null ? null : (
          <Card>
            <p aria-label="Jobs that fit">{state.view.fits}</p>
          </Card>
        )}
        <Choice state={state} />
        <PayQuestion state={state} copy={copy} />
        <Question state={state} copy={copy} />
        <Widening state={state} />
        <Jobs state={state} copy={copy} />
        <Panel state={state} copy={copy} />
        <PlainForm copy={copy} />
        <SaveCard state={state} copy={copy} saveHref={saveHref} />
        <Button type="submit" name="intent" value="clear">
          {copy.clear}
        </Button>
      </form>
    </main>
  );
}
