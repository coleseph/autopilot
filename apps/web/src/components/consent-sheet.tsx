import { Card } from '@autopilot/ui';
import { loadAiConsent } from '../lib/ai-consent-api.js';
import { getSession } from '../lib/session.js';
import { serverDeps } from '../lib/server-api.js';
import { ConsentNotice } from './consent-notice.js';
import { ConsentChoice, Disclosure } from './ai-consent.js';

/**
 * The sign-in sheet (T-924 D6): shown on the home screen until the person has answered the current
 * disclosure, for accounts that existed before the question and after the wording changes. A Not
 * now at this version is an answer, so it does not come back until the version moves.
 */
export async function ConsentSheet({
  searchParams,
}: {
  readonly searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const consent = (await searchParams)?.consent;
  const session = await getSession();
  // After an answer the sheet is gone, so the result is shown here on its own.
  if (session === null || !session.aiAsk) return <ConsentNotice code={consent} />;
  const res = await loadAiConsent(await serverDeps());
  if (!res.ok) return null;
  return (
    <section aria-labelledby="consent-sheet-heading">
      <ConsentNotice code={consent} />
      <Card>
        <h2 id="consent-sheet-heading">Choose how AI is used</h2>
        <p>
          Drafts, matching and interview prep use AI providers. Allowing and not now are equal
          choices, and you can change your mind any time in Settings.
        </p>
        <Disclosure view={res.value} />
        <ConsentChoice view={res.value} returnTo="/" />
      </Card>
    </section>
  );
}
