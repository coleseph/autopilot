/**
 * What the vector search may leave out for a person before anything is scored (T-831). Every rule
 * here is one the scoring already applies as a hard filter or scores as zero, widened where the
 * search cannot be exact, so a job this leaves out could not have been shown:
 *
 *  - level: a level two steps or less from one the person targets (`seniorityDistanceValue` > 0);
 *  - work mode and excluded employers: as `hardFilter`;
 *  - place: as `hardFilter` for a person who will not relocate, with a box around a city's radius;
 *  - country: a person who names places is matched to jobs in those places' country or remote ones.
 *
 * Unknown data on the job never filters; that part is the query's (packages/db match-recall.ts).
 */
import { SENIORITY_KEYS, type SeniorityKey } from '../jobs/seniority.js';
import { seniorityDistanceValue } from './components.js';
import type { SeekerFacts } from './types.js';
import { employmentTypesFor } from './work-types.js';

export interface RecallAreaSpec {
  readonly region: string;
  readonly city?: string;
  readonly box?: {
    readonly minLat: number;
    readonly maxLat: number;
    readonly minLon: number;
    readonly maxLon: number;
  };
}

export interface RecallFilterSpec {
  readonly levels?: readonly SeniorityKey[];
  readonly workModes?: readonly string[];
  /** Employment types the person's chosen work types allow (work-types.ts); absent for none chosen. */
  readonly employmentTypes?: readonly string[];
  readonly countries?: readonly string[];
  readonly areas?: readonly RecallAreaSpec[];
  readonly excludedCompanyIds?: readonly string[];
}

/** Miles in one degree of latitude; a degree of longitude is this times the cosine of the latitude. */
const MILES_PER_DEGREE = 69;
/** The box is drawn this much wider than the radius, so rounding never cuts a job off. */
const BOX_MARGIN = 1.05;

function levelBand(seeker: SeekerFacts): readonly SeniorityKey[] | undefined {
  const targets = seeker.titles.map((t) => t.seniority);
  // A title with no level is a title at any level.
  if (targets.length === 0 || targets.some((t) => t === null)) return undefined;
  const wanted = targets.filter((t): t is SeniorityKey => t !== null);
  return SENIORITY_KEYS.filter((k) => wanted.some((t) => seniorityDistanceValue(t, k) > 0));
}

function areasOf(seeker: SeekerFacts): readonly RecallAreaSpec[] | undefined {
  const places = seeker.locations.filter((l) => l.kind !== 'remote');
  if (places.length === 0) return undefined;
  const areas: RecallAreaSpec[] = [];
  for (const p of places) {
    // A place the query cannot express filters nothing: the scoring decides.
    if (p.region === null) return undefined;
    if (p.kind === 'state') {
      areas.push({ region: p.region });
      continue;
    }
    if (p.city === null) return undefined;
    if (p.geo === null) {
      areas.push({ region: p.region, city: p.city });
      continue;
    }
    const dLat = (p.radiusMiles * BOX_MARGIN) / MILES_PER_DEGREE;
    const shrink = Math.max(0.01, Math.cos((p.geo.lat * Math.PI) / 180));
    const dLon = Math.min(180, dLat / shrink);
    areas.push({
      region: p.region,
      city: p.city,
      box: {
        minLat: p.geo.lat - dLat,
        maxLat: p.geo.lat + dLat,
        minLon: p.geo.lng - dLon,
        maxLon: p.geo.lng + dLon,
      },
    });
  }
  return areas;
}

export function recallFilterFor(seeker: SeekerFacts): RecallFilterSpec {
  const levels = levelBand(seeker);
  const employmentTypes = employmentTypesFor(seeker.workTypes);
  const named = seeker.locations.filter((l) => l.kind !== 'remote');
  const areas = seeker.relocationOk === true ? undefined : areasOf(seeker);
  return {
    ...(levels === undefined ? {} : { levels }),
    ...(seeker.workModes.length === 0 ? {} : { workModes: seeker.workModes }),
    ...(employmentTypes === undefined ? {} : { employmentTypes }),
    ...(named.length === 0 ? {} : { countries: [...new Set(named.map((l) => l.country))] }),
    ...(areas === undefined ? {} : { areas }),
    ...(seeker.excludedCompanyIds.length === 0
      ? {}
      : { excludedCompanyIds: seeker.excludedCompanyIds }),
  };
}

/** A job as the search sees it. */
export interface RecallJob {
  readonly seniority: string | null;
  /** The type the posting states (source `ats`); a type only read from the title is not passed. */
  readonly employmentType?: string | null;
  readonly remoteType: string | null;
  readonly companyId: string | null;
  readonly locations: readonly {
    readonly kind: string;
    readonly city: string | null;
    readonly region: string | null;
    readonly country: string | null;
    readonly lat: number | null;
    readonly lon: number | null;
  }[];
}

function inArea(areas: readonly RecallAreaSpec[], l: RecallJob['locations'][number]): boolean {
  // job_locations holds `US-WA` or a bare `WA`; a person's area holds the bare code.
  const region = l.region?.startsWith('US-') === true ? l.region.slice(3) : l.region;
  return areas.some((a) => {
    if (a.city === undefined) return region === a.region;
    const named = l.city === a.city && region === a.region;
    if (a.box === undefined) return named;
    if (l.lat === null || l.lon === null) return named;
    return (
      l.lat >= a.box.minLat &&
      l.lat <= a.box.maxLat &&
      l.lon >= a.box.minLon &&
      l.lon <= a.box.maxLon
    );
  });
}

/** `value` is unknown, or the list is empty, or the list holds it. */
const allows = (list: readonly string[] | undefined, value: string | null): boolean =>
  list === undefined || list.length === 0 || value === null || list.includes(value);

function placeAdmits(spec: RecallFilterSpec, job: RecallJob): boolean {
  if (job.remoteType === 'remote') return true;
  const places = job.locations.filter((l) => l.kind !== 'remote');
  const { countries, areas } = spec;
  if (countries?.length && places.length > 0 && !places.some((l) => allows(countries, l.country)))
    return false;
  const us = places.filter((l) => l.country === null || l.country === 'US');
  return !(areas?.length && us.length > 0 && !us.some((l) => inArea(areas, l)));
}

/**
 * Whether the filter lets the job into the search. The reference for the SQL in packages/db
 * match-recall.ts (`eligible`), which a test compares with this job by job.
 */
export function recallAdmits(spec: RecallFilterSpec, job: RecallJob): boolean {
  if (!allows(spec.levels, job.seniority) || !allows(spec.workModes, job.remoteType)) return false;
  if (!allows(spec.employmentTypes, job.employmentType ?? null)) return false;
  const excluded = spec.excludedCompanyIds ?? [];
  if (job.companyId !== null && excluded.includes(job.companyId)) return false;
  return placeAdmits(spec, job);
}
