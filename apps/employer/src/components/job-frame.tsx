/** The top of every page about one job: where it stands, why it waits, and its own pages. */
import { Badge, Page, PageHeader, Stack, type BadgeTone } from '@autopilot/ui';
import type { ReactNode } from 'react';
import { holdText, JOB_STATUS_LABEL, JOB_STATUS_TEXT } from '../lib/job-copy.js';
import type { JobPageData } from '../lib/jobs.js';
import { EmployerHeader } from './header.js';

export const STATUS_TONE: Readonly<Record<JobPageData['job']['status'], BadgeTone>> = {
  draft: 'neutral',
  checking: 'info',
  listed: 'success',
  held: 'attention',
  closed: 'neutral',
};
type Tab = 'details' | 'form' | 'publish' | 'versions';
const TABS: readonly (readonly [Tab, string, string])[] = [
  ['details', '', 'Details'],
  ['form', '/form', 'Application form'],
  ['publish', '/publish', 'Preview and publish'],
  ['versions', '/versions', 'Versions'],
];

export function JobFrame({
  data,
  current,
  children,
}: {
  data: JobPageData;
  current: Tab;
  children: ReactNode;
}) {
  const { job, orgId, jobId, me } = data;
  const sentBack = job.status === 'draft' && job.holdCodes.length > 0;
  return (
    <Page>
      <EmployerHeader email={me.email} />
      <PageHeader title={job.title} back={{ href: `/orgs/${orgId}/jobs`, label: 'All jobs' }} />
      <nav aria-label="Job" className="ap-cluster">
        {TABS.map(([key, path, label]) => (
          <a
            key={key}
            href={`/orgs/${orgId}/jobs/${jobId}${path}`}
            {...(key === current ? { 'aria-current': 'page' } : {})}
          >
            {label}
          </a>
        ))}
      </nav>
      <p>
        <Badge tone={STATUS_TONE[job.status]}>{JOB_STATUS_LABEL[job.status]}</Badge>{' '}
        {JOB_STATUS_TEXT[job.status]}
      </p>
      {job.holdCodes.length === 0 ? null : (
        <div role="note">
          <p>
            {sentBack
              ? 'We sent this job back. Change this and publish it again:'
              : 'What our team is looking at:'}
          </p>
          <ul>
            {[...new Set(job.holdCodes.map(holdText))].map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
        </div>
      )}
      <Stack>{children}</Stack>
    </Page>
  );
}
