import { employerInvitationsList, type OrgRole } from '@autopilot/contracts/employer';
import { Page, PageHeader, Stack } from '@autopilot/ui';
import { EmployerHeader } from '../../../../components/header.js';
import { OrgTabs } from '../../../../components/org-tabs.js';
import { ResultForm } from '../../../../components/result-form.js';
import { ROLE_LABEL } from '../../../../lib/copy.js';
import { idParam, refusedNotice } from '../../../../lib/params.js';
import { employer } from '../../../../lib/server.js';
import { currentEmployer, orgOf } from '../../../../lib/session.js';
import { createInvitationAction, revokeInvitationAction } from '../../../actions.js';

export const metadata = { title: 'Invitations' };

type ListResult = Awaited<ReturnType<typeof employer<typeof employerInvitationsList>>>;

function InvitationList({ orgId, list }: { orgId: string; list: ListResult | null }) {
  if (list === null || !list.ok)
    return <p role="alert">Invitations could not be loaded. Try again in a moment.</p>;
  if (list.value.items.length === 0) return <p>No pending invitations.</p>;
  return list.value.items.map((i) => (
    <div key={i.id} className="ap-cluster">
      <span>{i.email}</span>
      <span>{ROLE_LABEL[i.role]}</span>
      <span>Expires {new Date(i.expiresAt).toUTCString()}</span>
      <form action={revokeInvitationAction}>
        <input type="hidden" name="orgId" value={orgId} />
        <input type="hidden" name="invitationId" value={i.id} />
        <button type="submit">Revoke</button>
      </form>
    </div>
  ));
}

const ROLES: readonly OrgRole[] = ['recruiter', 'viewer', 'owner'];

/** Pending invitations. Only an owner invites or revokes (D8); others see a short note. */
export default async function InvitationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ orgId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const orgId = idParam((await params).orgId);
  const me = await currentEmployer();
  const org = await orgOf(orgId);
  const notice = refusedNotice((await searchParams)?.refused);
  const owner = org.role === 'owner';
  const list = owner ? await employer(employerInvitationsList, { params: { orgId } }) : null;
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title={org.name} back={{ href: '/', label: 'Your organisations' }} />
      <OrgTabs orgId={orgId} current="invitations" />
      {notice === undefined ? null : <p role="alert">{notice}</p>}
      {!owner ? (
        <p>Only an owner can invite people to this organisation.</p>
      ) : (
        <Stack>
          <ResultForm action={createInvitationAction} submitLabel="Invite">
            <input type="hidden" name="orgId" value={orgId} />
            <label>
              Work email
              <input name="email" type="email" required maxLength={320} autoComplete="off" />
            </label>
            <label>
              Role
              <select name="role" defaultValue="recruiter">
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_LABEL[r]}
                  </option>
                ))}
              </select>
            </label>
          </ResultForm>
          <InvitationList orgId={orgId} list={list} />
        </Stack>
      )}
    </Page>
  );
}
