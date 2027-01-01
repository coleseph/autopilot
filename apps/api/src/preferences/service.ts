import { AppError, type Preferences } from '@autopilot/contracts';
import {
  compRangeValid,
  normalizeCompanyName,
  parseLocation,
  type PreferredLocation,
} from '@autopilot/core';
import {
  companies,
  profilePreferences,
  requestMatchRefresh,
  widenCompanyIds,
  type Tx,
} from '@autopilot/db';
import { eq, inArray } from 'drizzle-orm';
import type { UserTx } from '../deps';
import type { PreferencesInputValue, PreferencesService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;
const DEFAULT_RADIUS = 25;
const bad = (path: string, code: string, message: string): AppError =>
  new AppError('invalid_request', message, [{ path, code }]);

type Row = typeof profilePreferences.$inferSelect;

function resolveLocations(
  input: NonNullable<PreferencesInputValue['locations']>,
  stored: readonly PreferredLocation[],
): PreferredLocation[] {
  return input.map((l, i) => {
    // A place taken over from the start page comes from the big list (T-869 D5). The short list here may
    // not know it, so an unchanged text keeps its coordinates.
    const same = stored.find((s) => s.text === l.text);
    if (same) return { ...same, radiusMiles: l.radiusMiles ?? DEFAULT_RADIUS };
    const parsed = parseLocation(l.text);
    if (!parsed)
      throw bad(`locations.${String(i)}`, 'unrecognized_location', 'Unrecognized US location');
    return { ...parsed, radiusMiles: l.radiusMiles ?? DEFAULT_RADIUS };
  });
}

/** Names go to ids through the normalized company name; an id must exist. Returns ids and the names we could not match. */
async function resolveCompanies(
  tx: Tx,
  ids: readonly string[],
  names: readonly string[],
): Promise<{ ids: string[]; unresolved: string[] }> {
  const found = new Set<string>();
  if (ids.length > 0) {
    const rows = await tx
      .select({ id: companies.id })
      .from(companies)
      .where(inArray(companies.id, [...ids]));
    for (const r of rows) found.add(r.id);
    if (found.size !== new Set(ids).size) {
      throw bad('excludedCompanyIds', 'invalid_reference', 'A referenced company does not exist');
    }
  }
  const unresolved: string[] = [];
  const normalized = names
    .map((n) => [n, normalizeCompanyName(n)] as const)
    .filter(([, n]) => n !== '');
  if (normalized.length > 0) {
    const rows = await tx
      .select({ id: companies.id, normalized: companies.normalizedName })
      .from(companies)
      .where(inArray(companies.normalizedName, [...new Set(normalized.map(([, n]) => n))]));
    const byName = new Map(rows.map((r) => [r.normalized ?? '', r.id]));
    for (const [original, n] of normalized) {
      const id = byName.get(n);
      if (id) found.add(id);
      else unresolved.push(original);
    }
  }
  // T-894 D4: several companies can share a name now; the exclusion keeps all of them.
  return { ids: await widenCompanyIds(tx, [...found]), unresolved };
}

async function view(
  tx: Tx,
  profileId: string,
  row: Row | undefined,
  unresolved: string[],
): Promise<Preferences> {
  const excludedIds = row?.excludedCompanyIds ?? [];
  const excluded =
    excludedIds.length === 0
      ? []
      : await tx
          .select({ id: companies.id, name: companies.name })
          .from(companies)
          .where(inArray(companies.id, excludedIds));
  const locations = ((row?.locations as PreferredLocation[] | null) ?? []).map((l) => ({
    text: l.text,
    kind: l.kind,
    city: l.city,
    region: l.region,
    country: l.country,
    resolved: l.resolved,
    radiusMiles: l.radiusMiles,
  }));
  return {
    profileId,
    compFloor: row?.compFloor ?? null,
    compTarget: row?.compTarget ?? null,
    compCurrency: row?.compCurrency ?? 'USD',
    compBasis: (row?.compBasis as 'base' | 'total' | null) ?? 'base',
    locations,
    workModes: (row?.workModes ?? []) as Preferences['workModes'],
    workTypes: (row?.workTypes ?? []) as Preferences['workTypes'],
    relocationOk: row?.relocationOk ?? null,
    careerStage: (row?.careerStage ?? null) as Preferences['careerStage'],
    graduation: row?.graduationMonth ?? null,
    companySizes: (row?.companySizes ?? []) as Preferences['companySizes'],
    industries: row?.industries ?? [],
    excludedCompanies: excluded,
    unresolvedCompanyNames: unresolved,
    visaSponsorshipNeeded: row?.visaSponsorshipNeeded ?? null,
    startDate: row?.startDate ?? null,
  };
}

const MATCH_INPUTS = [
  'compFloor',
  'compTarget',
  'compCurrency',
  'compBasis',
  'locations',
  'workModes',
  'workTypes',
  'relocationOk',
  'companySizes',
  'industries',
  'excludedCompanyIds',
  'visaSponsorshipNeeded',
  'startDate',
] as const satisfies readonly (keyof Row)[];

/** True when no stored preference changed (the comparison is on the stored values, as read). */
export function samePreferences(a: Row, b: Row): boolean {
  return MATCH_INPUTS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}

async function load(tx: Tx, profileId: string): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(profilePreferences)
    .where(eq(profilePreferences.profileId, profileId));
  return row;
}

export function createPreferencesService(): PreferencesService {
  return {
    async get(tx, _userId, profileId) {
      return view(db(tx), profileId, await load(db(tx), profileId), []);
    },
    async put(txh, userId, profileId, input) {
      const tx = db(txh);
      const floor = input.compFloor ?? null;
      const target = input.compTarget ?? null;
      if (!compRangeValid(floor, target))
        throw bad('compFloor', 'floor_above_target', 'Floor is above target');
      const before = await load(tx, profileId);
      const stored = (before?.locations as PreferredLocation[] | null) ?? [];
      const locations = resolveLocations(input.locations ?? [], stored);
      const { ids, unresolved } = await resolveCompanies(
        tx,
        input.excludedCompanyIds ?? [],
        input.excludedCompanyNames ?? [],
      );
      const values = {
        compFloor: floor,
        compTarget: target,
        compCurrency: input.compCurrency ?? 'USD',
        compBasis: input.compBasis ?? 'base',
        locations,
        workModes: [...new Set(input.workModes ?? [])],
        workTypes: [...new Set(input.workTypes ?? before?.workTypes ?? [])],
        relocationOk: input.relocationOk ?? null,
        careerStage:
          input.careerStage === undefined ? (before?.careerStage ?? null) : input.careerStage,
        graduationMonth:
          input.graduation === undefined ? (before?.graduationMonth ?? null) : input.graduation,
        companySizes: [...new Set(input.companySizes ?? [])],
        industries: [...new Set((input.industries ?? []).map((s) => s.trim()))],
        excludedCompanyIds: ids,
        visaSponsorshipNeeded: input.visaSponsorshipNeeded ?? null,
        startDate: input.startDate ?? null,
      };
      await tx
        .insert(profilePreferences)
        .values({ userId, profileId, ...values })
        .onConflictDoUpdate({ target: profilePreferences.profileId, set: values });
      const after = await load(tx, profileId);
      // T-705 D1: a real change asks for a fresh match; an unchanged save does not.
      if (before === undefined || after === undefined || !samePreferences(before, after))
        await requestMatchRefresh(tx, userId, [profileId]);
      return view(tx, profileId, after, unresolved);
    },
  };
}
