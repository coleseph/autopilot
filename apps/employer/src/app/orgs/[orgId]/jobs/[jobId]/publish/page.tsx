import { employerJobsPreview } from '@autopilot/contracts/employer';
import { Field, Select } from '@autopilot/ui';
import { JobForm } from '../../../../../../components/job-form.js';
import { JobFrame } from '../../../../../../components/job-frame.js';
import { QuestionList } from '../../../../../../components/question-list.js';
import { FLAG_REASON_LABEL, ruleText } from '../../../../../../lib/job-copy.js';
import { jobPage, type JobPageData, type JobParams } from '../../../../../../lib/jobs.js';
import { employer } from '../../../../../../lib/server.js';
import { publishJobAction } from '../../../../../job-actions.js';

export const metadata = { title: 'Preview and publish' };

/** A question the register flags is published only with a reason from the list; the choice is recorded. */
function Reasons({ job }: { job: JobPageData['job'] }) {
  return job.findings
    .filter((f) => f.verdict === 'flag')
    .map((f) => {
      const q = job.form?.questions.find((x) => x.id === f.questionId);
      const label = q?.kind === 'custom' ? q.label : 'One of your questions';
      return (
        <fieldset key={f.questionId} className="ap-stack">
          <legend>{label}</legend>
          <input type="hidden" name="flagged" value={f.questionId} />
          {f.codes.map((c) => (
            <p key={c}>{ruleText(c)}</p>
          ))}
          <Field name={`because.${f.questionId}`} label="Why you need this question">
            <Select defaultValue="">
              <option value="">Choose a reason</option>
              {Object.entries(FLAG_REASON_LABEL).map(([v, text]) => (
                <option key={v} value={v}>
                  {text}
                </option>
              ))}
            </Select>
          </Field>
        </fieldset>
      );
    });
}

function Publish({ data }: { data: JobPageData }) {
  const { org, job, orgId, jobId } = data;
  if (!data.mayWrite) return null;
  if (org.verificationStatus !== 'verified')
    return (
      <p>
        <a href={`/orgs/${orgId}/verification`}>Verify your company</a> to publish this job. Your
        draft stays here.
      </p>
    );
  if (job.status === 'held') return null;
  if (job.status === 'closed') return <p>Reopen the job on its details page first.</p>;
  return (
    <section>
      <h2>Publish</h2>
      <p>We check the job first, and candidates see it when it passes.</p>
      <JobForm
        action={publishJobAction}
        submitLabel={job.liveVersion === null ? 'Publish the job' : 'Publish the changes'}
        ids={{ orgId, jobId }}
      >
        <Reasons job={job} />
      </JobForm>
    </section>
  );
}

/** The saved form as a candidate meets it, and the button that publishes it. */
export default async function JobPublishPage(props: JobParams) {
  const data = await jobPage(props);
  const { orgId, jobId } = data;
  const preview = await employer(employerJobsPreview, { params: { orgId, jobId } });
  return (
    <JobFrame data={data} current="publish">
      <section>
        <h2>What candidates answer</h2>
        {preview.ok ? (
          <QuestionList questions={preview.value.questions} />
        ) : (
          <p role="alert">The preview could not be loaded. Try again in a moment.</p>
        )}
      </section>
      <Publish data={data} />
    </JobFrame>
  );
}
