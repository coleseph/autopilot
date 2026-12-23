import { Button, Card } from '@autopilot/ui';
import type { Metadata } from 'next';
import { KIND_LABEL, kindFromQuery, TOKEN_PATTERN } from '../../../lib/notify-api.js';
import { unsubscribeAction } from './actions.js';

// The token is in the URL: never send it on as a referrer, and keep the page out of search.
export const metadata: Metadata = {
  title: 'Unsubscribe from Autopilot emails',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
};

const RESULT: Readonly<Record<string, { role: 'status' | 'alert'; text: string }>> = {
  ok: { role: 'status', text: 'Done. You will not get these emails from Autopilot.' },
  invalid: { role: 'alert', text: 'This link is not valid.' },
  unavailable: { role: 'alert', text: 'This is unavailable right now. Please try again later.' },
};

/** Renders a confirm form and never acts on a GET: only the POST button unsubscribes. */
export default async function UnsubscribePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ k?: string; result?: string }>;
}) {
  const { token } = await params;
  const query = await searchParams;
  const kind = kindFromQuery(query.k);
  const valid = TOKEN_PATTERN.test(token);
  const key = query.result ?? '';
  const result = Object.hasOwn(RESULT, key) ? RESULT[key] : undefined;
  const label = kind === 'all' ? 'all emails' : `${KIND_LABEL[kind]} emails`;
  return (
    <main id="main" className="ap-shell__main">
      <Card>
        <h1>Unsubscribe from Autopilot emails</h1>
        {!valid ? (
          <p role="alert">This link is not valid.</p>
        ) : (
          <>
            {result ? <p role={result.role}>{result.text}</p> : null}
            {result?.role === 'status' ? null : (
              <form action={unsubscribeAction}>
                <input type="hidden" name="token" value={token} />
                <input type="hidden" name="k" value={kind} />
                <p>Stop {label} from Autopilot? You can turn them back on in Settings.</p>
                <Button type="submit">Unsubscribe</Button>
              </form>
            )}
          </>
        )}
      </Card>
    </main>
  );
}
