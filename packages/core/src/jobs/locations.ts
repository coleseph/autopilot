/**
 * Location parsing, offline geocoding and remote type (T-306 section 3.3). Pure: the gazetteer
 * arrives through a GeoIndex built from geo_places, so nothing leaves the system.
 */
import {
  CA_PROVINCES,
  CITY_ALIASES,
  COUNTRIES,
  REGION_GROUPS,
  US_STATES,
  WORK_MODE_WORDS,
} from './locations.data.js';

export type LocationKind = 'onsite' | 'hybrid' | 'remote';
export type RemoteType = LocationKind;

export interface GeoPlace {
  readonly id: string;
  readonly name: string;
  readonly asciiName: string;
  /** ISO 3166-2 subdivision code such as US-CA, or null. */
  readonly region: string | null;
  readonly country: string;
  readonly lat: number;
  readonly lon: number;
  readonly population: number;
}

export interface GeoIndex {
  /** Places whose folded ascii name or alternate name equals `name` (already folded). */
  find(name: string): readonly GeoPlace[];
}

export const EMPTY_GEO: GeoIndex = { find: () => [] };
export const MAX_LOCATIONS = 20;

export interface JobLocation {
  readonly raw: string;
  readonly city: string | null;
  readonly region: string | null;
  readonly country: string | null;
  readonly geoPlaceId: string | null;
  readonly lat: number | null;
  readonly lon: number | null;
  readonly kind: LocationKind;
}

/** Lowercase, accent-folded, punctuation-light form used for every gazetteer key. */
export function foldPlace(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function createGeoIndex(
  places: readonly (GeoPlace & { altNames?: readonly string[] })[],
): GeoIndex {
  const map = new Map<string, GeoPlace[]>();
  const add = (key: string, p: GeoPlace) => {
    const k = foldPlace(key);
    if (k === '') return;
    const list = map.get(k) ?? [];
    if (!list.includes(p)) list.push(p);
    map.set(k, list);
  };
  for (const p of places) {
    add(p.asciiName, p);
    add(p.name, p);
    for (const a of p.altNames ?? []) add(a, p);
  }
  return { find: (name) => map.get(name) ?? [] };
}

interface Part {
  raw: string;
  mode: LocationKind | null;
  city: string | null;
  region: string | null;
  country: string | null;
  group: string | null;
}

/** `folded` is the foldPlace form: two letters are a code, longer tokens a full name. */
const CITY_STATE_NAMES = new Set(['new york', 'washington']);
const stateCode = (folded: string): string | null => {
  const up = folded.toUpperCase();
  if (up.length === 2 && Object.hasOwn(US_STATES, up)) return up;
  for (const [code, name] of Object.entries(US_STATES)) if (name === folded) return code;
  return null;
};
const provinceCode = (folded: string): string | null => {
  const up = folded.toUpperCase();
  if (up.length === 2 && Object.hasOwn(CA_PROVINCES, up)) return up;
  for (const [code, name] of Object.entries(CA_PROVINCES)) if (name === folded) return code;
  return null;
};

function stripModes(s: string): { text: string; mode: LocationKind | null } {
  let mode: LocationKind | null = null;
  let text = s;
  for (const key of ['hybrid', 'onsite', 'remote'] as const) {
    if (WORK_MODE_WORDS[key].test(text)) {
      mode ??= key;
      text = text.replace(new RegExp(WORK_MODE_WORDS[key].source, 'gi'), ' ');
    }
  }
  return { text, mode };
}

function splitRaw(raw: string): string[] {
  return raw
    .replace(/^\s*(multiple|various|several)\s+locations?\s*[:-]?/i, '')
    .replace(/\+\s*\d+\s+more/gi, '')
    .split(/[;|\n]|\s\/\s|\/(?=\s*[A-Za-z])|\s+or\s+|\s+and\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** Parses one "chunk" (no ; | / or) into parts, pairing city tokens with their state or country. */
function parseChunk(chunk: string): Part[] {
  const { text, mode } = stripModes(chunk);
  const cleaned = text
    .replace(/[()[\]]/g, ' ')
    .replace(/\s[-–—]\s/g, ',')
    .replace(/(^|\W)[-–—](\W|$)/g, '$1,$2')
    .replace(/[-–—]+\s*$/, '')
    .replace(/^\s*[-–—]+/, '');
  const tokens = cleaned
    .split(',')
    .map((t) => t.replace(/\s+/g, ' ').trim())
    .filter((t) => t !== '');
  const parts: Part[] = [];
  let open: Part | null = null;
  const start = (city: string | null): Part => {
    const p: Part = { raw: chunk.trim(), mode, city, region: null, country: null, group: null };
    parts.push(p);
    open = p;
    return p;
  };
  for (const tok of tokens) {
    const folded = foldPlace(tok);
    const current = open as Part | null;
    const attachable = current !== null && current.group === null && current.country === null;
    const st = stateCode(folded);
    if (attachable && current.region === null && st !== null) {
      current.region = `US-${st}`;
      current.country = 'US';
      continue;
    }
    const pv = provinceCode(folded);
    if (attachable && current.region === null && pv !== null && st === null) {
      current.region = `CA-${pv}`;
      current.country = 'CA';
      continue;
    }
    const bare = folded.replace(/^(greater|metro)\s+/, '').replace(/\s+(metro )?(area|metro)$/, '');
    const alias = CITY_ALIASES[folded] ?? CITY_ALIASES[bare];
    if (alias === undefined && bare !== folded) {
      start(bare);
      continue;
    }
    if (alias !== undefined) {
      const p = start(alias[0]);
      p.region = alias[1];
      p.country = alias[2];
      continue;
    }
    const country = COUNTRIES[folded];
    const group = REGION_GROUPS[folded];
    if (group !== undefined) {
      const p = start(null);
      p.group = folded;
      continue;
    }
    if (country !== undefined) {
      if (
        current !== null &&
        current.group === null &&
        (current.country === null || current.country === country)
      ) {
        current.country = country;
      } else {
        const p = start(null);
        p.country = country;
      }
      continue;
    }
    // A two-letter token that is no state, province or country (a typo or a foreign code) is noise.
    if (attachable && /^[a-z]{2}$/.test(folded)) continue;
    if (st !== null && !attachable && !CITY_STATE_NAMES.has(folded)) {
      const p = start(null);
      p.region = `US-${st}`;
      p.country = 'US';
      continue;
    }
    if (folded === 'anywhere' || folded === 'worldwide' || folded === 'global') {
      start(null).mode = 'remote';
      continue;
    }
    start(folded);
  }
  if (parts.length === 0 && mode !== null) {
    parts.push({ raw: chunk.trim(), mode, city: null, region: null, country: null, group: null });
  }
  // A mode word applies to every part of its chunk.
  for (const p of parts) p.mode = mode ?? p.mode;
  return parts;
}

/** Folded city names the gazetteer must be asked about for these strings. */
export function placeNamesNeeded(rawLocations: readonly string[]): string[] {
  const names = new Set<string>();
  for (const raw of rawLocations) {
    for (const chunk of splitRaw(raw))
      for (const p of parseChunk(chunk)) if (p.city !== null) names.add(p.city);
  }
  return [...names];
}

function pick(
  places: readonly GeoPlace[],
  part: Part,
  contextCountries: ReadonlySet<string>,
): GeoPlace | null {
  if (places.length === 0) return null;
  const byPop = (list: readonly GeoPlace[]) =>
    [...list].sort((a, b) => b.population - a.population);
  if (part.region !== null) {
    const inRegion = places.filter((p) => p.region === part.region);
    const first = byPop(inRegion)[0];
    if (first !== undefined) return first;
  }
  if (part.country !== null) {
    const inCountry = places.filter((p) => p.country === part.country);
    const first = byPop(inCountry)[0];
    if (first !== undefined) return first;
    return null;
  }
  const countries = new Set(places.map((p) => p.country));
  const context = places.filter((p) => contextCountries.has(p.country));
  if (countries.size === 1) return byPop(places)[0] ?? null;
  if (context.length > 0 && new Set(context.map((p) => p.country)).size === 1)
    return byPop(context)[0] ?? null;
  const ranked = byPop(places);
  const top = ranked[0];
  const second = ranked[1];
  // A clearly dominant namesake wins ("London" is the UK one).
  if (top !== undefined && second !== undefined && top.population >= second.population * 5)
    return top;
  return null;
}

const titleCase = (s: string): string => s.replace(/\b([a-z])/g, (m) => m.toUpperCase());

export interface LocationInput {
  /** Raw location strings from the connector (one job may carry several). */
  readonly raw: readonly string[];
  /** The connector's structured workplace type, when it has one. */
  readonly workplace?: RemoteType | null | undefined;
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
}

export interface ParsedLocations {
  readonly locations: readonly JobLocation[];
  readonly remoteType: RemoteType | null;
}

const DESCRIPTION_CUE = 2_000;

function descriptionCue(description: string | null | undefined): RemoteType | null {
  const head = (description ?? '').slice(0, DESCRIPTION_CUE);
  if (
    /\b(fully|100%|completely|entirely)\s+remote\b|\bremote[- ]first\b|\bthis (is a )?(fully )?remote (role|position|job)\b|\bremote[- ]friendly\b/i.test(
      head,
    )
  )
    return 'remote';
  if (
    /\bhybrid (role|position|schedule|work|model)\b|\b[1-4] days? (a|per) week (in|at) (the )?office\b/i.test(
      head,
    )
  )
    return 'hybrid';
  return null;
}

/** Parses the strings, geocodes against the gazetteer and decides the job's remote type. */
export function parseLocations(input: LocationInput, geo: GeoIndex = EMPTY_GEO): ParsedLocations {
  const parts = input.raw.flatMap((raw) => splitRaw(raw).flatMap(parseChunk));
  const titleMode = stripModes(input.title ?? '').mode;
  const contextCountries = new Set(
    parts.map((p) => p.country).filter((c): c is string => c !== null),
  );
  const modeOfJob: RemoteType | null =
    input.workplace ??
    inferRemoteType(parts) ??
    titleMode ??
    descriptionCue(input.description) ??
    null;
  const rows: JobLocation[] = [];
  const seen = new Set<string>();
  for (const p of parts) {
    const kind: LocationKind = p.mode ?? modeOfJob ?? 'onsite';
    let row: JobLocation;
    if (p.group !== null) {
      row = {
        raw: p.raw,
        city: null,
        region: null,
        country: null,
        geoPlaceId: null,
        lat: null,
        lon: null,
        kind: 'remote',
      };
    } else if (p.city === null) {
      row = {
        raw: p.raw,
        city: null,
        region: p.region,
        country: p.country,
        geoPlaceId: null,
        lat: null,
        lon: null,
        kind: p.mode ?? 'remote',
      };
    } else {
      const place = pick(geo.find(p.city), p, contextCountries);
      row = place
        ? {
            raw: p.raw,
            city: place.name,
            region: place.region,
            country: place.country,
            geoPlaceId: place.id,
            lat: place.lat,
            lon: place.lon,
            kind,
          }
        : {
            raw: p.raw,
            city: titleCase(p.city),
            region: p.region,
            country: p.country,
            geoPlaceId: null,
            lat: null,
            lon: null,
            kind,
          };
    }
    const key = `${row.city ?? ''}|${row.region ?? ''}|${row.country ?? ''}|${row.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push(row);
    if (rows.length >= MAX_LOCATIONS) break;
  }
  return { locations: rows, remoteType: modeOfJob };
}

/** The job's remote type from the parsed parts alone (section 3.3), or null. */
function inferRemoteType(parts: readonly Part[]): RemoteType | null {
  if (parts.length === 0) return null;
  const remote = parts.filter((p) => p.mode === 'remote');
  const hybrid = parts.some((p) => p.mode === 'hybrid');
  const onsite = parts.some((p) => p.mode !== 'remote' && p.mode !== 'hybrid' && p.city !== null);
  if (remote.length > 0 && !onsite) return 'remote';
  if (hybrid) return 'hybrid';
  if (parts.some((p) => p.city !== null)) return 'onsite';
  return null;
}
