import { Button, Card } from '@autopilot/ui';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Return to the app' };
export const dynamic = 'force-dynamic';

/**
 * The app's claimed return link for Gmail (T-926). When the phone hands the link to the app, this
 * page never loads. When the browser shows it instead, it offers one link back. It carries no code.
 */
export default function GmailReturnPage() {
  return (
    <Card>
      <h1>Return to the app</h1>
      <p>You are done here. Go back to the Autopilot app to continue.</p>
      <Button asChild>
        <a href="/m/gmail-return?r=done" rel="noreferrer">
          Return to the app
        </a>
      </Button>
    </Card>
  );
}
