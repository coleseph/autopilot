import {
  canRelease,
  groupItems,
  itemSentence,
  JOB_MAIL_CORRECTIONS,
} from '@autopilot/app-client/job-mail';
import { EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadJobMail } from '../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import { correctAction, releaseAction } from './actions.js';

export const metadata: Metadata = { title: 'Replies from employers' };
export const dynamic = 'force-dynamic';

const NOTICES: Readonly<Record<string, string>> = {
  reverted: 'Saved. Your application went back to where it was.',
  moved: 'Saved. Your application moved to match. Choose the old category to undo.',
  kept: 'Saved. Your application had moved on since, so we left it as it is.',
  none: 'Saved.',
  released: 'Sent on. It reaches your own mailbox in a few minutes.',
};

const FAILURE = {
  unavailable: 'We could not load your replies. Try again in a moment.',
} as const;

function ReleaseForm({ id }: { id: string }) {
  return (
    <form action={releaseAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit">Send it to me</button>
    </form>
  );
}

function CorrectForm({ id, category }: { id: string; category: string | null }) {
  return (
    <form action={correctAction}>
      <input type="hidden" name="id" value={id} />
      <label>
        Wrong? It is really:{' '}
        <select name="category" defaultValue={category ?? 'other'}>
          {JOB_MAIL_CORRECTIONS.map((c) => (
            <option key={c} value={c}>
              {c.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
      </label>{' '}
      <button type="submit">Fix</button>
    </form>
  );
}

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** What came to your application address or your own forwarding rule. Rows carry no text or link. */
export default async function RepliesPage({ searchParams }: Props) {
  const q = await searchParams;
  const notice = typeof q.notice === 'string' ? NOTICES[q.notice] : undefined;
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
      {notice === undefined ? null : <p role="status">{notice}</p>}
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
                  {canRelease(m) ? <ReleaseForm id={m.id} /> : null}
                  {m.state === 'sorted' && m.category !== 'verification_code' ? (
                    <CorrectForm id={m.id} category={m.category} />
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
