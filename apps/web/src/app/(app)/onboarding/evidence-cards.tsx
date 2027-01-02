/**
 * The resume and fact review cards (T-853 part 3), done on this page. Neither has a button that
 * finishes it: the server ticks the step once the data is there (an import read to the end, a fact
 * of the person's own; every resume fact confirmed or set aside).
 */
import type { ExperienceFact } from '@autopilot/contracts';
import { ActionForm, Button } from '@autopilot/ui';
import Link from 'next/link';
import { TurnOnAi } from '../../../components/turn-on-ai.js';
import { loadBank, loadImport } from '../../../lib/experience-api.js';
import { EXPERIENCE_FAILURE, experienceFailure } from '../../../lib/experience-view.js';
import { importErrorText, isInProgress } from '../../../lib/resume-import-view.js';
import { isId } from '../../../lib/profiles-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import { getSession } from '../../../lib/session.js';
import { onboardingFactAction, onboardingImportAction, onboardingPaceAction } from './actions.js';

type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (typeof v === 'string' ? v : '');

const failure = (code: string) =>
  Object.hasOwn(EXPERIENCE_FAILURE, code) ? experienceFailure(code) : experienceFailure('x');

async function ImportLine({ importId }: { importId: string }) {
  const imp = await loadImport(await serverDeps(), importId);
  if (!imp.ok) return <p role="alert">{experienceFailure(imp.reason)}</p>;
  if (imp.value.status === 'failed')
    return <p role="alert">{importErrorText(imp.value.errorCode)}</p>;
  // Read to the end between two looks: the next look at the page shows the facts.
  if (!isInProgress(imp.value.status))
    return (
      <p role="status">
        Your resume has been read. <Link href="/onboarding#facts">Check the facts we found</Link>
      </p>
    );
  return (
    <>
      <p role="status">Reading your resume. This usually takes under a minute.</p>
      <p>
        <Link href={`/onboarding?import=${importId}&at=${String(Date.now())}#resume`}>
          Check again
        </Link>
      </p>
    </>
  );
}

/** Upload a resume here, or start from one thing you did (T-741). */
export async function ResumeCard({ q }: { q: Query }) {
  const importId = one(q.import);
  const error = one(q.resume);
  const aiAllowed = (await getSession())?.aiAllowed === true;
  return (
    <div id="resume">
      {error === '' ? null : <p role="alert">{failure(error)}</p>}
      {isId(importId) ? <ImportLine importId={importId} /> : null}
      {aiAllowed ? (
        <form action={onboardingImportAction} noValidate>
          <p>
            <label htmlFor="o-resume">Resume (PDF or Word, 4 MB or less)</label>
            <br />
            <input id="o-resume" name="resume" type="file" accept=".pdf,.docx" required />
          </p>
          <Button type="submit">Upload my resume</Button>
        </form>
      ) : (
        <TurnOnAi what="Reading a resume needs AI. You can start without one instead." />
      )}
      <p>
        <Link href="/experience/start">I don&apos;t have one</Link>: start from a project, a club, a
        part-time job or volunteering.
      </p>
    </div>
  );
}

const waiting = (f: ExperienceFact) => f.origin === 'resume' && !f.verified && !f.neverUse;

const FACT_NOTICE: Record<string, string> = {
  verified: 'Confirmed. We may use it now.',
  never: 'Set aside. We will never use it.',
};

/** Each resume fact once: confirm it or set it aside. Wording is changed on Experience. */
export async function FactReviewCard({ q }: { q: Query }) {
  const bank = await loadBank(await serverDeps());
  const code = one(q.facts);
  if (!bank.ok) return <p role="alert">{experienceFailure(bank.reason)}</p>;
  const facts = [...bank.value.items.flatMap((i) => i.facts), ...bank.value.otherFacts];
  const open = facts.filter(waiting);
  return (
    <div id="facts">
      {Object.hasOwn(FACT_NOTICE, code) ? <p role="status">{FACT_NOTICE[code]}</p> : null}
      {code !== '' && !Object.hasOwn(FACT_NOTICE, code) ? (
        <p role="alert">{failure(code)}</p>
      ) : null}
      {open.length === 0 ? (
        <p>
          Nothing here may be used yet. <Link href="/experience">Add one thing you did</Link>, in
          your own words.
        </p>
      ) : (
        <>
          <p role="status">
            {open.length === 1 ? 'One fact waits' : `${String(open.length)} facts wait`} for you.
          </p>
          <ul aria-label="Facts to check">
            {open.map((f) => (
              <li key={f.id}>
                <p>{f.text}</p>
                <form action={onboardingFactAction}>
                  <input type="hidden" name="factId" value={f.id} />
                  <Button
                    type="submit"
                    name="flag"
                    value="verified"
                    aria-label={`This is right: ${f.text.slice(0, 60)}`}
                  >
                    This is right
                  </Button>{' '}
                  <Button
                    type="submit"
                    name="flag"
                    value="neverUse"
                    variant="secondary"
                    aria-label={`Never use: ${f.text.slice(0, 60)}`}
                  >
                    Never use
                  </Button>
                </form>
              </li>
            ))}
          </ul>
          <p>
            Something to fix in the wording? <Link href="/experience">Change it on Experience</Link>
            .
          </p>
        </>
      )}
    </div>
  );
}

/**
 * How applications are prepared (T-853 part 4): two equal choices, saved on the default profile.
 * Automatic sending is not one of them; it needs its own approval and a step-up (T-955).
 */
export function PaceCard() {
  return (
    <div id="pace">
      {(
        [
          ['one_tap', 'We prepare each one, you approve it'],
          ['manual', 'I prepare each one myself'],
        ] as const
      ).map(([value, label]) => (
        <ActionForm
          key={value}
          action={onboardingPaceAction}
          submitLabel={label}
          variant="secondary"
          pendingText="Saving…"
        >
          <input type="hidden" name="autonomy" value={value} />
        </ActionForm>
      ))}
    </div>
  );
}
