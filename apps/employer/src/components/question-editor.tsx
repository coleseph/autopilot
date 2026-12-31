'use client';

/** One question of the application form: its wording, what it may hold, and what we say about it. */
import { Button, Checkbox, Field, Input, Select, Textarea } from '@autopilot/ui';
import type { ReactNode } from 'react';
import { CHOICES, withType, type Question } from '../lib/form-draft.js';
import { TYPE_LABEL, type CustomQuestion, type CustomType } from '../lib/job-copy.js';

export interface QuestionActions {
  readonly change: (q: Question) => void;
  readonly move: (by: -1 | 1) => void;
  readonly remove: () => void;
}

function NumberLimit({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        step="any"
        value={value ?? ''}
        onChange={(e) => {
          onChange(e.target.value === '' ? undefined : e.target.valueAsNumber);
        }}
      />
    </Field>
  );
}

function NumberLimits({ q, change }: { q: CustomQuestion; change: (q: CustomQuestion) => void }) {
  const { min, max, ...rest } = q;
  const set = (low: number | undefined, high: number | undefined) => {
    change({
      ...rest,
      ...(low === undefined ? {} : { min: low }),
      ...(high === undefined ? {} : { max: high }),
    });
  };
  return (
    <div className="ap-cluster">
      <NumberLimit
        label="Lowest answer"
        value={min}
        onChange={(v) => {
          set(v, max);
        }}
      />
      <NumberLimit
        label="Highest answer"
        value={max}
        onChange={(v) => {
          set(min, v);
        }}
      />
    </div>
  );
}

function CustomFields({ q, change }: { q: CustomQuestion; change: (q: CustomQuestion) => void }) {
  return (
    <>
      <Field label="Your question" required>
        <Input
          value={q.label}
          maxLength={300}
          onChange={(e) => {
            change({ ...q, label: e.target.value });
          }}
        />
      </Field>
      <Field label="Help text">
        <Input
          value={q.help ?? ''}
          maxLength={1000}
          onChange={(e) => {
            change({ ...q, help: e.target.value });
          }}
        />
      </Field>
      <Field label="Kind of answer">
        <Select
          value={q.type}
          onChange={(e) => {
            change(withType(q, e.target.value as CustomType));
          }}
        >
          {Object.entries(TYPE_LABEL).map(([type, label]) => (
            <option key={type} value={type}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      {CHOICES.has(q.type) ? (
        <Field label="Choices" hint="One on each line, at least two.">
          <Textarea
            rows={4}
            value={(q.options ?? []).join('\n')}
            onChange={(e) => {
              change({ ...q, options: e.target.value.split('\n') });
            }}
          />
        </Field>
      ) : null}
      {q.type === 'number' ? <NumberLimits q={q} change={change} /> : null}
    </>
  );
}

export function QuestionEditor({
  q,
  place,
  wording,
  actions,
  notes,
}: {
  q: Question;
  /** Where it stands: its number and how many there are. */
  place: { readonly n: number; readonly of: number };
  /** The library's wording, for a library question. */
  wording: string | undefined;
  actions: QuestionActions;
  notes: ReactNode;
}) {
  const name = `question ${String(place.n)}`;
  return (
    <fieldset className="ap-card ap-stack">
      <legend>Question {place.n}</legend>
      {q.kind === 'library' ? (
        <p>{wording ?? 'This question is no longer in our list. Remove it.'}</p>
      ) : (
        <CustomFields q={q} change={actions.change} />
      )}
      {notes}
      <Checkbox
        label="Candidates must answer it"
        checked={q.required}
        onChange={(e) => {
          actions.change({ ...q, required: e.target.checked });
        }}
      />
      <div className="ap-cluster">
        <Button
          variant="secondary"
          aria-label={`Move ${name} up`}
          disabled={place.n === 1}
          onClick={() => {
            actions.move(-1);
          }}
        >
          Up
        </Button>
        <Button
          variant="secondary"
          aria-label={`Move ${name} down`}
          disabled={place.n === place.of}
          onClick={() => {
            actions.move(1);
          }}
        >
          Down
        </Button>
        <Button variant="secondary" aria-label={`Remove ${name}`} onClick={actions.remove}>
          Remove
        </Button>
      </div>
    </fieldset>
  );
}
