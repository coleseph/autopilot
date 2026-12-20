import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadAnswers } from '../../../lib/answers-api.js';
import {
  answerRow,
  failureText,
  NOTICE_TEXT,
  sortAnswers,
  type AnswerRow,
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

function Row({ a }: { a: AnswerRow }) {
  const id = `answer-${a.intentKey}`;
  return (
    <li>
      <form action={saveAnswerAction}>
        <input type="hidden" name="intentKey" value={a.intentKey} />
        <p>
          <label htmlFor={id}>{a.label}</label>
        </p>
        <textarea id={id} name="value" required maxLength={2000} rows={3} defaultValue={a.value} />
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
      ) : res.value.length === 0 ? (
        <EmptyState
          title="No saved answers yet"
          description="Answers you save while applying, and ones from the standard pack, appear here."
        />
      ) : (
        <ul>
          {sortAnswers(res.value).map((a) => (
            <Row key={a.intentKey} a={answerRow(a)} />
          ))}
        </ul>
      )}
    </>
  );
}
