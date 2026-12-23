import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadSelfId } from '../../../../lib/answers-api.js';
import {
  failureText,
  NOTICE_TEXT,
  selfIdRow,
  type SelfIdRow,
} from '../../../../lib/answers-view.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { saveSelfIdAction } from '../actions.js';

export const metadata: Metadata = { title: 'Self-ID' };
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

function Question({ q }: { q: SelfIdRow }) {
  const kind = q.multi ? 'checkbox' : 'radio';
  return (
    <li>
      <Card>
        <form action={saveSelfIdAction}>
          <input type="hidden" name="intentKey" value={q.intentKey} />
          <fieldset>
            <legend>{q.label}</legend>
            <p>{q.explanation}</p>
            {/* No option is ever pre-selected: each answer is chosen again, explicitly. */}
            {q.options.map((o) => (
              <label key={o.id}>
                <input type={kind} name="choice" value={o.id} /> {o.label}
              </label>
            ))}
          </fieldset>
          <p>
            <Badge tone={q.state === 'answered' ? 'success' : 'neutral'}>{q.shown}</Badge>
            {q.required ? ' Required to apply.' : ' Optional.'}
          </p>
          <Button type="submit" variant="secondary">
            {q.state === 'answered' ? 'Change my answer' : 'Save my answer'}
          </Button>
        </form>
        {q.state === 'answered' ? (
          <p>
            <Link
              className="ap-link-target"
              prefetch={false}
              href={`/answers/self-id/${q.intentKey}`}
            >
              Show my saved choice for {q.label}
            </Link>
          </p>
        ) : null}
      </Card>
    </li>
  );
}

export default async function SelfIdPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadSelfId(await serverDeps());
  return (
    <>
      <h1>Self-ID</h1>
      <p>
        Voluntary questions some employers ask for equal-opportunity reporting. Your answers are
        stored encrypted, are never sent to a model, and are only filled in when a form asks. You
        choose every answer yourself: there is no default, and &ldquo;Decline to answer&rdquo; is
        always an option. A saved answer is shown as dots; showing it needs a quick check that it is
        you.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {!res.ok ? (
        <ErrorState title="Could not load these questions" description={failureText(res.reason)} />
      ) : res.value.questions.length === 0 ? (
        <EmptyState title="No questions right now" description="Nothing is asked of you here." />
      ) : (
        <>
          <p role="status">
            {res.value.complete
              ? 'Every required question has your answer.'
              : 'Some required questions still need your answer.'}
          </p>
          <ul>
            {res.value.questions.map((x) => (
              <Question key={x.intentKey} q={selfIdRow(x)} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
