import { domainText } from '@autopilot/app-client/job-mail';
import { ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { openJobMail } from '../../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Reply from an employer', robots: { index: false } };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Props {
  readonly params: Promise<{ id: string }>;
}

/**
 * One reply as plain text (T-1015). Nothing in it loads from outside or runs: the text sits in a `pre`, and
 * every address or web address in it is text. The copy is kept for 7 days; after that the list says what it was.
 */
export default async function ReplyPage({ params }: Props) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const res = await openJobMail(await serverDeps(), id);
  if (!res.ok) {
    if (res.reason === 'not_found') notFound();
    return (
      <ErrorState
        title="We could not open this reply"
        description="Try again in a moment. The message is not lost."
      />
    );
  }
  const m = res.value;
  const domain = m.fromAddress.includes('@') ? m.fromAddress.split('@').pop() : null;
  return (
    <>
      <p>
        <Link href="/inbox/replies">Back to replies</Link>
      </p>
      <h1>{m.subject === '' ? 'No subject' : m.subject}</h1>
      <p>
        From {m.fromName === '' ? 'an unnamed sender' : m.fromName}, domain{' '}
        {domainText(domain ?? null)}. Received{' '}
        <time dateTime={m.receivedAt}>{new Date(m.receivedAt).toUTCString()}</time>. You can read it
        here until <time dateTime={m.readableUntil}>{new Date(m.readableUntil).toUTCString()}</time>
        .
      </p>
      <p>This is plain text: links and images in the original are not shown or opened.</p>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{m.text}</pre>
    </>
  );
}
