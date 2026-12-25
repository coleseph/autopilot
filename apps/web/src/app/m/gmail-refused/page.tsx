import { Card } from '@autopilot/ui';
import type { Metadata } from 'next';

export const metadata: Metadata = { title: 'Link not started here' };
export const dynamic = 'force-dynamic';

/** The one answer for every refused Gmail connect leg (T-926 D2): it says nothing about why. */
export default function GmailRefusedPage() {
  return (
    <Card>
      <h1>This link was not started here</h1>
      <p>Go back to the Autopilot app on your phone and start connecting Gmail again.</p>
    </Card>
  );
}
