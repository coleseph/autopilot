import type { Preferences } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface PreferencesInputValue {
  compFloor?: number | null | undefined;
  compTarget?: number | null | undefined;
  compCurrency?: string | undefined;
  compBasis?: 'base' | 'total' | undefined;
  locations?: { text: string; radiusMiles?: number | undefined }[] | undefined;
  workModes?: ('remote' | 'hybrid' | 'onsite')[] | undefined;
  /** Absent leaves the stored ones (T-869). */
  workTypes?: ('permanent' | 'contract' | 'internship')[] | undefined;
  relocationOk?: boolean | null | undefined;
  /** Absent leaves the stored one; null clears it (T-854). */
  careerStage?:
    | 'student'
    | 'recent_graduate'
    | 'working'
    | 'between_jobs'
    | 'changing_field'
    | null
    | undefined;
  graduation?: string | null | undefined;
  companySizes?: string[] | undefined;
  industries?: string[] | undefined;
  excludedCompanyIds?: string[] | undefined;
  excludedCompanyNames?: string[] | undefined;
  visaSponsorshipNeeded?: boolean | null | undefined;
  startDate?: string | null | undefined;
}

/** The seam routes use; tests inject a fake, production uses createPreferencesService. The caller has already proven it owns the profile. */
export interface PreferencesService {
  get(tx: UserTx, userId: string, profileId: string): Promise<Preferences>;
  put(
    tx: UserTx,
    userId: string,
    profileId: string,
    input: PreferencesInputValue,
  ): Promise<Preferences>;
}
