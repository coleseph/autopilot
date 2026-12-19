import { EmptyState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { NAV_SECTIONS } from '../../lib/nav.js';

export const metadata: Metadata = { title: 'Today' };
const today = NAV_SECTIONS[0];

export default function TodayPage() {
  return (
    <>
      <h1>Today</h1>
      <EmptyState
        title={today?.emptyTitle ?? 'Nothing needs you right now'}
        description={today?.emptyDescription ?? ''}
      />
    </>
  );
}
