import {
  INTRO_KIND_LABEL,
  INTRO_PRACTICE_KEY,
  INTRO_NEEDS_WORDS,
  introRequestText,
} from '@autopilot/app-client/introduce';
import { INTRO_ANSWER_KINDS, INTRO_PROFILE_MAX, type IntroVersionView } from '@autopilot/contracts';
import { ActionForm, Badge, Button, EmptyState, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { TurnOnAi } from '../../../../components/turn-on-ai.js';
import { getIntroduceSource } from '../../../../introduce/source.js';
import { getSession } from '../../../../lib/session.js';
import { startPractice } from '../practice/actions.js';
import { deleteIntro, dismissIntro, editIntro, requestIntro } from './actions.js';
import { IntroTimer } from './intro-timer.js';

export const metadata: Metadata = { title: 'Introduce yourself' };
export const dynamic = 'force-dynamic';

function Version({ v, aiAllowed }: { readonly v: IntroVersionView; readonly aiAllowed: boolean }) {
  return (
    <li data-testid="intro-version">
      <h3>
        {INTRO_KIND_LABEL[v.kind]} <Badge tone="neutral">{v.profileKey}</Badge>{' '}
        {v.edited ? <Badge tone="neutral">Your edit</Badge> : null}
      </h3>
      <p data-testid="intro-text">{v.text}</p>
      <p>{String(v.seconds)} seconds spoken</p>
      <IntroTimer kind={v.kind} />
      {!aiAllowed || INTRO_PRACTICE_KEY[v.kind] === undefined ? null : (
        <form action={startPractice}>
          <input type="hidden" name="questionKey" value={INTRO_PRACTICE_KEY[v.kind]} />
          <input type="hidden" name="mode" value="text" />
          <Button type="submit" variant="secondary">
            Practise with feedback
          </Button>
        </form>
      )}
      <ActionForm action={editIntro} submitLabel="Save my edit" variant="secondary">
        <input type="hidden" name="versionId" value={v.id} />
        <label>
          Edit the words
          <textarea name="text" defaultValue={v.text} rows={5} maxLength={4000} required />
        </label>
      </ActionForm>
      <ActionForm action={deleteIntro} submitLabel="Delete this version" variant="secondary">
        <input type="hidden" name="versionId" value={v.id} />
      </ActionForm>
    </li>
  );
}

function NewAnswer() {
  return (
    <section aria-labelledby="new-h">
      <h2 id="new-h">Write a new one</h2>
      <ActionForm action={requestIntro} submitLabel="Write it">
        <label>
          Which answer
          <select name="kind" defaultValue="intro_30">
            {INTRO_ANSWER_KINDS.map((k) => (
              <option key={k} value={k}>
                {INTRO_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Keep it under this name
          <input name="profileKey" defaultValue="default" maxLength={INTRO_PROFILE_MAX} required />
        </label>
        <label>
          In your own words (needed for{' '}
          {INTRO_NEEDS_WORDS.map((k) => INTRO_KIND_LABEL[k]).join('; ')})
          <textarea name="words0" rows={3} maxLength={600} />
        </label>
      </ActionForm>
    </section>
  );
}

export default async function IntroducePage() {
  const res = await getIntroduceSource().list();
  const aiAllowed = (await getSession())?.aiAllowed === true;
  const back = { href: '/interviews', label: 'Back to interviews' };
  if (!res.ok)
    return (
      <>
        <PageHeader title="Introduce yourself" back={back} />
        <ErrorState
          title="Your introductions are not available right now"
          description="We could not load them. Nothing was changed."
        />
      </>
    );
  const { versions, requests } = res.value;
  const waiting = requests
    .filter((r) => r.status === 'queued' || r.status === 'refused' || r.status === 'failed')
    .slice(0, 3);
  return (
    <>
      <PageHeader
        title="Introduce yourself"
        description="Answers to “tell me about yourself”, a fair table, why this company, why you are leaving, a gap or a change of career. Each line comes from your confirmed experience or your own words. A reason is never written for you."
        back={back}
      />
      {aiAllowed ? <NewAnswer /> : <TurnOnAi what="Writing an answer needs AI." />}
      {waiting.map((r) => (
        <div key={r.id}>
          <p role="status">
            {INTRO_KIND_LABEL[r.kind]}: {introRequestText(r)}
          </p>
          {r.status === 'queued' ? null : (
            <ActionForm action={dismissIntro} submitLabel="Dismiss" variant="secondary">
              <input type="hidden" name="requestId" value={r.id} />
            </ActionForm>
          )}
        </div>
      ))}
      {versions.length === 0 ? (
        <EmptyState
          title="Nothing yet"
          description="Pick an answer above. It takes a minute to write."
        />
      ) : (
        <ul aria-label="Your answers">
          {versions.map((v) => (
            <Version key={v.id} v={v} aiAllowed={aiAllowed} />
          ))}
        </ul>
      )}
    </>
  );
}
