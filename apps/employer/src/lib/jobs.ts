/** The job a page is about, and what the signed-in person may do with it. */
import { employerJobsGet } from '@autopilot/contracts/employer';
import { notFound } from 'next/navigation';
import { idParam } from './params.js';
import { employer } from './server.js';
import { currentEmployer, orgOf } from './session.js';

export interface JobParams {
  readonly params: Promise<{ orgId: string; jobId: string }>;
}

export async function jobPage({ params }: JobParams) {
  const p = await params;
  const [orgId, jobId] = [idParam(p.orgId), idParam(p.jobId)];
  const me = await currentEmployer();
  const org = await orgOf(orgId);
  const res = await employer(employerJobsGet, { params: { orgId, jobId } });
  if (!res.ok) {
    if (res.status === 404) notFound();
    throw new Error('employer API unavailable');
  }
  // Hiding what a viewer cannot do is only kindness: the API and the database refuse it anyway.
  return { me, org, orgId, jobId, job: res.value, mayWrite: org.role !== 'viewer' };
}
export type JobPageData = Awaited<ReturnType<typeof jobPage>>;
