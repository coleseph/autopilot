import { Button, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { loadPreferences } from '../../../../../lib/profiles-api.js';
import {
  CAREER_STAGE_CHOICES,
  COMPANY_SIZES,
  WORK_MODES,
  WORK_TYPES,
  excludedText,
  formatLocations,
  triValue,
} from '../../../../../lib/preferences-view.js';
import { NOTICE_TEXT, decodeIssues, failureText, isId } from '../../../../../lib/profiles-view.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { Field, describedBy } from '../../field.js';
import { savePreferencesAction } from '../../pref-actions.js';

export const metadata: Metadata = { title: 'Job preferences' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly params: Promise<{ profileId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}
const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Tri({ id, label, value }: { id: string; label: string; value: boolean | null }) {
  return (
    <Field id={id} label={label} error={undefined}>
      <select id={id} name={id} defaultValue={triValue(value)}>
        <option value="">No preference</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    </Field>
  );
}

export default async function PreferencesPage({ params, searchParams }: Props) {
  const { profileId } = await params;
  if (!isId(profileId)) notFound();
  const q = await searchParams;
  const res = await loadPreferences(await serverDeps(), profileId);
  if (!res.ok && res.reason === 'not_found') notFound();
  const errors = decodeIssues(one(q.fe));
  const error = one(q.error);
  const notice = one(q.notice);
  const back = (
    <p>
      <Link href={`/profiles/${profileId}`}>Back to this profile</Link>
    </p>
  );
  if (!res.ok) {
    return (
      <>
        <h1>Job preferences</h1>
        <ErrorState title="Could not load preferences" description={failureText(res.reason)} />
        {back}
      </>
    );
  }
  const p = res.value;
  return (
    <>
      <h1>Job preferences</h1>
      {back}
      {error !== undefined ? <p role="alert">{failureText(error)}</p> : null}
      {error === undefined && notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice) ? (
        <p role="status">{NOTICE_TEXT[notice]}</p>
      ) : null}
      <p>
        These narrow which jobs Autopilot prepares for this profile. Everything is optional, and
        saving replaces the whole set.
      </p>
      <form action={savePreferencesAction} noValidate>
        <input type="hidden" name="profileId" value={profileId} />
        <fieldset>
          <legend>Pay</legend>
          <Field
            id="compFloor"
            label="Lowest acceptable pay"
            hint="Whole amount per year."
            error={errors.compFloor}
          >
            <input
              id="compFloor"
              name="compFloor"
              inputMode="numeric"
              defaultValue={p.compFloor ?? ''}
              aria-invalid={errors.compFloor === undefined ? undefined : true}
              aria-describedby={describedBy('compFloor', true, errors.compFloor)}
            />
          </Field>
          <Field id="compTarget" label="Target pay" error={errors.compTarget}>
            <input
              id="compTarget"
              name="compTarget"
              inputMode="numeric"
              defaultValue={p.compTarget ?? ''}
              aria-invalid={errors.compTarget === undefined ? undefined : true}
              aria-describedby={describedBy('compTarget', false, errors.compTarget)}
            />
          </Field>
          <Field
            id="compCurrency"
            label="Currency"
            hint="Three letters, for example USD."
            error={errors.compCurrency}
          >
            <input
              id="compCurrency"
              name="compCurrency"
              maxLength={3}
              defaultValue={p.compCurrency}
              aria-invalid={errors.compCurrency === undefined ? undefined : true}
              aria-describedby={describedBy('compCurrency', true, errors.compCurrency)}
            />
          </Field>
          <Field id="compBasis" label="Pay basis" error={errors.compBasis}>
            <select id="compBasis" name="compBasis" defaultValue={p.compBasis}>
              <option value="base">Base salary</option>
              <option value="total">Total compensation</option>
            </select>
          </Field>
        </fieldset>
        <fieldset>
          <legend>Where</legend>
          <Field
            id="locations"
            label="Locations"
            hint="One per line. Add a radius in miles after a bar, like Austin, TX | 25."
            error={errors.locations}
          >
            <textarea
              id="locations"
              name="locations"
              rows={4}
              defaultValue={formatLocations(p)}
              aria-invalid={errors.locations === undefined ? undefined : true}
              aria-describedby={describedBy('locations', true, errors.locations)}
            />
          </Field>
          <fieldset>
            <legend>Work mode</legend>
            {WORK_MODES.map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  name="workModes"
                  value={key}
                  defaultChecked={p.workModes.includes(key)}
                />{' '}
                {label}
              </label>
            ))}
          </fieldset>
          <fieldset>
            <legend>Kind of work</legend>
            {WORK_TYPES.map(([key, label]) => (
              <label key={key}>
                <input
                  type="checkbox"
                  name="workTypes"
                  value={key}
                  defaultChecked={p.workTypes.includes(key)}
                />{' '}
                {label}
              </label>
            ))}
          </fieldset>
          <Tri id="relocationOk" label="Open to relocating" value={p.relocationOk} />
          <p className="note">
            We look anywhere in the countries of the places you list, and at remote jobs. To look in
            another country, add a place there.
          </p>
        </fieldset>
        <fieldset>
          <legend>Companies</legend>
          <fieldset>
            <legend>Company size (employees)</legend>
            {COMPANY_SIZES.map((size) => (
              <label key={size}>
                <input
                  type="checkbox"
                  name="companySizes"
                  value={size}
                  defaultChecked={p.companySizes.includes(size)}
                />{' '}
                {size}
              </label>
            ))}
          </fieldset>
          <Field id="industries" label="Industries" hint="One per line." error={errors.industries}>
            <textarea
              id="industries"
              name="industries"
              rows={3}
              defaultValue={p.industries.join('\n')}
              aria-invalid={errors.industries === undefined ? undefined : true}
              aria-describedby={describedBy('industries', true, errors.industries)}
            />
          </Field>
          <Field
            id="excludedCompanyNames"
            label="Companies to skip"
            hint="One per line. Autopilot never prepares an application to these."
            error={errors.excludedCompanyNames}
          >
            <textarea
              id="excludedCompanyNames"
              name="excludedCompanyNames"
              rows={3}
              defaultValue={excludedText(p)}
              aria-invalid={errors.excludedCompanyNames === undefined ? undefined : true}
              aria-describedby={describedBy(
                'excludedCompanyNames',
                true,
                errors.excludedCompanyNames,
              )}
            />
          </Field>
          {p.unresolvedCompanyNames.length === 0 ? null : (
            <p role="status">
              Not found in our company list yet, so not applied:{' '}
              {p.unresolvedCompanyNames.join(', ')}.
            </p>
          )}
        </fieldset>
        <fieldset>
          <legend>Where you are now</legend>
          {[['', 'Not said'], ...CAREER_STAGE_CHOICES].map(([key, label]) => (
            <label key={key}>
              <input
                type="radio"
                name="careerStage"
                value={key}
                defaultChecked={(p.careerStage ?? '') === key}
              />{' '}
              {label}
            </label>
          ))}
          <Field
            id="graduation"
            label="Month you finish or finished studying"
            hint="Leave empty if it does not apply."
            error={errors.graduation}
          >
            <input
              id="graduation"
              name="graduation"
              type="month"
              defaultValue={p.graduation ?? ''}
              aria-invalid={errors.graduation === undefined ? undefined : true}
              aria-describedby={describedBy('graduation', true, errors.graduation)}
            />
          </Field>
        </fieldset>
        <fieldset>
          <legend>Work authorization and timing</legend>
          <Tri
            id="visaSponsorshipNeeded"
            label="Need visa sponsorship"
            value={p.visaSponsorshipNeeded}
          />
          <Field
            id="startDate"
            label="Earliest start date"
            hint="Format: 2027-03-01."
            error={errors.startDate}
          >
            <input
              id="startDate"
              name="startDate"
              type="date"
              defaultValue={p.startDate ?? ''}
              aria-invalid={errors.startDate === undefined ? undefined : true}
              aria-describedby={describedBy('startDate', true, errors.startDate)}
            />
          </Field>
        </fieldset>
        <Button type="submit">Save preferences</Button>
      </form>
    </>
  );
}
