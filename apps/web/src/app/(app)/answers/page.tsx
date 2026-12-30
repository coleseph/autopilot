import { Badge, Button, ErrorState, VisuallyHidden } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadAnswers } from '../../../lib/answers-api.js';
import {
  answerRow,
  failureText,
  NOTICE_TEXT,
  sortAnswers,
  unansweredStandard,
  type AnswerRow,
  type StandardQuestion,
} from '../../../lib/answers-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import { saveAnswerAction } from './actions.js';

export const metadata: Metadata = { title: 'Answers' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) return <p role="alert">{failureText(error)}</p>;
  if (notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice))
    return <p role="status">{NOTICE_TEXT[notice]}</p>;
  return null;
}

/** Two choices and no default: an unanswered question starts on the empty option. */
function YesNo({ id, value }: { id: string; value: string }) {
  return (
    <select id={id} name="value" required defaultValue={value}>
      <option value="">Choose an answer</option>
      <option value="yes">Yes</option>
      <option value="no">No</option>
    </select>
  );
}

function StandardRow({ q }: { q: StandardQuestion }) {
  const id = `standard-${q.intentKey}`;
  const hint = q.hint === undefined ? undefined : `${id}-hint`;
  return (
    <li>
      <form action={saveAnswerAction}>
        <input type="hidden" name="intentKey" value={q.intentKey} />
        <p>
          <label htmlFor={id}>{q.label}</label>
        </p>
        {q.type === 'yes_no' ? (
          <YesNo id={id} value="" />
        ) : (
          <input
            id={id}
            name="value"
            type={q.type}
            required
            maxLength={200}
            aria-describedby={hint}
          />
        )}
        {hint === undefined ? null : <p id={hint}>{q.hint}</p>}
        <Button type="submit" variant="secondary">
          Save <VisuallyHidden>{q.label}</VisuallyHidden>
        </Button>
      </form>
    </li>
  );
}

function Standard({ questions }: { questions: readonly StandardQuestion[] }) {
  if (questions.length === 0) return null;
  return (
    <section aria-labelledby="standard-questions">
      <h2 id="standard-questions">Standard questions to answer</h2>
      <p>Most applications ask these. Answer them once and Autopilot fills them in for you.</p>
      <ul>
        {questions.map((q) => (
          <StandardRow key={q.intentKey} q={q} />
        ))}
      </ul>
    </section>
  );
}

function Row({ a }: { a: AnswerRow }) {
  const id = `answer-${a.intentKey}`;
  return (
    <li>
      <form action={saveAnswerAction}>
        <input type="hidden" name="intentKey" value={a.intentKey} />
        <p>
          <label htmlFor={id}>{a.label}</label>
        </p>
        {a.yesNo ? (
          <YesNo id={id} value={a.value} />
        ) : (
          <textarea
            id={id}
            name="value"
            required
            maxLength={2000}
            rows={3}
            defaultValue={a.value}
          />
        )}
        <p>
          <Badge tone="neutral">{a.source}</Badge> {a.confirmed}
        </p>
        <Button type="submit" variant="secondary">
          Save {a.label}
        </Button>
      </form>
    </li>
  );
}

export default async function AnswersPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadAnswers(await serverDeps());
  return (
    <>
      <h1>Answers</h1>
      <p>
        Reusable answers to common application questions. Autopilot uses these as written; edit one
        and every later application uses your new wording.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {!res.ok ? (
        <ErrorState title="Could not load your answers" description={failureText(res.reason)} />
      ) : (
        <>
          <Standard questions={unansweredStandard(res.value)} />
          {res.value.length === 0 ? null : (
            <section aria-labelledby="saved-answers">
              <h2 id="saved-answers">Saved answers</h2>
              <ul>
                {sortAnswers(res.value).map((a) => (
                  <Row key={a.intentKey} a={answerRow(a)} />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
