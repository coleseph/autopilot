import { Button, EmptyState } from '@autopilot/ui';
import Link from 'next/link';

export default function NotFound() {
  return (
    <main id="main">
      <EmptyState
        title="Page not found"
        description="That page does not exist or has moved."
        action={
          <Button asChild>
            <Link href="/">Back to Today</Link>
          </Button>
        }
      />
    </main>
  );
}
