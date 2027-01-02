/**
 * Review and approve screen, view model (T-412, doc 07 section 3), moved from
 * apps/web/src/review/view.ts so the phone shows the same lines, checks and labels (T-905). Pure: no
 * I/O. The screen shows the posting with its requirements marked as covered or not, the tailored
 * resume with the source facts behind every bullet, and every form answer with where it came from.
 * An edit is re-checked by the same provenance validator the tailoring worker uses (T-401); a bullet
 * that fails is not saved, and approval is offered only while nothing blocks and nothing needs the
 * user.
 */
import {
  validateTailoredResume,
  type Claim,
  type ProvenanceContext,
  type ProvenanceIssue,
  type ProvenanceIssueCode,
  type TailoredResume,
  type TailoredSection,
} from '@autopilot/core';
import { REASON_TEXT } from '../jobs/view.js';
import { inAppSendView, type InAppJob, type InAppSendView } from './in-app-send.js';

export type AnswerSource = 'bank' | 'pack' | 'derived' | 'composed' | 'needs_you';

export interface ReviewPosting {
  readonly title: string;
  readonly company: string;
  readonly requirements: readonly string[];
}

export interface ReviewAnswer {
  readonly fieldLabel: string;
  readonly source: AnswerSource;
  /** Text to show. Ignored (never shown) when `sensitive`. Null while the answer needs the user. */
  readonly value: string | null;
  /** Classified S3 (self-ID, disability, veteran, ...): the screen never shows the value. */
  readonly sensitive: boolean;
  readonly factIds: readonly string[];
}

export interface ReviewCoverLetter {
  readonly text: string;
  readonly factIds: readonly string[];
  /**
   * The letter's `requiresApproval` (T-403 AC 1): true until the user has approved a first cover
   * letter for this profile. It is advisory there; this screen is where it is enforced.
   */
  readonly firstApprovalPending: boolean;
}

export interface ReviewData {
  readonly applicationId: string;
  readonly coverLetter?: ReviewCoverLetter | null;
  /** T-982: the form has no place for a cover letter. */
  readonly noCoverPlace?: boolean;
  readonly posting: ReviewPosting;
  readonly resume: TailoredResume;
  /** What the validator needs, including the facts shown in the source popovers. */
  readonly context: ProvenanceContext;
  readonly answers: readonly ReviewAnswer[];
  /** Application state and draft version from the API (T-708); absent in fixtures that predate them. */
  readonly state?: string;
  readonly draftVersion?: number;
  /** The lane policy's reason codes for where the application was placed (T-956); absent in fixtures. */
  readonly placementReasons?: readonly string[];
  /** Set for a job an employer wrote in the app (T-969): Send in place of Approve. */
  readonly inApp?: InAppJob | null | undefined;
  /** T-998 AC 9: the job is at the employer the person excluded; approving by hand needs a confirmation. */
  readonly atExcludedEmployer?: boolean;
  /** T-1014: the person's plain address, used if the form refuses the one in the answers. */
  readonly secondAddress?: string | null;
}

export const MAX_BULLET_CHARS = 400;

const ISSUE_TEXT: Readonly<Record<ProvenanceIssueCode, string>> = {
  uncited: 'This line has no source fact.',
  unknown_fact: 'This line cites a fact that is not in your bank.',
  cross_role_citation: 'This line cites a fact from a different role.',
  invented_number: 'This line has a number your facts do not support.',
  unsupported_term: 'This line names a tool or term none of its facts support.',
  unsupported_claim: 'This line says more than its facts do.',
  claim_drift: 'This line has drifted away from its facts.',
  banned_phrase: 'This line uses a phrase you asked us to avoid.',
  unknown_role: 'This role is not in your experience.',
  duplicate_role: 'This role appears twice.',
  title_mismatch: 'The title does not match your stored role.',
  employer_mismatch: 'The employer does not match your stored role.',
  date_mismatch: 'The dates do not match your stored role.',
  kind_mismatch: 'This is not the kind of entry you stored, such as a project shown as a job.',
  unsupported_skill: 'This skill is not in your list or in a cited fact.',
  keyword_repetition: 'A posting keyword is repeated too often.',
  voice: 'This line does not match your voice settings.',
  empty: 'This line is empty.',
  too_long: 'This is too long.',
};

const KIND_PREFIX = {
  role: '',
  project: 'Project: ',
  education: 'Education: ',
  volunteer: 'Volunteering: ',
} as const;

export interface IssueView {
  readonly code: ProvenanceIssueCode;
  readonly severity: 'block' | 'warn';
  readonly text: string;
}

const issueView = (i: ProvenanceIssue): IssueView => ({
  code: i.code,
  severity: i.severity,
  text: ISSUE_TEXT[i.code],
});

export interface BulletView {
  /** `sections[i].bullets[j]` or `summary`: the key an edit names. */
  readonly path: string;
  readonly text: string;
  readonly sources: readonly { readonly id: string; readonly text: string }[];
  readonly issues: readonly IssueView[];
}

export interface SectionView {
  readonly heading: string;
  readonly period: string;
  readonly bullets: readonly BulletView[];
}

export interface RequirementView {
  readonly text: string;
  readonly covered: boolean;
}

export interface AnswerView {
  readonly fieldLabel: string;
  readonly sourceLabel: string;
  readonly display: string;
  readonly needsYou: boolean;
}

export interface ReviewView {
  readonly applicationId: string;
  readonly heading: string;
  readonly company: string;
  readonly requirements: readonly RequirementView[];
  readonly summary: BulletView | null;
  readonly sections: readonly SectionView[];
  readonly skills: readonly string[];
  readonly answers: readonly AnswerView[];
  readonly blockingCount: number;
  readonly needsYouCount: number;
  readonly coverLetter: {
    readonly text: string;
    readonly sources: readonly { readonly id: string; readonly text: string }[];
    readonly firstApprovalPending: boolean;
  } | null;
  /** T-982: true when no letter was written because the form has no place for one. */
  readonly noCoverPlace: boolean;
  /** True once the user has approved this draft (state `approved`): the screen shows that instead of the approve button. */
  readonly approved: boolean;
  /** The draft version this view shows; a decision names it so the server can tell if the draft moved on. */
  readonly draftVersion: number;
  readonly canApprove: boolean;
  /** Why approval is off, in plain words; null when it is on. */
  readonly approveBlocker: string | null;
  /** Why this application is with the person and was not sent for them, one sentence a reason (T-956). */
  readonly placementReasons: readonly string[];
  /** Set for a job in the app: the screen offers Send in place of Approve (T-969). */
  readonly send: InAppSendView | null;
  /** T-998 AC 9: the warning that names the employer, or null; approving needs the confirmation then. */
  readonly employerWarning: string | null;
  /** T-1014: when the person's plain address goes on the form instead, or null. */
  readonly secondAddressNote: string | null;
}

export const SOURCE_LABEL: Readonly<Record<AnswerSource, string>> = {
  bank: 'Your saved answer',
  pack: 'Common question pack',
  derived: 'Worked out from your profile',
  composed: 'Written from your facts',
  needs_you: 'Needs you',
};

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

function resumeText(r: TailoredResume): string {
  const parts: string[] = [];
  if (r.summary) parts.push(r.summary.text);
  for (const s of r.sections) for (const b of s.bullets) parts.push(b.text);
  parts.push(...r.skills);
  return norm(parts.join(' \n '));
}

/** Whole-word match, so "Go" does not match "good". Terms are matched as literal text. */
export function mentions(haystack: string, term: string): boolean {
  const t = norm(term);
  if (t.length === 0) return false;
  let from = 0;
  for (;;) {
    const at = haystack.indexOf(t, from);
    if (at === -1) return false;
    const before = at === 0 ? ' ' : (haystack[at - 1] ?? ' ');
    const after = haystack[at + t.length] ?? ' ';
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

export function formatPeriod(h: TailoredSection['header']): string {
  const start = h.startDate?.slice(0, 7) ?? '';
  const end = h.isCurrent ? 'present' : (h.endDate?.slice(0, 7) ?? '');
  return start === '' && end === '' ? '' : `${start} to ${end}`.trim();
}

function bulletView(
  path: string,
  claim: Claim,
  facts: ReadonlyMap<string, string>,
  issues: readonly ProvenanceIssue[],
): BulletView {
  return {
    path,
    text: claim.text,
    sources: claim.factIds.flatMap((id) => {
      const text = facts.get(id);
      return text === undefined ? [] : [{ id, text }];
    }),
    issues: issues.filter((i) => i.path === path).map(issueView),
  };
}

function answerView(a: ReviewData['answers'][number]): AnswerView {
  const needsYou = a.source === 'needs_you';
  let display = 'Needs your answer';
  if (a.sensitive) display = 'Private. Filled from the answer you chose; not shown here.';
  else if (!needsYou && a.value !== null) display = a.value;
  return {
    fieldLabel: a.fieldLabel,
    sourceLabel: SOURCE_LABEL[a.source],
    display,
    needsYou,
  };
}

/** Why Approve is off, in the order the person should fix things; null when it is on. */
function approveBlockerFor(blocking: number, needsYou: number): string | null {
  if (blocking > 0) return 'Fix the lines marked below before you approve.';
  if (needsYou > 0) return 'Answer the questions marked "Needs you" first.';
  return null;
}

/**
 * T-998 AC 9: the warning for a job at the employer the person excluded. It names the company from
 * the job (public), not the name the person typed. Approving by hand is allowed after the confirmation.
 */
export function employerWarningText(
  company: string,
  press: 'approve' | 'send' = 'approve',
): string {
  const name = company.trim() === '' ? 'this company' : company.trim();
  return `This job is at ${name}, which may be your current employer. You chose not to apply there automatically. You can still ${press} it yourself, but only after you confirm below.`;
}

/** The approval covers both addresses, so the page names the second one and says when it is used. */
const secondAddressText = (address: string | null): string | null =>
  address === null
    ? null
    : `If we send this for you and the form refuses the email address above, we use your own address, ${address}, instead. Replies then go straight to your inbox.`;

export const EMPLOYER_CONFIRM_LABEL = 'I know. Approve it anyway.';
export const EMPLOYER_CONFIRM_SEND_LABEL = 'I know. Send it anyway.';

/** The heading both review screens put over the placement reasons. */
export const PLACEMENT_REASONS_HEADING = 'Why this is with you';

/**
 * The stored reason codes as sentences, each once and in the stored order. A code this client has
 * no words for is left out, never shown raw.
 */
export function placementReasonLines(codes: readonly string[]): string[] {
  const lines = codes.flatMap((c) => (Object.hasOwn(REASON_TEXT, c) ? [REASON_TEXT[c] ?? ''] : []));
  return [...new Set(lines)].filter((l) => l !== '');
}

export function buildReviewView(data: ReviewData): ReviewView {
  const report = validateTailoredResume(data.resume, data.context);
  const facts = new Map(data.context.facts.map((f) => [f.id, f.text]));
  const hay = resumeText(data.resume);
  const sections = data.resume.sections.map((s, i): SectionView => {
    const place = s.header.employer;
    // "at" reads as a job, so only a job gets it (T-844).
    const employer =
      place === null ? '' : (s.header.kind ?? 'role') === 'role' ? ` at ${place}` : `, ${place}`;
    return {
      heading: `${KIND_PREFIX[s.header.kind ?? 'role']}${s.header.title}${employer}`,
      period: formatPeriod(s.header),
      bullets: s.bullets.map((b, j) =>
        bulletView(`sections[${String(i)}].bullets[${String(j)}]`, b, facts, report.issues),
      ),
    };
  });
  const answers = data.answers.map(answerView);
  const blockingCount = report.issues.filter((i) => i.severity === 'block').length;
  const needsYouCount = answers.filter((a) => a.needsYou).length;
  const approveBlocker = approveBlockerFor(blockingCount, needsYouCount);
  return {
    applicationId: data.applicationId,
    heading: `${data.posting.title} at ${data.posting.company}`,
    company: data.posting.company,
    requirements: data.posting.requirements.map((text) => ({
      text,
      covered: mentions(hay, text),
    })),
    summary: data.resume.summary
      ? bulletView('summary', data.resume.summary, facts, report.issues)
      : null,
    sections,
    skills: data.resume.skills,
    answers,
    blockingCount,
    needsYouCount,
    coverLetter: data.coverLetter
      ? {
          text: data.coverLetter.text,
          sources: data.coverLetter.factIds.flatMap((id) => {
            const text = facts.get(id);
            return text === undefined ? [] : [{ id, text }];
          }),
          firstApprovalPending: data.coverLetter.firstApprovalPending,
        }
      : null,
    noCoverPlace: data.coverLetter == null && data.noCoverPlace === true,
    approved: data.state === 'approved',
    draftVersion: data.draftVersion ?? 0,
    canApprove: approveBlocker === null,
    approveBlocker,
    placementReasons: placementReasonLines(data.placementReasons ?? []),
    send: inAppSendView(data, approveBlocker),
    employerWarning:
      data.atExcludedEmployer === true
        ? employerWarningText(data.posting.company, data.inApp == null ? 'approve' : 'send')
        : null,
    // A form in the app refuses no address, so there is no second one to speak of.
    secondAddressNote: data.inApp == null ? secondAddressText(data.secondAddress ?? null) : null,
  };
}

export type EditResult =
  | { readonly ok: true; readonly data: ReviewData }
  | {
      readonly ok: false;
      readonly reason: 'bad_path' | 'empty' | 'too_long' | 'failed_validation';
      readonly issues: readonly IssueView[];
    };

const BULLET_PATH = /^sections\[(\d{1,3})\]\.bullets\[(\d{1,3})\]$/;

/**
 * Replace one bullet's text, keeping its source facts, and re-run the validator over the whole
 * resume. An edit cannot add or change citations: the screen offers only the text. The edit is
 * accepted only if the edited line has no block issue.
 */
export function applyEdit(data: ReviewData, path: string, rawText: string): EditResult {
  const text = rawText.replace(/\s+/g, ' ').trim();
  if (text.length === 0) return { ok: false, reason: 'empty', issues: [] };
  if (text.length > MAX_BULLET_CHARS) return { ok: false, reason: 'too_long', issues: [] };
  const summary = path === 'summary' ? data.resume.summary : null;
  const m = BULLET_PATH.exec(path);
  if (!summary && !m) return { ok: false, reason: 'bad_path', issues: [] };
  let resume: TailoredResume;
  if (summary) {
    resume = { ...data.resume, summary: { ...summary, text } };
  } else {
    const si = Number(m?.[1]);
    const bi = Number(m?.[2]);
    const claim = data.resume.sections[si]?.bullets[bi];
    if (!claim) return { ok: false, reason: 'bad_path', issues: [] };
    resume = {
      ...data.resume,
      sections: data.resume.sections.map((s, i) =>
        i === si ? { ...s, bullets: s.bullets.map((b, j) => (j === bi ? { ...b, text } : b)) } : s,
      ),
    };
  }
  const report = validateTailoredResume(resume, data.context);
  const mine = report.issues.filter((i) => i.path === path);
  if (mine.some((i) => i.severity === 'block')) {
    return { ok: false, reason: 'failed_validation', issues: mine.map(issueView) };
  }
  return { ok: true, data: { ...data, resume } };
}
