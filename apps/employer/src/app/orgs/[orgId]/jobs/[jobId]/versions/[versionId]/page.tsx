import { employerJobsVersion } from '@autopilot/contracts/employer';
import { notFound } from 'next/navigation';
import { JobFrame } from '../../../../../../../components/job-frame.js';
import { QuestionList } from '../../../../../../../components/question-list.js';
import { jobPage } from '../../../../../../../lib/jobs.js';
import { idParam } from '../../../../../../../lib/params.js';
import { employer } from '../../../../../../../lib/server.js';

export const metadata = { title: 'Version' };

/** The exact questions of one published version. */
export default async function JobVersionPage({
  params,
}: {
  params: Promise<{ orgId: string; jobId: string; versionId: string }>;
}) {
  const versionId = idParam((await params).versionId);
  const data = await jobPage({ params });
  const { orgId, jobId } = data;
  const res = await employer(employerJobsVersion, { params: { orgId, jobId, versionId } });
  if (!res.ok) {
    if (res.status === 404) notFound();
    throw new Error('employer API unavailable');
  }
  return (
    <JobFrame data={data} current="versions">
      <h2>
        Version {res.value.n}
        {res.value.live ? ' (current)' : ''}
      </h2>
      <QuestionList questions={res.value.questions} />
    </JobFrame>
  );
}
