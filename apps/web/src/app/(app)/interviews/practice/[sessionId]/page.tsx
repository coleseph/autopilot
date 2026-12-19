import type { PracticeSessionView } from '@autopilot/contracts';
import { Badge, Button, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  DIMENSION_LABEL,
  ERROR,
  FAILURE,
  PRACTICE_TEXT_MAX,
  PRACTICE_TEXT_MIN_WORDS,
  highlight,
} from '../../../../../lib/practice-view.js';
import { getPracticeSource } from '../../../../../practice/source.js';
import { VoiceRecorder } from '../../../../../components/voice-recorder.js';
import { answerPractice, deletePractice, startPractice, typeInstead } from '../actions.js';

export const metadata: Metadata = { title: 'Practice answer' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly params: Promise<{ sessionId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ScoreCard({ s }: { s: NonNullable<PracticeSessionView['score']> }) {
  const rows = Object.entries(s.dimensions).filter(
    (e): e is [string, number] => e[1] !== null && Object.hasOwn(DIMENSION_LABEL, e[0]),
  );
  return (
    <section aria-labelledby="score-h">
      <h2 id="score-h">Your feedback</h2>
      <p>
        Overall <strong>{s.overall}</strong> out of 100
        {s.modelScored ? '' : ' (measured from length, pace and filler words only)'}.
      </p>
      <ul aria-label="Scores by area">
        {rows.map(([k, v]) => (
          <li key={k}>
            {DIMENSION_LABEL[k]}: {v} out of 100
          </li>
        ))}
      </ul>
      {s.tips.length === 0 ? null : (
        <>
          <h3>What to work on</h3>
          <ul>
            {s.tips.map((t) => (
              <li key={`${t.dimension}-${t.text}`}>{t.text}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export default async function PracticeSessionPage({ params, searchParams }: Props) {
  const { sessionId } = await params;
  if (!ID.test(sessionId)) notFound();
  const q = await searchParams;
  const error = typeof q.error === 'string' ? q.error : undefined;
  const res = await getPracticeSource().get(sessionId);
  if (!res.ok) {
    if (res.reason === 'not_found') notFound();
    return (
      <>
        <h1>Practice answer</h1>
        <ErrorState
          title="Practice is not available right now"
          description="We could not load this practice session. Nothing was changed."
        />
      </>
    );
  }
  const s = res.value;
  return (
    <>
      <h1>Practice answer</h1>
      <p>
        <Link className="ap-link-target" href="/interviews/practice">
          All practice questions
        </Link>
      </p>
      <h2>{s.questionText}</h2>
      {error !== undefined ? (
        <p role="alert">
          {Object.hasOwn(ERROR, error) ? ERROR[error as keyof typeof ERROR] : ERROR.unavailable}
        </p>
      ) : null}
      {s.status === 'awaiting_answer' && s.mode === 'voice' ? (
        <>
          <VoiceRecorder sessionId={s.id} />
          <form action={typeInstead}>
            <input type="hidden" name="sessionId" value={s.id} />
            <Button type="submit" variant="secondary">
              Type instead
            </Button>
          </form>
        </>
      ) : null}
      {s.status === 'awaiting_answer' && s.mode === 'text' ? (
        <form action={answerPractice}>
          <input type="hidden" name="sessionId" value={s.id} />
          <label htmlFor="answer">Your answer</label>
          <p id="answer-help">
            Aim for a specific story: the situation, what you did and what changed. At least{' '}
            {PRACTICE_TEXT_MIN_WORDS} words.
          </p>
          <textarea
            id="answer"
            name="text"
            className="ap-textarea"
            required
            maxLength={PRACTICE_TEXT_MAX}
            aria-describedby="answer-help"
          />
          <Button type="submit">Get feedback</Button>
        </form>
      ) : null}
      {s.status === 'transcribing' || s.status === 'scoring' ? (
        <p role="status">
          Scoring your answer. <Link href={`/interviews/practice/${s.id}`}>Refresh</Link> in a few
          seconds.
        </p>
      ) : null}
      {s.status === 'failed' ? (
        <>
          <p role="alert">
            {s.failure !== null && Object.hasOwn(FAILURE, s.failure)
              ? FAILURE[s.failure]
              : FAILURE.score_unavailable}
          </p>
          <form action={startPractice}>
            <input type="hidden" name="questionKey" value={s.questionKey} />
            <Button type="submit" variant="secondary">
              Try this question again
            </Button>
          </form>
        </>
      ) : null}
      {s.status === 'done' && s.transcript !== null ? (
        <>
          <section aria-labelledby="answer-h">
            <h2 id="answer-h">What you said</h2>
            <p data-testid="transcript">
              {highlight(s.transcript, s.score?.worked.map((w) => w.quote) ?? []).map((span, i) =>
                span.quoted ? (
                  <mark key={i} className="ap-mark">
                    {span.text}
                  </mark>
                ) : (
                  <span key={i}>{span.text}</span>
                ),
              )}
            </p>
            {s.score !== null && s.score.worked.length > 0 ? (
              <p>
                <Badge tone="neutral">Highlighted</Badge> lines worked well.
              </p>
            ) : null}
          </section>
          {s.score === null ? null : <ScoreCard s={s.score} />}
        </>
      ) : null}
      <form action={deletePractice}>
        <input type="hidden" name="sessionId" value={s.id} />
        <Button type="submit" variant="secondary">
          Delete this practice
        </Button>
      </form>
    </>
  );
}
