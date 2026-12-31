import { Field, Input, Select, Stack, Textarea } from '@autopilot/ui';
import { ClosingDate } from '../../../../../components/closing-date.js';
import { JobForm } from '../../../../../components/job-form.js';
import { JobFrame } from '../../../../../components/job-frame.js';
import { PlacePicker } from '../../../../../components/place-picker.js';
import { PERIOD_LABEL, WORKPLACE_LABEL } from '../../../../../lib/job-copy.js';
import { jobPage, type JobPageData, type JobParams } from '../../../../../lib/jobs.js';
import { closeJobAction, reopenJobAction, saveDetailsAction } from '../../../../job-actions.js';

export const metadata = { title: 'Job details' };

type Job = JobPageData['job'];

function PayFields({ pay }: { pay: Job['pay'] }) {
  return (
    <fieldset className="ap-stack">
      <legend>Pay range</legend>
      <p>Every job shows its pay. A narrow, honest range brings better applications.</p>
      <div className="ap-cluster">
        <Field name="payMin" label="From">
          <Input inputMode="decimal" autoComplete="off" defaultValue={pay?.min ?? ''} />
        </Field>
        <Field name="payMax" label="To">
          <Input inputMode="decimal" autoComplete="off" defaultValue={pay?.max ?? ''} />
        </Field>
        <Field name="currency" label="Currency">
          <Input maxLength={3} autoComplete="off" defaultValue={pay?.currency ?? 'USD'} />
        </Field>
        <Field name="period" label="For">
          <Select defaultValue={pay?.period ?? 'year'}>
            {Object.entries(PERIOD_LABEL).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {pay?.wide === true ? (
        <p>
          The upper end is more than twice the lower one. Candidates trust a narrower range more.
        </p>
      ) : null}
    </fieldset>
  );
}

function RemoteFields({ countries }: { countries: readonly string[] }) {
  const us = countries.length === 1 && countries[0] === 'US';
  return (
    <fieldset className="ap-stack">
      <legend>If the job is remote</legend>
      <Field name="remoteWhere" label="Where people may work from">
        <Select defaultValue={us ? 'us' : countries.length > 0 ? 'list' : 'any'}>
          <option value="us">The United States</option>
          <option value="any">Anywhere</option>
          <option value="list">These countries</option>
        </Select>
      </Field>
      <Field name="countries" label="Countries" hint="Two-letter codes, such as US, CA.">
        <Input autoComplete="off" defaultValue={us ? '' : countries.join(', ')} />
      </Field>
    </fieldset>
  );
}

function DetailsForm({ data }: { data: JobPageData }) {
  const { job, orgId, jobId } = data;
  return (
    <JobForm action={saveDetailsAction} submitLabel="Save" ids={{ orgId, jobId }}>
      <Field name="title" label="Job title" required>
        <Input maxLength={200} autoComplete="off" defaultValue={job.title} />
      </Field>
      <Field name="description" label="Description" hint="Plain text. Line breaks are kept.">
        <Textarea rows={16} maxLength={20_000} defaultValue={job.description} />
      </Field>
      <Field name="workplace" label="Where the work is done">
        <Select defaultValue={job.workplace}>
          {Object.entries(WORKPLACE_LABEL).map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <PlacePicker initial={job.places} />
      <RemoteFields countries={job.remoteCountries} />
      <PayFields pay={job.pay} />
      <ClosingDate initial={job.closingAt} />
    </JobForm>
  );
}

function OpenOrClosed({ data }: { data: JobPageData }) {
  const { job, orgId, jobId } = data;
  if (job.status === 'draft') return null;
  if (job.status === 'closed')
    return (
      <section>
        <h2>Reopen this job</h2>
        <JobForm action={reopenJobAction} submitLabel="Reopen" ids={{ orgId, jobId }}>
          <ClosingDate initial={null} />
        </JobForm>
      </section>
    );
  return (
    <section>
      <h2>Close this job</h2>
      <p>Candidates stop seeing it at once. You can reopen it later.</p>
      <JobForm
        action={closeJobAction}
        submitLabel="Close the job"
        variant="danger"
        ids={{ orgId, jobId }}
      />
    </section>
  );
}

/** Title, text, place, pay and closing date; and taking the job down or up again. */
export default async function JobDetailsPage(props: JobParams) {
  const data = await jobPage(props);
  return (
    <JobFrame data={data} current="details">
      {data.mayWrite ? (
        <Stack>
          <DetailsForm data={data} />
          <OpenOrClosed data={data} />
        </Stack>
      ) : (
        data.job.description
          .split('\n')
          .filter((line) => line.trim() !== '')
          .map((line, i) => <p key={i}>{line}</p>)
      )}
    </JobFrame>
  );
}
