/**
 * Provenance validator types (T-401). Everything a tailored document says about the user must be
 * traceable to experience facts the user has verified. These types are the validator's whole input:
 * the caller (the tailoring worker) loads them; the validator itself is pure.
 */

/**
 * What a piece of evidence really is (T-844). Only `role` is paid work or an internship: a project,
 * a course or volunteering counts as evidence under its own name and is never written as a job.
 * Where a type below leaves `kind` out, the evidence is a job: that is what every document stored
 * before T-844 holds. `loadTailoringInputs` always sets it.
 */
export type EvidenceKind = 'role' | 'project' | 'education' | 'volunteer';

export const isJob = (x: { readonly kind?: EvidenceKind | undefined }): boolean =>
  x.kind === undefined || x.kind === 'role';

/** A fact the tailoring step may cite: verified by the user and not marked never-use (T-203 section 12). */
export interface CitableFact {
  readonly id: string;
  /** The experience item (role or project) the fact belongs to. */
  readonly itemId: string;
  readonly text: string;
  /** Structured metric value stored with the fact, if any. */
  readonly metricValue?: number | null;
  /** Tools the fact names (already checked against its source by T-203). */
  readonly tools?: readonly string[];
  /** The kind of the item the fact belongs to; absent means a job. */
  readonly kind?: EvidenceKind | undefined;
}

/** The stored role (or project, course, volunteering) a resume section is about. Header fields are copied from here, never generated. */
export interface SourceRole {
  readonly id: string;
  readonly title: string;
  readonly employer: string | null;
  /** ISO date `YYYY-MM-DD` (first day of the period) or null when unknown. */
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly isCurrent: boolean;
  /** Absent means a job. */
  readonly kind?: EvidenceKind | undefined;
}

/** One generated claim (a resume bullet, a cover-letter sentence, a free-text answer) and its citations. */
export interface Claim {
  readonly text: string;
  readonly factIds: readonly string[];
}

export interface TailoredSection {
  readonly roleId: string;
  /** Header as rendered. The validator checks it against the stored role. */
  readonly header: {
    readonly title: string;
    readonly employer: string | null;
    readonly startDate: string | null;
    readonly endDate: string | null;
    readonly isCurrent: boolean;
    /** Absent means a job. The section prints under this kind's own heading. */
    readonly kind?: EvidenceKind | undefined;
  };
  readonly bullets: readonly Claim[];
}

export interface TailoredResume {
  readonly summary?: Claim | null;
  readonly sections: readonly TailoredSection[];
  readonly skills: readonly string[];
}

/** What the validator knows about the job and the user beyond the facts. */
export interface ProvenanceContext {
  readonly facts: readonly CitableFact[];
  readonly roles: readonly SourceRole[];
  /** The user's own skills list (T-203 merge). A listed skill must be here or in a cited fact. */
  readonly userSkills: readonly string[];
  /** Terms from the posting (requirements, tools). One may appear only where a cited fact supports it. */
  readonly postingTerms: readonly string[];
  /** Global plus user banned phrases (voice/buildVoiceContext). */
  readonly bannedPhrases: readonly string[];
  /** Voice rules derived from the user's style (null when the style profile is unreliable). */
  readonly voice?: VoiceRules | null;
}

export interface VoiceRules {
  readonly avoidEmDash: boolean;
  readonly avoidExclamation: boolean;
  readonly avoidFirstPerson: boolean;
}

export const PROVENANCE_ISSUE_CODES = [
  'uncited',
  'unknown_fact',
  'cross_role_citation',
  'invented_number',
  'unsupported_term',
  'unsupported_claim',
  'claim_drift',
  'banned_phrase',
  'unknown_role',
  'duplicate_role',
  'title_mismatch',
  'employer_mismatch',
  'date_mismatch',
  'kind_mismatch',
  'unsupported_skill',
  'keyword_repetition',
  'voice',
  'empty',
  'too_long',
] as const;
export type ProvenanceIssueCode = (typeof PROVENANCE_ISSUE_CODES)[number];

/** `block` issues make the document unusable as written; `warn` issues are shown in review. */
export type Severity = 'block' | 'warn';

export interface ProvenanceIssue {
  readonly code: ProvenanceIssueCode;
  readonly severity: Severity;
  /** Where: `summary`, `sections[i]`, `sections[i].bullets[j]` or `skills[k]`. */
  readonly path: string;
  /** Machine-readable detail: the offending number, term, phrase or field. Never fact text. */
  readonly detail?: string;
}

export interface ProvenanceReport {
  /** True when there is no `block` issue. */
  readonly ok: boolean;
  readonly issues: readonly ProvenanceIssue[];
  /** Share of claims (summary and bullets) with no block issue, 0..1. Feeds application strength. */
  readonly coverage: number;
}
