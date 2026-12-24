import type { Metadata } from 'next';
import { HandoffEntry } from '../handoff-client.js';

export const metadata: Metadata = { title: 'Connect the Autopilot app' };
export const dynamic = 'force-dynamic';

/** Opened by the app with its request in the fragment: sign in, name the phone, issue the code. */
export default function PairPhonePage() {
  return <HandoffEntry kind="pair" />;
}
