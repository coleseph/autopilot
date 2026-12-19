import type { ReactNode } from 'react';
import { Shell } from '../../components/shell.js';
import { requireSession } from '../../lib/session.js';

export default async function AppLayout({ children }: { children: ReactNode }) {
  await requireSession();
  return <Shell>{children}</Shell>;
}
