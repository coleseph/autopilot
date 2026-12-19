import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ERROR, NOTICE, REASON_LABEL } from '../../../../lib/practice-view.js';
import { getPracticeSource } from '../../../../practice/source.js';
import { startPractice } from './actions.js';

export const metadata: Metadata = { title: 'Practice interviews' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

export default async function PracticePage({ searchParams }: Props) {
  const q = await searchParams;
  const error = one(q.error);
  const notice = one(q.notice);
  const res = await getPracticeSource().queue();
  if (!res.ok)
    return (
      <>
        <h1>Practice interviews</h1>
        <ErrorState
          title="Practice is not available right now"
          description="We could not load your practice questions. Nothing was changed."
        />
      </>
    );
  return (
    <>
      <h1>Practice interviews</h1>
      <p>
        Pick a question and type your answer. You get feedback on structure, detail and results,
        with the lines that worked quoted back to you. Nothing you write here is shared.
      </p>
      <p>
        Voice practice is not switched on yet. Typing works the same way and stays available
        afterwards.
      </p>
      {error !== undefined ? (
        <p role="alert">
          {Object.hasOwn(ERROR, error) ? ERROR[error as keyof typeof ERROR] : ERROR.unavailable}
        </p>
      ) : notice !== undefined && Object.hasOwn(NOTICE, notice) ? (
        <p role="status">{NOTICE[notice]}</p>
      ) : null}
      {res.value.length === 0 ? (
        <EmptyState
          title="No questions yet"
          description="Questions from your interview prep pack and the common ones show up here."
        />
      ) : (
        <ul aria-label="Practice questions">
          {res.value.map((item) => (
            <li key={item.questionKey}>
              <p>{item.questionText}</p>
              <p>
                <Badge tone={item.reason === 'due' ? 'attention' : 'neutral'}>
                  {REASON_LABEL[item.reason]}
                </Badge>
              </p>
              <form action={startPractice}>
                <input type="hidden" name="questionKey" value={item.questionKey} />
                <Button type="submit" variant="secondary">
                  Practice this question
                </Button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <p>
        <Link className="ap-link-target" href="/interviews">
          Back to interviews
        </Link>
      </p>
    </>
  );
}
