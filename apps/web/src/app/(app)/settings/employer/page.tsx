import {
  ANSWER_LABEL,
  matchedText,
  EMPLOYER_FAILURE_TEXT,
  EMPLOYER_HELP,
  EMPLOYER_QUESTION,
  NOT_ASKED_TEXT,
  NO_EMPLOYER_LABEL,
  NO_EMPLOYER_TEXT,
  STEP_UP_INTRO,
  type CurrentEmployerView,
} from '@autopilot/app-client/current-employer';
import { Button, Card, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { StepUpPrompt } from '../../../../components/step-up-prompt.js';
import { loadCurrentEmployer } from '../../../../lib/current-employer-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { requestEmployerCodeAction, saveEmployerAction } from './actions.js';

export const metadata: Metadata = { title: 'Your current employer' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;
const CHOICES = ['never', 'usual', 'left'] as const;

function Choices({ name, current }: { readonly name: string; readonly current?: string }) {
  return (
    <select
      name={name}
      defaultValue={current ?? 'never'}
      aria-label="What to do about this employer"
    >
      {CHOICES.map((c) => (
        <option key={c} value={c}>
          {ANSWER_LABEL[c]}
        </option>
      ))}
    </select>
  );
}

function Rows({
  view,
  returnTo,
}: {
  readonly view: CurrentEmployerView;
  readonly returnTo: string;
}) {
  if (view.none) return <p>{NO_EMPLOYER_TEXT}</p>;
  return (
    <ul>
      {view.employers.map((e, i) => (
        <li key={String(i)}>
          <strong>{e.name}</strong>: {ANSWER_LABEL[e.answer]}
          {e.matchedCompany == null ? null : (
            <>
              <br />
              <span>{matchedText(e.matchedCompany, e.answer)}</span>
            </>
          )}
          <form action={saveEmployerAction}>
            <input type="hidden" name="kind" value="answer" />
            <input type="hidden" name="index" value={String(i)} />
            <input type="hidden" name="returnTo" value={returnTo} />
            <Choices name="answer" current={e.answer} />
            <Button type="submit">Change</Button>
          </form>
          {view.employers.length > 1 ? (
            <form action={saveEmployerAction}>
              <input type="hidden" name="kind" value="remove" />
              <input type="hidden" name="index" value={String(i)} />
              <input type="hidden" name="returnTo" value={returnTo} />
              <Button type="submit">Remove</Button>
            </form>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** The "confirm it is you" prompt for a change that would allow an excluded employer; it carries a position, never a name. */
function Resume({
  change,
  q,
}: {
  readonly change: string;
  readonly q: Record<string, string | string[] | undefined>;
}) {
  const fields = (
    <>
      <input type="hidden" name="kind" value={change} />
      <input type="hidden" name="index" value={one(q.index) ?? ''} />
      <input type="hidden" name="answer" value={one(q.answer) ?? ''} />
    </>
  );
  return (
    <StepUpPrompt
      title="Confirm it is you"
      intro={STEP_UP_INTRO}
      action={change}
      challenge={one(q.challenge)}
      requestCode={requestEmployerCodeAction}
      resume={saveEmployerAction}
      confirmLabel="Save"
      requestFields={fields}
    >
      {fields}
    </StepUpPrompt>
  );
}

export default async function EmployerPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadCurrentEmployer(await serverDeps());
  const error = one(q.error);
  const stepUp = one(q.stepup);
  const asked = one(q.returnTo);
  const returnTo =
    asked === '/settings/sending' || asked === '/onboarding' ? asked : '/settings/employer';
  return (
    <>
      <PageHeader title={EMPLOYER_QUESTION} description={EMPLOYER_HELP} />
      {one(q.saved) === '1' ? <p role="status">Saved.</p> : null}
      {error !== undefined && Object.hasOwn(EMPLOYER_FAILURE_TEXT, error) ? (
        <p role="alert">{EMPLOYER_FAILURE_TEXT[error as keyof typeof EMPLOYER_FAILURE_TEXT]}</p>
      ) : null}
      {res.ok ? (
        <>
          {stepUp === undefined ? null : <Resume change={stepUp} q={q} />}
          <Card>
            {res.value.answered ? (
              <Rows view={res.value} returnTo={returnTo} />
            ) : (
              <p>{NOT_ASKED_TEXT}</p>
            )}
          </Card>
          <Card>
            <h2>
              {res.value.employers.length === 0 ? 'Add your employer' : 'Add another employer'}
            </h2>
            <form action={saveEmployerAction}>
              <input type="hidden" name="kind" value="add" />
              <input type="hidden" name="returnTo" value={returnTo} />
              <label>
                Employer <input name="name" maxLength={120} autoComplete="organization" required />
              </label>
              <Choices name="answer" />
              <Button type="submit">Save</Button>
            </form>
            {res.value.none ? null : (
              <form action={saveEmployerAction}>
                <input type="hidden" name="kind" value="none" />
                <input type="hidden" name="returnTo" value={returnTo} />
                <Button type="submit">{NO_EMPLOYER_LABEL}</Button>
              </form>
            )}
          </Card>
        </>
      ) : (
        <ErrorState
          title="Could not load your answer"
          description={EMPLOYER_FAILURE_TEXT[res.reason]}
        />
      )}
    </>
  );
}
