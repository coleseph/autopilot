import { Button, Card } from '@autopilot/ui';
import type { Metadata } from 'next';
import { optOutAction } from './actions.js';

export const metadata: Metadata = { title: 'Stop emails from Autopilot users' };

const RESULT: Readonly<Record<string, { role: 'status' | 'alert'; text: string }>> = {
  ok: {
    role: 'status',
    text: 'Done. People using Autopilot will not be able to contact this address.',
  },
  invalid: { role: 'alert', text: 'Enter a valid email address.' },
  unavailable: { role: 'alert', text: 'This is unavailable right now. Please try again later.' },
};

export default async function OptOutPage({
  searchParams,
}: {
  searchParams: Promise<{ result?: string }>;
}) {
  const key = (await searchParams).result ?? '';
  const result = Object.hasOwn(RESULT, key) ? RESULT[key] : undefined;
  return (
    <main id="main" className="ap-shell__main">
      <Card>
        <h1>Stop emails from Autopilot users</h1>
        <p>
          Autopilot helps job seekers write a short note to people at companies they are applying
          to. If you do not want to receive these, enter your email address. Nobody using Autopilot
          will be able to contact it again. You do not need an account.
        </p>
        {result ? <p role={result.role}>{result.text}</p> : null}
        <form action={optOutAction}>
          <p>
            <label htmlFor="optout-email">Your email address</label>{' '}
            <input
              id="optout-email"
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="email"
            />
          </p>
          <Button type="submit">Stop emails to this address</Button>
        </form>
      </Card>
    </main>
  );
}
