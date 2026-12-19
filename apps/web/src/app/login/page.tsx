import { Button, Card } from '@autopilot/ui';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Sign in' };

export default function LoginPage() {
  return (
    <main id="main" className="ap-shell__main">
      <Card>
        <h1>Sign in to Autopilot</h1>
        <p>Sign in to see your jobs, applications and inbox.</p>
        <Button asChild>
          <a href="/auth/login">Continue</a>
        </Button>
      </Card>
    </main>
  );
}
