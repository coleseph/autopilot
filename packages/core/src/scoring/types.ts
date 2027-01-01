/**
 * Inputs and outputs of fit scoring (T-309, doc 04 section 10). Everything here is plain data
 * loaded by the caller: scoring is pure, so it is deterministic and unit-testable, and nothing
 * here may hold an S3 value (EEO, disability, veteran, criminal, DOB, IDs).
 */
import type { KnockoutKind } from '../jobs/knockouts.data.js';
import type { LocationKind } from '../jobs/locations.js';
import type { SeniorityKey } from '../jobs/seniority.js';
import type { PreferredLocation } from '../preferences/location.js';
import type { WorkTypeChoice } from './work-types.js';

export type RequirementKind =
  'skill' | 'experience' | 'education' | 'certification' | 'language' | 'authorization' | 'other';

export interface JobRequirement {
  readonly kind: RequirementKind;
  readonly text: string;
  readonly required: boolean;
  readonly years: number | null;
}

export interface JobPlace {
  readonly kind: LocationKind;
  readonly city: string | null;
  /** ISO 3166-2 (`US-CA`) as stored on job_locations, or a bare state code. */
  readonly region: string | null;
  readonly country: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
}

/** One job as scoring needs it (S0 posting data only). */
export interface JobFacts {
  readonly jobId: string;
  readonly companyId: string | null;
  readonly titleId: string | null;
  readonly seniority: SeniorityKey | null;
  readonly remoteType: LocationKind | null;
  /** The employment type the posting states (source `ats`); null when it states none. */
  readonly employmentType: string | null;
  readonly locations: readonly JobPlace[];
  /** Annualized, as T-306 stores them. */
  readonly compMin: number | null;
  readonly compMax: number | null;
  readonly compCurrency: string | null;
  readonly postedAt: Date | null;
  readonly firstSeenAt: Date | null;
  readonly closedAt: Date | null;
  /** 0 (real) .. 1 (likely ghost), from T-307; null when not computed. */
  readonly ghostScore: number | null;
  readonly requirements: readonly JobRequirement[];
  readonly knockouts: readonly { readonly kind: KnockoutKind; readonly detail: string | null }[];
}

export type WorkMode = 'remote' | 'hybrid' | 'onsite';

/**
 * Confirmed eligibility answers (S2, risky intents; account-wide). `null` means the user has not
 * answered, which never knocks a job out: it is reported as an unknown instead.
 */
export interface Eligibility {
  readonly sponsorshipRequired: boolean | null;
  /** US citizen or permanent resident (export-control "US person"). */
  readonly usPerson: boolean | null;
  /** `'none'` when the user confirmed they hold no clearance. */
  readonly clearance: string | null;
}

/** One profile (persona) of one user, with its resolved preferences. */
export interface SeekerFacts {
  readonly profileId: string;
  readonly titles: readonly { readonly titleId: string; readonly seniority: SeniorityKey | null }[];
  readonly compFloor: number | null;
  readonly compTarget: number | null;
  readonly compCurrency: string;
  readonly locations: readonly PreferredLocation[];
  readonly workModes: readonly WorkMode[];
  /** Types of work the person chose (T-830, profile_preferences.work_types); empty allows all. */
  readonly workTypes: readonly WorkTypeChoice[];
  readonly relocationOk: boolean | null;
  readonly excludedCompanyIds: readonly string[];
  readonly eligibility: Eligibility;
  /** Skill names and fact tools from the user's experience bank (verified, not never-use). */
  readonly skills: readonly string[];
  /** Years of relevant experience from the bank's roles; null when unknown. */
  readonly yearsExperience: number | null;
}

export const COMPONENT_KEYS = [
  'requirementCoverage',
  'seniorityFit',
  'compFit',
  'locationFit',
  'recency',
  'rerank',
] as const;
export type ComponentKey = (typeof COMPONENT_KEYS)[number];

export interface Component {
  /** 0..1; null when the component could not be computed (its weight is redistributed). */
  readonly value: number | null;
  /** Short machine-readable note, e.g. `7/9 required`, `no pay listed`. */
  readonly note: string;
}

export type Components = Readonly<Record<ComponentKey, Component>>;

export type FilterReason =
  'job_closed' | 'company_excluded' | 'below_comp_floor' | 'work_mode' | 'work_type' | 'location';

export interface KnockoutHit {
  readonly kind: KnockoutKind;
  readonly detail: string | null;
}

export type FitResult =
  | { readonly status: 'filtered'; readonly reason: FilterReason; readonly weightsVersion: string }
  | {
      readonly status: 'scored' | 'knocked_out';
      /** Calibrated 0..100; always 0 when knocked out (AC 2). */
      readonly score: number;
      /** Weighted sum before calibration, 0..1. */
      readonly raw: number;
      readonly components: Components;
      readonly knockouts: readonly KnockoutHit[];
      /** Knockouts the user has not answered for: shown, and routed to review by the lane policy. */
      readonly unknowns: readonly KnockoutHit[];
      readonly explanation: string;
      readonly weightsVersion: string;
    };
