import { employerJobsList } from '@autopilot/contracts/employer';
import { Badge, Field, Input, Page, PageHeader, Stack } from '@autopilot/ui';
import { EmployerHeader } from '../../../../components/header.js';
import { STATUS_TONE } from '../../../../components/job-frame.js';
import { JobForm } from '../../../../components/job-form.js';
import { OrgTabs } from '../../../../components/org-tabs.js';
import { JOB_STATUS_LABEL } from '../../../../lib/job-copy.js';
import { idParam } from '../../../../lib/params.js';
import { employer } from '../../../../lib/server.js';
import { currentEmployer, orgOf } from '../../../../lib/session.js';
import { createJobAction } from '../../../job-actions.js';

export const metadata = { title: 'Jobs' };

type ListResult = Awaited<ReturnType<typeof employer<typeof employerJobsList>>>;

function JobRows({ orgId, list }: { orgId: string; list: ListResult }) {
  if (!list.ok) return <p role="alert">Your jobs could not be loaded. Try again in a moment.</p>;
  if (list.value.items.length === 0) return <p>No jobs yet.</p>;
  return (
    <ul className="ap-stack">
      {list.value.items.map((j) => (
        <li key={j.id}>
          <a href={`/orgs/${orgId}/jobs/${j.id}`}>{j.title}</a>{' '}
          <Badge tone={STATUS_TONE[j.status]}>{JOB_STATUS_LABEL[j.status]}</Badge>
        </li>
      ))}
    </ul>
  );
}

/** Every job of the organisation, newest first, and a new draft by its title. */
export default async function JobsPage({ params }: { params: Promise<{ orgId: string }> }) {
  const orgId = idParam((await params).orgId);
  const me = await currentEmployer();
  const org = await orgOf(orgId);
  const list = await employer(employerJobsList, { params: { orgId } });
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title={org.name} back={{ href: '/', label: 'Your organisations' }} />
      <OrgTabs orgId={orgId} current="jobs" />
      <Stack>
        {org.verificationStatus === 'verified' ? null : (
          <p>
            You can write jobs now. To publish one,{' '}
            <a href={`/orgs/${orgId}/verification`}>verify your company</a> first.
          </p>
        )}
        {org.role === 'viewer' ? null : (
          <JobForm action={createJobAction} submitLabel="Write a job" ids={{ orgId }}>
            <Field name="title" label="Job title" required>
              <Input maxLength={200} autoComplete="off" />
            </Field>
          </JobForm>
        )}
        <JobRows orgId={orgId} list={list} />
      </Stack>
    </Page>
  );
}
