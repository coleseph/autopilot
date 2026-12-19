import type { FieldDef, Variant, Vendor } from '../model.js';
import { parseVariants } from '../model.js';
import {
  coverLetter,
  company,
  customAllTypes,
  demographics,
  eeoc,
  f,
  gdpr,
  identity,
  links,
  location,
  longForm,
  resume,
  workAuth,
} from './fields.js';

interface Spec {
  id: string;
  title: string;
  description: string;
  fields: FieldDef[];
  challenge?: Variant['challenge'];
  pageTitles?: string[];
  closed?: boolean;
}

function onPage(fields: FieldDef[], page: number): FieldDef[] {
  return fields.map((x) => ({ ...x, page }));
}

function specs(v: Vendor): Spec[] {
  const base = [...identity(v, { phone: true }), resume()];
  return [
    {
      id: 'minimal',
      title: 'Minimal form',
      description: 'Name, email and resume only.',
      fields: [...identity(v), resume()],
    },
    {
      id: 'standard',
      title: 'Standard profile fields',
      description: 'Contact, links, location, current company.',
      fields: [
        ...identity(v, { phone: true, phoneRequired: true }),
        location(),
        company(),
        ...links(),
        resume(),
        coverLetter(),
      ],
    },
    {
      id: 'custom-all-types',
      title: 'Custom questions of every type',
      description: 'Text, textarea, number, date, url, select, multiselect, radio, checkbox.',
      fields: [...base, ...customAllTypes()],
    },
    {
      id: 'work-auth',
      title: 'Work authorization screening',
      description: 'Yes/no screening questions.',
      fields: [...base, ...workAuth()],
    },
    {
      id: 'eeoc',
      title: 'EEOC block',
      description: 'US voluntary self-identification (S3 data).',
      fields: [...base, ...eeoc()],
    },
    {
      id: 'demographics',
      title: 'EEOC and demographic questions',
      description: 'EEOC plus extra demographic survey.',
      fields: [...base, ...eeoc(), ...demographics()],
    },
    {
      id: 'gdpr',
      title: 'GDPR consent',
      description: 'Processing consent required, retention optional.',
      fields: [...base, ...gdpr()],
    },
    {
      id: 'file-upload',
      title: 'Multiple file uploads',
      description: 'Resume, cover letter and a required writing sample with type and size limits.',
      fields: [
        ...identity(v),
        resume(),
        coverLetter(true),
        f({
          key: 'writing_sample',
          label: 'Writing sample',
          kind: 'file',
          required: true,
          accept: ['pdf'],
          maxBytes: 1024 * 1024,
        }),
      ],
    },
    {
      id: 'validation',
      title: 'Strict client-side validation',
      description: 'Patterns, lengths and ranges that produce inline errors.',
      fields: [
        ...identity(v, { phone: true, phoneRequired: true }).map((x) =>
          x.key === 'phone'
            ? {
                ...x,
                pattern: '^\\+?[0-9 ()-]{7,20}$',
                patternMessage: 'Enter a valid phone number',
              }
            : x,
        ),
        resume(),
        f({
          key: 'q_zip',
          label: 'ZIP code',
          kind: 'text',
          required: true,
          pattern: '^[0-9]{5}$',
          patternMessage: 'Enter a 5 digit ZIP code',
        }),
        f({
          key: 'q_pitch',
          label: 'One-line pitch (max 80 chars)',
          kind: 'text',
          required: true,
          maxLength: 80,
        }),
        f({
          key: 'q_years',
          label: 'Years of experience (0-50)',
          kind: 'number',
          required: true,
          min: 0,
          max: 50,
        }),
      ],
    },
    {
      id: 'multi-page',
      title: 'Multi-page flow',
      description: 'Three steps with Next and Back; submit on the last step.',
      pageTitles: ['Your details', 'Screening', 'Review and submit'],
      fields: [
        ...onPage([...identity(v, { phone: true }), resume()], 0),
        ...onPage(workAuth(), 1),
        ...onPage(
          [
            f({
              key: 'q_why',
              label: 'Why do you want to work here?',
              kind: 'textarea',
              required: true,
            }),
            ...gdpr(),
          ],
          2,
        ),
      ],
    },
    {
      id: 'long-form',
      title: 'Long form (30 questions)',
      description: 'Stress test for field discovery and answer matching.',
      fields: [...base, ...longForm(30)],
    },
    {
      id: 'compensation',
      title: 'Compensation and logistics',
      description: 'Salary expectation, notice period, location preference.',
      fields: [
        ...base,
        f({
          key: 'q_salary',
          label: 'Desired annual salary (USD)',
          kind: 'number',
          required: true,
          min: 0,
        }),
        f({
          key: 'q_notice',
          label: 'Notice period',
          kind: 'select',
          options: ['Immediately', '2 weeks', '1 month', '2+ months'],
        }),
        f({
          key: 'q_arrangement',
          label: 'Preferred work arrangement',
          kind: 'radio',
          required: true,
          options: ['Remote', 'Hybrid', 'On-site'],
        }),
      ],
    },
    {
      id: 'kitchen-sink',
      title: 'Everything at once',
      description: 'Standard, custom, EEOC, demographics, GDPR and uploads.',
      fields: [
        ...identity(v, { phone: true }),
        location(),
        company(),
        ...links(),
        resume(),
        coverLetter(),
        ...customAllTypes(),
        ...workAuth(),
        ...eeoc(),
        ...demographics(),
        ...gdpr(),
      ],
    },
    {
      id: 'challenge-captcha',
      title: 'Invisible captcha on submit',
      description: 'Submission is blocked behind a captcha.',
      fields: base,
      challenge: 'captcha',
    },
    {
      id: 'challenge-email-code',
      title: 'Email security code step',
      description: 'Submission requires a code sent by email.',
      fields: base,
      challenge: 'email-code',
    },
    {
      id: 'challenge-login',
      title: 'Login wall',
      description: 'The form is hidden behind a sign-in.',
      fields: base,
      challenge: 'login',
    },
    {
      id: 'job-closed',
      title: 'Closed posting',
      description: 'The job is no longer accepting applications.',
      fields: base,
      closed: true,
    },
  ];
}

export function buildVariants(vendor: Vendor): Variant[] {
  return parseVariants(specs(vendor));
}
