import { employerQuestionLibrary } from '@autopilot/contracts/employer';
import { FormBuilder } from '../../../../../../components/form-builder.js';
import { JobFrame } from '../../../../../../components/job-frame.js';
import { jobPage, type JobParams } from '../../../../../../lib/jobs.js';
import { employer } from '../../../../../../lib/server.js';

export const metadata = { title: 'Application form' };

/** The application form being edited. What candidates answer now changes only on publishing. */
export default async function JobFormPage(props: JobParams) {
  const data = await jobPage(props);
  const { job, orgId, jobId } = data;
  const library = data.mayWrite ? await employer(employerQuestionLibrary) : null;
  return (
    <JobFrame data={data} current="form">
      {library === null ? (
        <p>Only an owner or a recruiter can change the form. The preview shows it.</p>
      ) : !library.ok ? (
        <p role="alert">The form could not be loaded. Try again in a moment.</p>
      ) : (
        <>
          <p>
            {job.liveVersion === null
              ? 'Nobody sees these questions until you publish.'
              : `Candidates answer version ${String(job.liveVersion)} until you publish again. Applications already sent keep the questions they answered.`}
          </p>
          <FormBuilder
            orgId={orgId}
            jobId={jobId}
            initial={job.form}
            findings={job.findings}
            library={library.value}
          />
        </>
      )}
    </JobFrame>
  );
}
