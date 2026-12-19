import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import {
  ADD_NOTICE,
  failureText,
  loadContacts,
  type ContactView,
} from '../../../lib/contacts-api.js';
import { addContactAction, markSuppressedAction } from './actions.js';

export const metadata: Metadata = { title: 'Contacts' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

const BUCKET: Readonly<Record<string, string>> = {
  hiring_manager: 'Hiring manager',
  recruiter: 'Recruiter',
  team_member: 'Team member',
  role_address: 'Role address',
};

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) return <p role="alert">{failureText(error)}</p>;
  if (notice !== undefined && Object.hasOwn(ADD_NOTICE, notice))
    return <p role="status">{ADD_NOTICE[notice]}</p>;
  return null;
}

function Row({ c }: { c: ContactView }) {
  return (
    <li>
      <p>
        {c.name}
        {c.roleTitle === null ? null : <>, {c.roleTitle}</>}{' '}
        {c.roleBucket === null ? null : <Badge tone="neutral">{BUCKET[c.roleBucket]}</Badge>}{' '}
        {c.suppressed ? <Badge tone="attention">Do not contact</Badge> : null}
      </p>
      <p>
        {c.email === null ? 'No public email address found.' : c.email}
        {c.source === 'company_page' ? ' Found on the company website.' : ' Added by you.'}
      </p>
      {c.suppressed || !c.hasEmail ? null : (
        <form action={markSuppressedAction}>
          <input type="hidden" name="contactId" value={c.id} />
          <Button type="submit" variant="secondary">
            They asked not to be contacted
          </Button>
        </form>
      )}
    </li>
  );
}

export default async function ContactsPage({ searchParams }: Props) {
  const q = await searchParams;
  const jar = await cookies();
  const res = await loadContacts({
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  });
  return (
    <>
      <h1>Contacts</h1>
      <p>
        People you may want to reach about a role. Autopilot only drafts a note for you to approve;
        it never sends one on its own, and it never contacts anyone who has opted out.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      <section aria-labelledby="add-heading">
        <h2 id="add-heading">Add a contact</h2>
        <form action={addContactAction}>
          <p>
            <label htmlFor="c-name">Name</label>{' '}
            <input id="c-name" name="name" required maxLength={200} autoComplete="off" />
          </p>
          <p>
            <label htmlFor="c-role">Role (optional)</label>{' '}
            <input id="c-role" name="roleTitle" maxLength={200} autoComplete="off" />
          </p>
          <p>
            <label htmlFor="c-email">Email address</label>{' '}
            <input
              id="c-email"
              name="email"
              type="email"
              required
              maxLength={254}
              autoComplete="off"
            />
          </p>
          <Button type="submit">Add contact</Button>
        </form>
      </section>
      <section aria-labelledby="list-heading">
        <h2 id="list-heading">Your contacts</h2>
        {!res.ok ? (
          <ErrorState title="Could not load your contacts" description={failureText(res.reason)} />
        ) : res.value.length === 0 ? (
          <EmptyState
            title="No contacts yet"
            description="People you add, and people Autopilot finds on company websites, appear here."
          />
        ) : (
          <ul>
            {res.value.map((c) => (
              <Row key={c.id} c={c} />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
