import { Card, Page, PageHeader, Stack } from '@autopilot/ui';
import { EmployerHeader } from '../components/header.js';
import { ROLE_LABEL, VERIFICATION_LABEL } from '../lib/copy.js';
import { currentEmployer, myOrgs } from '../lib/session.js';

export const metadata = { title: 'Your organisations' };

/** The organisation picker: every organisation the employer is a live member of. */
export default async function HomePage() {
  const me = await currentEmployer();
  const orgs = await myOrgs();
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title="Your organisations" />
      <Stack>
        {orgs.length === 0 ? <p>You are not in an organisation yet.</p> : null}
        {orgs.map((o) => (
          <Card key={o.id}>
            <a href={`/orgs/${o.id}/members`}>{o.name}</a>
            <p>
              {ROLE_LABEL[o.role]} · {VERIFICATION_LABEL[o.verificationStatus]}
            </p>
          </Card>
        ))}
        <p>
          <a href="/orgs/new">Create an organisation</a> or{' '}
          <a href="/invitations/accept">join with an invitation code</a>
        </p>
      </Stack>
    </Page>
  );
}
