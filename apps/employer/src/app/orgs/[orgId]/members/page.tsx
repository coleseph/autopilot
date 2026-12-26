import { employerMembersList, type OrgRole } from '@autopilot/contracts/employer';
import { Page, PageHeader, Stack } from '@autopilot/ui';
import { EmployerHeader } from '../../../../components/header.js';
import { OrgTabs } from '../../../../components/org-tabs.js';
import { ROLE_LABEL } from '../../../../lib/copy.js';
import { idParam, refusedNotice } from '../../../../lib/params.js';
import { employer } from '../../../../lib/server.js';
import { currentEmployer, orgOf } from '../../../../lib/session.js';
import { removeMemberAction, updateRoleAction } from '../../../actions.js';

export const metadata = { title: 'Members' };

const ROLES: readonly OrgRole[] = ['owner', 'recruiter', 'viewer'];

/** Members of one organisation. Only an owner sees the controls; the API refuses others anyway. */
export default async function MembersPage({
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
  const members = await employer(employerMembersList, { params: { orgId } });
  const owner = org.role === 'owner';
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title={org.name} back={{ href: '/', label: 'Your organisations' }} />
      <OrgTabs orgId={orgId} current="members" />
      {notice === undefined ? null : <p role="alert">{notice}</p>}
      {!members.ok ? (
        <p role="alert">Members could not be loaded. Try again in a moment.</p>
      ) : (
        <Stack>
          {members.value.items.map((m) => (
            <div key={m.employerUserId} className="ap-cluster">
              <span>{m.displayName ?? m.email}</span>
              <span>{m.email}</span>
              <span>{ROLE_LABEL[m.role]}</span>
              {owner ? (
                <>
                  <form action={updateRoleAction} className="ap-cluster">
                    <input type="hidden" name="orgId" value={orgId} />
                    <input type="hidden" name="memberId" value={m.employerUserId} />
                    <label>
                      Role
                      <select name="role" defaultValue={m.role}>
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABEL[r]}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="submit">Change role</button>
                  </form>
                  <form action={removeMemberAction}>
                    <input type="hidden" name="orgId" value={orgId} />
                    <input type="hidden" name="memberId" value={m.employerUserId} />
                    <button type="submit">Remove</button>
                  </form>
                </>
              ) : null}
            </div>
          ))}
        </Stack>
      )}
    </Page>
  );
}
