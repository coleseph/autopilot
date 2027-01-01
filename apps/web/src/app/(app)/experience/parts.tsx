import type { ExperienceFact, ExperienceItem } from '@autopilot/contracts';
import { Badge, Button } from '@autopilot/ui';
import Link from 'next/link';
import {
  dateRange,
  EVIDENCE_IDEAS,
  factBadges,
  KIND_TEXT,
  monthValue,
} from '../../../lib/experience-view.js';
import { ScreenedForm } from '../../../components/screened-form.js';
import { Field, describedBy } from '../profiles/field.js';
import {
  addFactAction,
  addItemAction,
  deleteFactAction,
  deleteItemAction,
  saveFactAction,
  saveItemAction,
  setFactFlagAction,
} from './actions.js';

export type Errors = Record<string, string>;

function DateFields({
  prefix: p,
  item,
  errors,
}: {
  prefix: string;
  item: ExperienceItem | null;
  errors: Errors;
}) {
  const err = (k: string) => errors[k];
  return (
    <>
      <Field
        id={`${p}start`}
        label="Start"
        hint="Month and year (2021-03) or just a year (2019)."
        error={err('start')}
      >
        <input
          id={`${p}start`}
          name="start"
          placeholder="2021-03"
          defaultValue={monthValue(item?.start ?? null)}
          aria-invalid={err('start') === undefined ? undefined : true}
          aria-describedby={describedBy(`${p}start`, true, err('start'))}
        />
      </Field>
      <Field id={`${p}end`} label="End" hint="Leave blank if it is current." error={err('end')}>
        <input
          id={`${p}end`}
          name="end"
          defaultValue={monthValue(item?.end ?? null)}
          aria-invalid={err('end') === undefined ? undefined : true}
          aria-describedby={describedBy(`${p}end`, true, err('end'))}
        />
      </Field>
    </>
  );
}

/** The item form, for adding (no item) or editing one. `where` ties API errors to this form. */
export function ItemForm({
  item,
  where,
  errors,
}: {
  item: ExperienceItem | null;
  where: string;
  errors: Errors;
}) {
  const p = `${where}-`;
  const err = (k: string) => errors[k];
  return (
    <ScreenedForm action={item === null ? addItemAction : saveItemAction}>
      {item === null ? null : <input type="hidden" name="itemId" value={item.id} />}
      <Field id={`${p}title`} label="Title, degree or project name" error={err('title')}>
        <input
          id={`${p}title`}
          name="title"
          defaultValue={item?.title ?? ''}
          required
          maxLength={200}
          aria-invalid={err('title') === undefined ? undefined : true}
          aria-describedby={describedBy(`${p}title`, false, err('title'))}
        />
      </Field>
      <Field id={`${p}employer`} label="Employer, school or group" error={undefined}>
        <input
          id={`${p}employer`}
          name="employer"
          defaultValue={item?.employer ?? ''}
          maxLength={200}
        />
      </Field>
      <Field id={`${p}kind`} label="Kind" error={undefined}>
        <select id={`${p}kind`} name="kind" defaultValue={item?.kind ?? 'role'}>
          <option value="role">Job</option>
          <option value="education">Education</option>
          <option value="project">Project</option>
          <option value="volunteer">Volunteering or activity</option>
        </select>
      </Field>
      <DateFields prefix={p} item={item} errors={errors} />
      <p>
        <label>
          <input type="checkbox" name="isCurrent" defaultChecked={item?.isCurrent ?? false} /> I
          still do this
        </label>
      </p>
      <Button type="submit">{item === null ? 'Add to my experience' : 'Save changes'}</Button>
    </ScreenedForm>
  );
}

function FlagButton({
  fact,
  flag,
  on,
  label,
}: {
  fact: ExperienceFact;
  flag: 'verified' | 'neverUse';
  on: boolean;
  label: string;
}) {
  return (
    <form action={setFactFlagAction}>
      <input type="hidden" name="factId" value={fact.id} />
      <input type="hidden" name="flag" value={flag} />
      <input type="hidden" name="on" value={on ? '1' : '0'} />
      <Button type="submit" variant="secondary" aria-label={`${label}: ${fact.text.slice(0, 60)}`}>
        {label}
      </Button>
    </form>
  );
}

function FactEditor({ fact, error: err }: { fact: ExperienceFact; error: string | undefined }) {
  return (
    <details open={err !== undefined}>
      <summary>Edit or remove</summary>
      <ScreenedForm action={saveFactAction}>
        <input type="hidden" name="factId" value={fact.id} />
        <Field id={`fact-${fact.id}`} label="Fact" error={err}>
          <textarea
            id={`fact-${fact.id}`}
            name="text"
            rows={2}
            defaultValue={fact.text}
            maxLength={500}
            aria-invalid={err === undefined ? undefined : true}
            aria-describedby={describedBy(`fact-${fact.id}`, false, err)}
          />
        </Field>
        <Button type="submit" variant="secondary">
          Save fact
        </Button>
      </ScreenedForm>
      <form action={deleteFactAction}>
        <input type="hidden" name="factId" value={fact.id} />
        <Button
          type="submit"
          variant="secondary"
          aria-label={`Remove fact: ${fact.text.slice(0, 60)}`}
        >
          Remove fact
        </Button>
      </form>
    </details>
  );
}

export function FactRow({
  fact,
  errors,
  failedAt,
}: {
  fact: ExperienceFact;
  errors: Errors;
  failedAt: string | undefined;
}) {
  const err = failedAt === fact.id ? errors.text : undefined;
  return (
    <li>
      <p>{fact.text}</p>
      <p>
        {factBadges(fact).map((b) => (
          <Badge key={b.label} tone={b.tone}>
            {b.label}
          </Badge>
        ))}
      </p>
      <div>
        <FlagButton
          fact={fact}
          flag="verified"
          on={!fact.verified}
          label={fact.verified ? 'Mark not verified' : 'Verify'}
        />
        <FlagButton
          fact={fact}
          flag="neverUse"
          on={!fact.neverUse}
          label={fact.neverUse ? 'Allow use' : 'Never use'}
        />
        {fact.hasSource ? (
          <Link
            href={`/experience?source=${fact.id}`}
            className="ap-button"
            data-variant="ghost"
            data-size="sm"
            aria-label={`Show source: ${fact.text.slice(0, 60)}`}
          >
            Show source
          </Link>
        ) : null}
      </div>
      <FactEditor fact={fact} error={err} />
    </li>
  );
}

/** Where to look for evidence when there is little or no paid work yet (T-844). All optional. */
export function EvidenceIdeas({ open }: { open: boolean }) {
  return (
    <details open={open}>
      <summary>Not much paid work yet? Here is what counts</summary>
      <p>
        Autopilot uses all of these, and always says what they are. A project is shown as a project,
        never as a job. Add only what you want to share.
      </p>
      <ul aria-label="What counts as experience">
        {EVIDENCE_IDEAS.map((i) => (
          <li key={i.title}>
            <strong>{i.title}:</strong> {i.prompt} Choose &ldquo;{KIND_TEXT[i.kind]}&rdquo;.
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AddFact({
  itemId,
  errors,
  failedAt,
}: {
  itemId: string | null;
  errors: Errors;
  failedAt: string | undefined;
}) {
  const key = `new-fact-${itemId ?? 'other'}`;
  const err = failedAt === key ? errors.text : undefined;
  return (
    <ScreenedForm action={addFactAction}>
      <input type="hidden" name="itemId" value={itemId ?? ''} />
      <Field id={key} label="Add a fact" hint="One thing you did, in a sentence." error={err}>
        <textarea
          id={key}
          name="text"
          rows={2}
          maxLength={500}
          aria-invalid={err === undefined ? undefined : true}
          aria-describedby={describedBy(key, true, err)}
        />
      </Field>
      <Button type="submit" variant="secondary">
        Add fact
      </Button>
    </ScreenedForm>
  );
}

export function ItemCard({
  item,
  errors,
  failedAt,
}: {
  item: ExperienceItem;
  errors: Errors;
  failedAt: string | undefined;
}) {
  const range = dateRange(item);
  return (
    <li>
      <h3>
        {item.title}
        {item.employer === null ? '' : `, ${item.employer}`}
      </h3>
      <p>
        {KIND_TEXT[item.kind] ?? 'Experience'}
        {range === '' ? '' : `, ${range}`}
      </p>
      {item.facts.length === 0 ? (
        <p>No facts yet. Add what you did here, or import a resume.</p>
      ) : (
        <ul aria-label={`Facts for ${item.title}`}>
          {item.facts.map((f) => (
            <FactRow key={f.id} fact={f} errors={errors} failedAt={failedAt} />
          ))}
        </ul>
      )}
      <AddFact itemId={item.id} errors={errors} failedAt={failedAt} />
      <details open={failedAt === item.id}>
        <summary>Edit or remove this entry</summary>
        <ItemForm item={item} where={item.id} errors={failedAt === item.id ? errors : {}} />
        <form action={deleteItemAction}>
          <input type="hidden" name="itemId" value={item.id} />
          <Button type="submit" variant="secondary" aria-label={`Remove entry: ${item.title}`}>
            Remove entry
          </Button>
        </form>
      </details>
    </li>
  );
}
