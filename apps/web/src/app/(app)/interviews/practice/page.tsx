import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ERROR, NOTICE, REASON_LABEL } from '../../../../lib/practice-view.js';
import { getPracticeSource } from '../../../../practice/source.js';
import { setVoiceConsent, startPractice } from './actions.js';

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
  const source = getPracticeSource();
  const res = await source.queue();
  const voiceRes = await source.voiceStatus();
  const voice = voiceRes.ok && voiceRes.value.available ? voiceRes.value : null;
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
      {voice === null ? (
        <p>
          Voice practice is not switched on yet. Typing works the same way and stays available
          afterwards.
        </p>
      ) : voice.consented ? (
        <section aria-labelledby="voice-h">
          <h2 id="voice-h">Voice practice is on</h2>
          <p>
            You have about {Math.floor(voice.secondsLeft / 60)} minutes of spoken practice left this
            month. Typing is always available.
          </p>
          <form action={setVoiceConsent}>
            <input type="hidden" name="granted" value="no" />
            <Button type="submit" variant="secondary">
              Switch voice practice off
            </Button>
          </form>
        </section>
      ) : (
        <section aria-labelledby="voice-h">
          <h2 id="voice-h">Practice out loud</h2>
          <p>
            If you turn this on, you can speak your answer. Your recording is sent to Amazon
            Transcribe to turn it into text, then deleted. Recordings are deleted after
            transcription, within 24 hours; we keep only the text. The microphone is never opened
            until you press record, and you can type instead at any time.
          </p>
          <form action={setVoiceConsent}>
            <input type="hidden" name="granted" value="yes" />
            <Button type="submit">Allow voice practice</Button>
          </form>
        </section>
      )}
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
              {voice?.consented === true && voice.secondsLeft > 0 ? (
                <form action={startPractice}>
                  <input type="hidden" name="questionKey" value={item.questionKey} />
                  <input type="hidden" name="mode" value="voice" />
                  <Button type="submit" variant="secondary">
                    Answer out loud
                  </Button>
                </form>
              ) : null}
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
