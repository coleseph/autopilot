import type { Metadata } from 'next';
import { ReturnToApp } from './return-client.js';

export const metadata: Metadata = { title: 'Return to the app' };
export const dynamic = 'force-dynamic';

/**
 * The app's claimed return link. When the phone hands the link to the app, this page never loads.
 * When the browser shows it instead (Chrome may want a tap first), it offers one link back.
 */
export default function ReturnToAppPage() {
  return <ReturnToApp />;
}
