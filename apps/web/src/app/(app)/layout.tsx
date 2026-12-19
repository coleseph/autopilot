import type { ReactNode } from 'react';
import { Shell } from '../../components/shell.js';
import { requireSession } from '../../lib/session.js';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  return <Shell session={session}>{children}</Shell>;
}
