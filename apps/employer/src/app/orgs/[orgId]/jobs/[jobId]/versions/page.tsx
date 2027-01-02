import { employerJobsVersions } from '@autopilot/contracts/employer';
import { JobFrame } from '../../../../../../components/job-frame.js';
import { jobPage, type JobParams } from '../../../../../../lib/jobs.js';
import { employer } from '../../../../../../lib/server.js';

export const metadata = { title: 'Versions' };

/** Every published form of this job. An application always shows the version it answered (AC 3). */
export default async function JobVersionsPage(props: JobParams) {
  const data = await jobPage(props);
  const { orgId, jobId } = data;
  const list = await employer(employerJobsVersions, { params: { orgId, jobId } });
  return (
    <JobFrame data={data} current="versions">
      <p>Each time you publish a changed form, it becomes a new version. Old ones never change.</p>
      {!list.ok ? (
        <p role="alert">The versions could not be loaded. Try again in a moment.</p>
      ) : list.value.items.length === 0 ? (
        <p>Nothing published yet.</p>
      ) : (
        <ul className="ap-stack">
          {list.value.items.map((v) => (
            <li key={v.id}>
              <a href={`/orgs/${orgId}/jobs/${jobId}/versions/${v.id}`}>Version {v.n}</a>
              {v.live ? ' (current)' : ''} · {new Date(v.createdAt).toUTCString()}
            </li>
          ))}
        </ul>
      )}
    </JobFrame>
  );
}
