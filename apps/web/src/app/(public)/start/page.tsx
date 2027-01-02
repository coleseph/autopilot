import { START_NOTICE } from '@autopilot/contracts';
import { START_COPY } from '@autopilot/app-client/start';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { StartChat } from '../../../components/start-chat.js';
import { serverDeps } from '../../../lib/server-api.js';
import { getStart } from '../../../lib/start-api.js';
import { chatState } from '../../../lib/start-chat.js';
import { startAction } from './actions.js';

export const metadata: Metadata = {
  title: 'What jobs are you looking for?',
  robots: { index: false, follow: false },
};
export const dynamic = 'force-dynamic';

/**
 * The landing page chat (T-867), for a visitor without an account. While the switch `start_chat` is
 * off, or the API cannot answer, the visitor goes to sign-in, exactly as before this page existed.
 */
export default async function StartPage() {
  const { outcome } = await getStart(await serverDeps());
  if (!outcome.ok) redirect('/login');
  return (
    <StartChat
      initial={chatState({ answer: outcome.value })}
      copy={{ ...START_COPY, examples: [...START_COPY.examples] }}
      notice={START_NOTICE.message}
      saveHref="/keep"
      act={startAction}
    />
  );
}
