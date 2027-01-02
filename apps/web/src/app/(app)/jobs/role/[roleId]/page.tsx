/** T-962: one job. Facts, the visa line, and every place it was posted; links only to https sources. */
import { EmptyState, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import {
  loadApplyProfileId,
  loadRole,
  loadSavedRoleIds,
} from '../../../../../lib/job-search-api.js';
import {
  FAILURE_TEXT,
  roleAgeText,
  rolePayText,
  roleWhere,
  safeLink,
  SPONSORSHIP_TEXT,
} from '@autopilot/app-client/jobs';
import { MarkButtons } from '../../role-marks.js';
import { serverDeps } from '../../../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Job' };
export const dynamic = 'force-dynamic';

const BACK = { href: '/jobs?view=all', label: 'All jobs' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The job, whether it is saved, and the profile Apply adds to, read together. */
async function loadJobPage(roleId: string) {
  const deps = await serverDeps();
  return await Promise.all([
    loadRole(deps, roleId),
    loadSavedRoleIds(deps),
    loadApplyProfileId(deps),
  ]);
}

export default async function RolePage({ params }: { params: Promise<{ roleId: string }> }) {
  const { roleId } = await params;
  const back = <a href="/jobs?view=all">Back to all jobs</a>;
  if (!UUID.test(roleId)) {
    return (
      <EmptyState title="No such job" description="That address is not a job." action={back} />
    );
  }
  const [res, saved, profileId] = await loadJobPage(roleId);
  if (!res.ok) {
    return <ErrorState title="Could not load this job" description={FAILURE_TEXT[res.reason]} />;
  }
  const { role, open } = res.value;
  if (role === null || !open) {
    return (
      <EmptyState
        title="This job has closed"
        description="The posting is gone, so it is no longer listed."
        action={back}
      />
    );
  }
  return (
    <>
      <PageHeader
        title={role.title}
        {...(role.company === null ? {} : { description: role.company.name })}
        back={BACK}
      />
      <dl>
        <div>
          <dt>Where</dt> <dd>{roleWhere(role)}</dd>
        </div>
        <div>
          <dt>Pay</dt> <dd>{rolePayText(role.pay)}</dd>
        </div>
        <div>
          <dt>Listed</dt> <dd>{roleAgeText(role.firstListedAt, new Date())}</dd>
        </div>
      </dl>
      <MarkButtons roleId={role.roleId} saved={saved.has(role.roleId)} profileId={profileId} />
      <p>{SPONSORSHIP_TEXT[role.sponsorship]}</p>
      <h2>Where it was posted</h2>
      <ul>
        {role.postings.map((p) => (
          <li key={`${p.tier}-${p.sourceName ?? ''}-${p.url ?? ''}`}>
            {safeLink(p.url) === null ? (
              (p.sourceName ?? 'Another site')
            ) : (
              <a href={safeLink(p.url) ?? ''} rel="noopener noreferrer">
                {p.sourceName ?? 'The posting'}
              </a>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
