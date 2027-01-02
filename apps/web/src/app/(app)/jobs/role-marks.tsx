/** T-962: Save and Hide on a job from All jobs, the Undo for each, and the lists they make. */
import type { RoleSummary } from '@autopilot/contracts';
import { roleAgeText, rolePayText, roleWhere, type RoleMarkKind } from '@autopilot/app-client/jobs';
import { ActionForm, Card, Cluster, EmptyState, ErrorState } from '@autopilot/ui';
import { FAILURE_TEXT } from '@autopilot/app-client/jobs';
import { loadMarkedRoles } from '../../../lib/job-search-api.js';
import type { serverDeps } from '../../../lib/server-api.js';
import { applyRoleAction, markRoleAction } from './role/actions.js';

function MarkButton({
  roleId,
  kind,
  on,
}: {
  roleId: string;
  kind: RoleMarkKind;
  /** True to set the mark, false for the Undo. */
  on: boolean;
}) {
  const label = kind === 'saved' ? (on ? 'Save' : 'Remove from saved') : on ? 'Hide' : 'Bring back';
  return (
    <ActionForm
      action={markRoleAction}
      submitLabel={label}
      variant="secondary"
      pendingText="Working…"
    >
      <input type="hidden" name="roleId" value={roleId} />
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="on" value={on ? 'true' : 'false'} />
    </ActionForm>
  );
}

/** Adds the job to the person's applications by the queue's own path; only for a job we scored for the profile. */
function ApplyButton({ roleId, profileId }: { roleId: string; profileId: string }) {
  return (
    <ActionForm action={applyRoleAction} submitLabel="Apply" pendingText="Working…">
      <input type="hidden" name="roleId" value={roleId} />
      <input type="hidden" name="profileId" value={profileId} />
    </ActionForm>
  );
}

/** Apply, Save (or, once saved, the way back) and Hide under a result. Hide only takes it out of search. */
export function MarkButtons({
  roleId,
  saved,
  profileId,
}: {
  roleId: string;
  saved: boolean;
  /** The profile Apply adds to; null when there is none yet, and Apply is not shown. */
  profileId: string | null;
}) {
  return (
    <Cluster>
      {profileId === null ? null : <ApplyButton roleId={roleId} profileId={profileId} />}
      {saved ? <span>Saved</span> : null}
      <MarkButton roleId={roleId} kind="saved" on={!saved} />
      <MarkButton roleId={roleId} kind="hidden" on />
    </Cluster>
  );
}

/** The roles a person saved or hid from search, each with the way back. */
function MarkedRoles({
  kind,
  roles,
  more,
}: {
  kind: RoleMarkKind;
  roles: readonly RoleSummary[];
  more: number;
}) {
  const title = kind === 'saved' ? 'Saved from search' : 'Hidden from search';
  if (roles.length === 0) {
    return (
      <EmptyState
        id={`marked-${kind}`}
        title={kind === 'saved' ? 'No saved search results' : 'Nothing hidden from search'}
        description={
          kind === 'saved'
            ? 'Press Save on a job in All jobs and it waits here.'
            : 'Jobs you hide in All jobs are listed here, so you can bring them back.'
        }
      />
    );
  }
  return (
    <section aria-labelledby={`marked-${kind}-heading`}>
      <h2 id={`marked-${kind}-heading`}>{title}</h2>
      <ul>
        {roles.map((role) => (
          <li key={role.roleId}>
            <Card>
              <h3>
                <a href={`/jobs/role/${role.roleId}`}>{role.title}</a>
                {role.company === null ? '' : ` at ${role.company.name}`}
              </h3>
              <p>{roleWhere(role)}</p>
              <p>
                {rolePayText(role.pay)} · {roleAgeText(role.firstListedAt, new Date())}
              </p>
              <MarkButton roleId={role.roleId} kind={kind} on={false} />
            </Card>
          </li>
        ))}
      </ul>
      {more > 0 ? <p>And {String(more)} more.</p> : null}
    </section>
  );
}

/** Loads and shows the saved or hidden roles; the Saved and Skipped views carry it under their own list. */
export async function MarkedSection({
  kind,
  deps,
}: {
  kind: RoleMarkKind;
  deps: Awaited<ReturnType<typeof serverDeps>>;
}) {
  const res = await loadMarkedRoles(deps, kind);
  if (!res.ok) {
    return (
      <ErrorState
        title="Could not load your search results"
        description={FAILURE_TEXT[res.reason]}
      />
    );
  }
  return <MarkedRoles kind={kind} roles={res.value.roles} more={res.value.more} />;
}
