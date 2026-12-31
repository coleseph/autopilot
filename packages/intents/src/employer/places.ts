/**
 * Where a job is, in the register's own codes (T-968 section 4): `US-CA`, `US-NY-NYC`, or `US-*` for
 * a remote job open anywhere in the US, which counts as every US place. When the place is not exact,
 * the answer is the stricter one: a US place with no state counts as every US place, and everything
 * inside a box around New York City counts as the city.
 */

export interface JobPlace {
  /** ISO 3166-2, such as `US-NY`, or null when the gazetteer has none. */
  readonly region: string | null;
  readonly country: string;
  readonly lat: number;
  readonly lon: number;
}

export interface JobPlaces {
  readonly places: readonly JobPlace[];
  readonly remotePolicy: 'onsite' | 'hybrid' | 'remote';
  /** ISO 3166-1 codes; empty on a remote job means anywhere. */
  readonly remoteCountries: readonly string[];
}

/** The five boroughs, with a margin: a few neighbours fall inside, which is the strict side. */
const NYC = { south: 40.47, north: 40.93, west: -74.27, east: -73.69 } as const;
const inNyc = (p: JobPlace) =>
  p.region === 'US-NY' &&
  p.lat >= NYC.south &&
  p.lat <= NYC.north &&
  p.lon >= NYC.west &&
  p.lon <= NYC.east;

function codeOf(p: JobPlace): string {
  if (p.country !== 'US') return p.region ?? p.country;
  if (p.region === null) return 'US-*';
  return inNyc(p) ? 'US-NY-NYC' : p.region;
}

/** The register codes of a job's places, each once. Empty only for a job with no place yet. */
export function registerPlaces(job: JobPlaces): string[] {
  const out = new Set(job.places.map(codeOf));
  if (job.remotePolicy === 'remote') {
    if (job.remoteCountries.length === 0 || job.remoteCountries.includes('US')) out.add('US-*');
    for (const c of job.remoteCountries) if (c !== 'US') out.add(c);
  }
  return [...out];
}
