import { Button, Card } from '@autopilot/ui';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Sign in' };

const NOTICES: Readonly<Record<string, string>> = {
  link_pending: 'Confirm or decline linking your Google account before continuing.',
  unavailable: 'Sign-in is unavailable right now. Try again in a minute.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const notice = NOTICES[(await searchParams).reason ?? ''];
  return (
    <main id="main" className="ap-shell__main">
      <Card>
        <h1>Sign in to Autopilot</h1>
        <p>Sign in to see your jobs, applications and inbox.</p>
        {notice ? <p role="status">{notice}</p> : null}
        <Button asChild>
          <a href="/auth/login">Continue</a>
        </Button>
      </Card>
    </main>
  );
}
