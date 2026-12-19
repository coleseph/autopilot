import type { FieldDef, Vendor } from '../model.js';

type Input = Partial<FieldDef> & Pick<FieldDef, 'key' | 'label' | 'kind'>;

/** Fills schema defaults so builders stay terse. */
export function f(input: Input): FieldDef {
  return { section: 'custom', required: false, page: 0, ...input };
}

const RESUME_ACCEPT = ['pdf', 'doc', 'docx', 'txt', 'rtf'];

export function identity(
  vendor: Vendor,
  opts: { phone?: boolean; phoneRequired?: boolean } = {},
): FieldDef[] {
  const name =
    vendor === 'greenhouse'
      ? [
          f({
            key: 'first_name',
            label: 'First Name',
            kind: 'text',
            section: 'standard',
            required: true,
          }),
          f({
            key: 'last_name',
            label: 'Last Name',
            kind: 'text',
            section: 'standard',
            required: true,
          }),
        ]
      : [
          f({
            key: 'full_name',
            label: 'Full name',
            kind: 'text',
            section: 'standard',
            required: true,
          }),
        ];
  const out = [
    ...name,
    f({ key: 'email', label: 'Email', kind: 'email', section: 'standard', required: true }),
  ];
  if (opts.phone) {
    out.push(
      f({
        key: 'phone',
        label: 'Phone',
        kind: 'tel',
        section: 'standard',
        required: opts.phoneRequired ?? false,
      }),
    );
  }
  return out;
}

export function resume(required = true): FieldDef {
  return f({
    key: 'resume',
    label: 'Resume/CV',
    kind: 'file',
    section: 'standard',
    required,
    accept: RESUME_ACCEPT,
    maxBytes: 5 * 1024 * 1024,
  });
}

export function coverLetter(required = false): FieldDef {
  return f({
    key: 'cover_letter',
    label: 'Cover Letter',
    kind: 'file',
    section: 'standard',
    required,
    accept: RESUME_ACCEPT,
    maxBytes: 5 * 1024 * 1024,
  });
}

export function links(): FieldDef[] {
  return [
    f({ key: 'linkedin', label: 'LinkedIn Profile', kind: 'url', section: 'standard' }),
    f({ key: 'github', label: 'GitHub URL', kind: 'url', section: 'standard' }),
    f({ key: 'website', label: 'Website', kind: 'url', section: 'standard' }),
  ];
}

export function location(required = false): FieldDef {
  return f({
    key: 'location',
    label: 'Current location',
    kind: 'text',
    section: 'standard',
    required,
  });
}

export function company(): FieldDef {
  return f({ key: 'current_company', label: 'Current company', kind: 'text', section: 'standard' });
}

const YES_NO = ['Yes', 'No'];

export function workAuth(): FieldDef[] {
  return [
    f({
      key: 'authorized_us',
      label: 'Are you legally authorized to work in the United States?',
      kind: 'radio',
      required: true,
      options: YES_NO,
    }),
    f({
      key: 'needs_sponsorship',
      label: 'Will you now or in the future require visa sponsorship?',
      kind: 'radio',
      required: true,
      options: YES_NO,
    }),
  ];
}

export function eeoc(): FieldDef[] {
  const decline = 'Decline to self-identify';
  return [
    f({
      key: 'eeo_gender',
      label: 'Gender',
      kind: 'select',
      section: 'eeoc',
      options: ['Male', 'Female', 'Non-binary', decline],
    }),
    f({
      key: 'eeo_race',
      label: 'Race',
      kind: 'select',
      section: 'eeoc',
      options: [
        'Hispanic or Latino',
        'White',
        'Black or African American',
        'Asian',
        'Two or more races',
        decline,
      ],
    }),
    f({
      key: 'eeo_veteran',
      label: 'Veteran status',
      kind: 'select',
      section: 'eeoc',
      options: [
        'I am not a protected veteran',
        'I identify as one or more of the classifications of protected veteran',
        decline,
      ],
    }),
    f({
      key: 'eeo_disability',
      label: 'Disability status',
      kind: 'select',
      section: 'eeoc',
      options: [
        'Yes, I have a disability, or have had one in the past',
        'No, I do not have a disability',
        decline,
      ],
    }),
  ];
}

export function demographics(): FieldDef[] {
  return [
    f({
      key: 'demo_orientation',
      label: 'Sexual orientation',
      kind: 'select',
      section: 'demographic',
      options: ['Heterosexual', 'Gay or lesbian', 'Bisexual', 'Prefer not to say'],
    }),
    f({
      key: 'demo_pronouns',
      label: 'Pronouns',
      kind: 'select',
      section: 'demographic',
      options: ['he/him', 'she/her', 'they/them', 'Prefer not to say'],
    }),
  ];
}

export function gdpr(): FieldDef[] {
  return [
    f({
      key: 'gdpr_processing',
      label: 'I consent to the processing of my personal data for this application.',
      kind: 'consent',
      section: 'consent',
      required: true,
    }),
    f({
      key: 'gdpr_retention',
      label: 'I consent to the retention of my data for future opportunities.',
      kind: 'consent',
      section: 'consent',
    }),
  ];
}

export function customAllTypes(): FieldDef[] {
  return [
    f({
      key: 'q_why',
      label: 'Why do you want to work here?',
      kind: 'textarea',
      required: true,
      maxLength: 2000,
    }),
    f({
      key: 'q_years',
      label: 'Years of relevant experience',
      kind: 'number',
      required: true,
      min: 0,
      max: 60,
    }),
    f({ key: 'q_start', label: 'Earliest start date', kind: 'date' }),
    f({ key: 'q_portfolio', label: 'Portfolio URL', kind: 'url' }),
    f({
      key: 'q_source',
      label: 'How did you hear about us?',
      kind: 'select',
      required: true,
      options: ['LinkedIn', 'Referral', 'Job board', 'Company website', 'Other'],
    }),
    f({
      key: 'q_stack',
      label: 'Which technologies have you used?',
      kind: 'multiselect',
      options: ['TypeScript', 'Python', 'Go', 'Rust', 'Java', 'SQL'],
    }),
    f({
      key: 'q_remote',
      label: 'Preferred work arrangement',
      kind: 'radio',
      required: true,
      options: ['Remote', 'Hybrid', 'On-site'],
    }),
    f({ key: 'q_relocate', label: 'I am willing to relocate', kind: 'checkbox' }),
    f({ key: 'q_salary', label: 'Desired annual salary (USD)', kind: 'number', min: 0 }),
  ];
}

export function longForm(count: number): FieldDef[] {
  return Array.from({ length: count }, (_, i) =>
    f({
      key: `q_long_${i + 1}`,
      label: `Screening question ${i + 1}: describe a relevant project`,
      kind: 'textarea',
      required: i % 3 === 0,
      maxLength: 1000,
    }),
  );
}
