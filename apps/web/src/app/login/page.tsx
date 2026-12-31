import { Button, Card, Input } from '@autopilot/ui';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Sign in' };

const NOTICES: Readonly<Record<string, string>> = {
  link_pending: 'Confirm or decline linking your Google account before continuing.',
  unavailable: 'Sign-in is unavailable right now. Try again in a minute.',
  invite: 'Autopilot is invite-only for now. Enter a working invite code to create an account.',
  invite_ready: 'Your code is in. Continue to create your account.',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ reason?: string }>;
}) {
  const reason = (await searchParams).reason ?? '';
  const notice = NOTICES[reason];
  return (
    <main id="main" className="ap-shell__main">
      <Card>
        <h1>Sign in to Autopilot</h1>
        <p>Sign in to see your jobs, applications and inbox.</p>
        {notice ? <p role="status">{notice}</p> : null}
        <Button asChild>
          <a href="/auth/login">Continue</a>
        </Button>
        <details open={reason === 'invite'}>
          <summary>New here with an invite code?</summary>
          <form method="post" action="/auth/invite">
            <label>
              Invite code{' '}
              <Input name="code" required maxLength={64} autoComplete="off" spellCheck={false} />
            </label>
            <Button type="submit">Create my account</Button>
          </form>
        </details>
      </Card>
    </main>
  );
}
