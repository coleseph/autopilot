import { groupItems, itemSentence } from '@autopilot/app-client/job-mail';
import { EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadJobMail } from '../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Replies from employers' };
export const dynamic = 'force-dynamic';

const FAILURE = {
  unavailable: 'We could not load your replies. Try again in a moment.',
} as const;

/** What came to your application address or your own forwarding rule. Rows carry no text or link. */
export default async function RepliesPage() {
  const res = await loadJobMail(await serverDeps());
  if (!res.ok)
    return (
      <>
        <h1>Replies from employers</h1>
        <ErrorState title="We could not load your replies" description={FAILURE.unavailable} />
      </>
    );
  const groups = groupItems(res.value);
  return (
    <>
      <h1>Replies from employers</h1>
      <p>
        Mail that came to your application address, or that your own rule sent us. We show what it
        was and where it stands. Sign-in codes and links are never shown here.
      </p>
      {groups.length === 0 ? (
        <EmptyState
          title="No replies yet"
          description="When an employer writes to your application address, it shows up here."
        />
      ) : (
        groups.map((g) => (
          <section key={g.key} aria-labelledby={`group-${g.key}`}>
            <h2 id={`group-${g.key}`}>{g.title}</h2>
            <ul>
              {g.items.map((m) => (
                <li key={m.id}>
                  {itemSentence(m)}{' '}
                  <time dateTime={m.receivedAt}>{new Date(m.receivedAt).toUTCString()}</time>
                  {m.readable ? (
                    <>
                      {' '}
                      <Link href={`/inbox/replies/${m.id}`}>Read it here</Link>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
