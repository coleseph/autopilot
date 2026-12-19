/**
 * Test profile for the Ashby fixture e2e: builds the FillContext T-404 would prepare. Ashby has stable names only for
 * its four system fields (exact); everything else, EEO included, maps by label as a lexicon or
 * model match would, so it is never exact and S3 answers go to needs-you.
 */
import {
  normalizeLabel,
  type FieldAnswer,
  type FileHandle,
  type FillContext,
  type FormSchema,
  type PlanValue,
  type RefValue,
} from '@autopilot/ats-core';
import type { Sensitivity } from '@autopilot/core';

export const PDF_BYTES = new TextEncoder().encode('%PDF-1.4 autopilot fixture resume');

export const FILES: Record<string, FileHandle> = {
  'file:resume': {
    fileId: 'f-resume',
    name: 'resume.pdf',
    mimeType: 'application/pdf',
    size: PDF_BYTES.length,
  },
  'file:cover': {
    fileId: 'f-cover',
    name: 'cover.pdf',
    mimeType: 'application/pdf',
    size: PDF_BYTES.length,
  },
  'file:sample': {
    fileId: 'f-sample',
    name: 'sample.pdf',
    mimeType: 'application/pdf',
    size: PDF_BYTES.length,
  },
};

/** Stored account values by intent (refs). */
const BY_INTENT: Record<string, { value: PlanValue | { file: string }; sensitivity: Sensitivity }> =
  {
    legal_name: { value: 'Ada Lovelace', sensitivity: 'S1' },
    email: { value: 'ada@example.com', sensitivity: 'S1' },
    phone: { value: '+1 555 010 0000', sensitivity: 'S1' },
    current_location: { value: 'Boston, MA', sensitivity: 'S1' },
    resume: { value: { file: 'file:resume' }, sensitivity: 'S1' },
    privacy_consent: { value: true, sensitivity: 'S1' },
    future_opportunities_consent: { value: false, sensitivity: 'S1' },
  };

/** Custom questions by normalized label: [intent, value, source]. */
const BY_LABEL: Record<
  string,
  [string, PlanValue | { file: string }, 'ref' | 'derived' | 'composed']
> = {
  phone: ['phone', '+1 555 010 0000', 'ref'],
  gender: ['eeo_gender', 'Decline to self-identify', 'ref'],
  race: ['eeo_race', 'Decline to self-identify', 'ref'],
  'veteran status': ['veteran_status', 'I am not a protected veteran', 'ref'],
  'disability status': ['disability_status', 'No, I do not have a disability', 'ref'],
  'i consent to the processing of my personal data for this application': [
    'privacy_consent',
    true,
    'ref',
  ],
  'i consent to the retention of my data for future opportunities': [
    'future_opportunities_consent',
    false,
    'ref',
  ],
  'cover letter': ['cover_letter', { file: 'file:cover' }, 'ref'],
  'writing sample': ['writing_sample', { file: 'file:sample' }, 'ref'],
  'current company': ['current_employer', 'Analytical Engines Ltd', 'derived'],
  'linkedin profile': ['linkedin_url', 'https://www.linkedin.com/in/ada-example', 'ref'],
  'github url': ['github_url', 'https://github.com/ada-example', 'ref'],
  website: ['portfolio_url', 'https://ada.example.com', 'ref'],
  'portfolio url': ['portfolio_url', 'https://ada.example.com', 'ref'],
  'why do you want to work here': [
    'why_this_role',
    'I build reliable data tooling and your team ships it.',
    'composed',
  ],
  'years of relevant experience': ['years_experience', 7, 'derived'],
  'years of experience 0 50': ['years_experience', 7, 'derived'],
  'earliest start date': ['start_date', '2027-01-04', 'ref'],
  'how did you hear about us': ['how_did_you_hear', 'Job board', 'ref'],
  'which technologies have you used': ['has_skill_experience', ['TypeScript', 'SQL'], 'derived'],
  'preferred work arrangement': ['remote_preference', 'Remote', 'ref'],
  'i am willing to relocate': ['relocation_willingness', false, 'ref'],
  'desired annual salary usd': ['salary_expectation', 150000, 'ref'],
  'are you legally authorized to work in the united states': ['work_authorization', 'Yes', 'ref'],
  'will you now or in the future require visa sponsorship': ['sponsorship_required', 'No', 'ref'],
  'zip code': ['address', '02139', 'ref'],
  'one line pitch max 80 chars': [
    'describe_project',
    'Data tooling engineer who ships.',
    'composed',
  ],
  'notice period': ['notice_period', '2 weeks', 'ref'],
  // Demographic questions are S3 and only fuzzily mapped: they must go to needs-you.
  'sexual orientation': ['eeo_sexual_orientation', 'Prefer not to say', 'ref'],
  pronouns: ['pronouns', 'they/them', 'ref'],
};

function isFile(v: PlanValue | { file: string }): v is { file: string } {
  return typeof v === 'object' && !Array.isArray(v);
}

export function contextFor(schema: FormSchema): FillContext {
  const answers = new Map<string, FieldAnswer>();
  const refs = new Map<string, RefValue>();
  const files = new Map<string, FileHandle>();
  const addRef = (
    intent: string,
    value: PlanValue | { file: string },
    sensitivity: Sensitivity,
  ): string => {
    if (isFile(value)) {
      const handle = FILES[value.file];
      if (handle) files.set(value.file, handle);
      return value.file;
    }
    const ref = `ref:${intent}`;
    refs.set(ref, { value, sensitivity, intent });
    return ref;
  };
  for (const field of schema.fields) {
    const known = field.knownIntent ? BY_INTENT[field.knownIntent] : undefined;
    if (field.knownIntent && known) {
      const ref = addRef(field.knownIntent, known.value, known.sensitivity);
      answers.set(field.signature, {
        intent: field.knownIntent,
        exact: true,
        prepared: { kind: 'ref', ref, source: 'account' },
      });
      continue;
    }
    const byLabel =
      BY_LABEL[normalizeLabel(field.label)] ??
      (/^screening question \d+/.test(normalizeLabel(field.label))
        ? (['describe_project', 'Built a streaming ETL for 40 teams.', 'composed'] as const)
        : undefined);
    if (!byLabel) continue;
    const [intent, value, kind] = byLabel;
    const sensitivity: Sensitivity =
      intent.startsWith('eeo_') || intent === 'veteran_status' || intent === 'disability_status'
        ? 'S3'
        : 'S1';
    if (kind === 'ref') {
      const ref = addRef(intent, value, sensitivity);
      answers.set(field.signature, {
        intent,
        exact: false,
        prepared: { kind: 'ref', ref, source: 'user_answer' },
      });
    } else {
      answers.set(field.signature, {
        intent,
        exact: false,
        prepared: { kind: 'value', value: value as PlanValue, source: kind, factIds: ['fact-1'] },
      });
    }
  }
  return { answers, refs, files };
}

export function loadFile(h: FileHandle) {
  return Promise.resolve({ name: h.name, mimeType: h.mimeType, bytes: PDF_BYTES });
}

/** Typed values that must never appear in a snapshot or a DOM schema (TM-EXT-05). */
export const TYPED_VALUES = [
  'Lovelace',
  'ada@example.com',
  '555 010',
  'Analytical Engines',
  'reliable data tooling',
];

/** S3 answers that must never appear in a trace (TM-RUN-04). Option labels, so pages show them. */
export const S3_VALUES = [
  'Decline to self-identify',
  'I am not a protected veteran',
  'No, I do not have a disability',
];
