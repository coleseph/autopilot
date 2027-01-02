'use client';

import { Button } from '@autopilot/ui';
import { useActionState } from 'react';
import type { ExperienceNote } from '@autopilot/contracts';
import {
  KIND_HEADINGS,
  NOTE_LABELS,
  NOTE_LEAVE_OUT,
  confirmDefaults,
  type ConfirmDefaults,
} from '@autopilot/app-client/experience';
import { NOTE_IDLE, type NoteFormState } from '../../../../lib/experience-notes-view.js';
import { answerNoteAction, confirmNoteAction, startNoteAction } from './actions.js';

function Problem({ state }: { state: NoteFormState }) {
  return (
    <div aria-live="polite">{state.error === null ? null : <p role="alert">{state.error}</p>}</div>
  );
}

/** What have you done: the label chips and the box. A refused press keeps the words (memory only). */
export function StartForm() {
  const [state, action, pending] = useActionState(startNoteAction, NOTE_IDLE);
  return (
    <form action={action}>
      <fieldset>
        <legend>What was it?</legend>
        {NOTE_LABELS.map((l, i) => (
          <label key={l.value}>
            <input
              type="radio"
              name="label"
              value={l.value}
              defaultChecked={(state.values['label'] ?? 'class_project') === l.value || undefined}
              required={i === 0}
            />{' '}
            {l.text}{' '}
          </label>
        ))}
      </fieldset>
      <p>
        <label htmlFor="note-text">
          In a sentence or two, what did you do and what came of it?
        </label>
        <br />
        <textarea
          id="note-text"
          name="text"
          rows={5}
          maxLength={1500}
          required
          defaultValue={state.values['text'] ?? ''}
          aria-describedby="note-leave-out"
        />
      </p>
      <p id="note-leave-out">{NOTE_LEAVE_OUT}</p>
      <Problem state={state} />
      <Button type="submit" disabled={pending}>
        {pending ? 'Adding…' : 'Add this'}
      </Button>
    </form>
  );
}

/** The one question, worded by code. "I'd rather not say" goes on with what there is. */
export function AnswerForm({ note }: { note: ExperienceNote }) {
  const [state, action, pending] = useActionState(answerNoteAction, NOTE_IDLE);
  return (
    <form action={action}>
      <input type="hidden" name="noteId" value={note.id} />
      <p>
        <label htmlFor="note-answer">{note.question}</label>
        <br />
        <textarea
          id="note-answer"
          name="text"
          rows={3}
          maxLength={400}
          defaultValue={state.values['text'] ?? ''}
        />
      </p>
      <Problem state={state} />
      <Button type="submit" disabled={pending}>
        {pending ? 'Reading…' : 'Answer'}
      </Button>{' '}
      <Button
        type="submit"
        name="skip"
        value="1"
        variant="secondary"
        disabled={pending}
        formNoValidate
      >
        I would rather not say
      </Button>
    </form>
  );
}

const field = (state: NoteFormState, key: string, fallback: string): string =>
  state.values[key] ?? fallback;

function EntryFields({ state, d }: { state: NoteFormState; d: ConfirmDefaults }) {
  return (
    <>
      <p>
        <label htmlFor="c-title">What it was called</label>
        <br />
        <input
          id="c-title"
          name="title"
          required
          maxLength={200}
          defaultValue={field(state, 'title', d.title)}
        />
      </p>
      <p>
        <label htmlFor="c-org">Where, or with whom (you may leave this empty)</label>
        <br />
        <input
          id="c-org"
          name="organisation"
          maxLength={200}
          defaultValue={field(state, 'organisation', d.organisation)}
        />
      </p>
      <p>
        <label htmlFor="c-start">Start</label>{' '}
        <input
          id="c-start"
          name="start"
          placeholder="2025-06"
          defaultValue={field(state, 'start', d.start)}
        />{' '}
        <label htmlFor="c-end">End</label>{' '}
        <input
          id="c-end"
          name="end"
          placeholder="2025-08"
          defaultValue={field(state, 'end', d.end)}
        />
        {d.start === '' ? <span> You have not said when.</span> : null}
      </p>
      <p>
        <label>
          <input type="checkbox" name="isCurrent" defaultChecked={d.isCurrent || undefined} /> I
          still do this
        </label>
      </p>
      <p>
        <label htmlFor="c-kind">Shown under</label>{' '}
        <select id="c-kind" name="kind" defaultValue={field(state, 'kind', d.kind)}>
          {KIND_HEADINGS.map((h) => (
            <option key={h.value} value={h.value}>
              {h.text}
            </option>
          ))}
        </select>
      </p>
    </>
  );
}

function LineFields({ state, d }: { state: NoteFormState; d: ConfirmDefaults }) {
  return (
    <>
      <h3>Here is what I will write from</h3>
      <ul>
        {d.lines.map((l, i) => (
          <li key={l.ref}>
            <input type="hidden" name={`ref-${String(i)}`} value={l.ref} />
            <label htmlFor={`c-line-${String(i)}`}>
              Line {String(i + 1)}. Empty it to remove it.
            </label>
            <br />
            <textarea
              id={`c-line-${String(i)}`}
              name={`line-${String(i)}`}
              rows={2}
              maxLength={500}
              defaultValue={field(state, `line-${String(i)}`, l.text)}
            />
          </li>
        ))}
      </ul>
      <p>
        <label htmlFor="c-new">Add a line of your own (optional)</label>
        <br />
        <textarea
          id="c-new"
          name="line-new"
          rows={2}
          maxLength={500}
          defaultValue={field(state, 'line-new', '')}
        />
      </p>
    </>
  );
}

/** "Here is what I will write from": every line may be changed or removed before it is saved. */
export function ConfirmForm({ note }: { note: ExperienceNote }) {
  const [state, action, pending] = useActionState(confirmNoteAction, NOTE_IDLE);
  const d = confirmDefaults(note);
  return (
    <form action={action}>
      <input type="hidden" name="noteId" value={note.id} />
      <input type="hidden" name="round" value={note.round} />
      <EntryFields state={state} d={d} />
      <LineFields state={state} d={d} />
      {state.askAboutWork ? (
        <>
          <p role="alert">{state.error}</p>
          <Button type="submit" name="aboutWork" value="1" disabled={pending}>
            Yes, it is about my work
          </Button>{' '}
          <span>If not, change the words above and press &ldquo;These are right&rdquo; again.</span>
        </>
      ) : (
        <Problem state={state} />
      )}
      <p>
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'These are right'}
        </Button>
      </p>
    </form>
  );
}
