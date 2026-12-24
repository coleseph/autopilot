import type { Metadata } from 'next';
import { HandoffEntry } from '../handoff-client.js';

export const metadata: Metadata = { title: 'Confirm it is you' };
export const dynamic = 'force-dynamic';

/** Opened by the app with the API's ticket in the fragment: confirm it is you, then return. */
export default function PhoneStepUpPage() {
  return <HandoffEntry kind="step-up" />;
}
