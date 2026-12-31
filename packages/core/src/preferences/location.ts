/**
 * Location parsing and offline geocoding (T-204). US tech market (doc 03): a built-in gazetteer of
 * metros, no network call, so nothing about where a user wants to live leaves the system.
 */
export interface Geo {
  lat: number;
  lng: number;
}

export interface ParsedLocation {
  text: string;
  kind: 'remote' | 'city' | 'state';
  city: string | null;
  region: string | null;
  country: 'US';
  geo: Geo | null;
  /** False when the place is not in the gazetteer, so radius matching is unavailable for it. */
  resolved: boolean;
}

const STATES: Record<string, string> = {
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming',
};
const STATE_BY_NAME = new Map(
  Object.entries(STATES).map(([code, name]) => [name.toLowerCase(), code]),
);

/** [city, state, lat, lng] */
const CITIES: readonly [string, string, number, number][] = [
  ['San Francisco', 'CA', 37.7749, -122.4194],
  ['San Jose', 'CA', 37.3382, -121.8863],
  ['Mountain View', 'CA', 37.3861, -122.0839],
  ['Palo Alto', 'CA', 37.4419, -122.143],
  ['Oakland', 'CA', 37.8044, -122.2712],
  ['Los Angeles', 'CA', 34.0522, -118.2437],
  ['San Diego', 'CA', 32.7157, -117.1611],
  ['Sacramento', 'CA', 38.5816, -121.4944],
  ['Seattle', 'WA', 47.6062, -122.3321],
  ['Bellevue', 'WA', 47.6101, -122.2015],
  ['Portland', 'OR', 45.5152, -122.6784],
  ['Denver', 'CO', 39.7392, -104.9903],
  ['Boulder', 'CO', 40.015, -105.2705],
  ['Salt Lake City', 'UT', 40.7608, -111.891],
  ['Phoenix', 'AZ', 33.4484, -112.074],
  ['Las Vegas', 'NV', 36.1699, -115.1398],
  ['Austin', 'TX', 30.2672, -97.7431],
  ['Dallas', 'TX', 32.7767, -96.797],
  ['Houston', 'TX', 29.7604, -95.3698],
  ['Chicago', 'IL', 41.8781, -87.6298],
  ['Minneapolis', 'MN', 44.9778, -93.265],
  ['Detroit', 'MI', 42.3314, -83.0458],
  ['Columbus', 'OH', 39.9612, -82.9988],
  ['Atlanta', 'GA', 33.749, -84.388],
  ['Miami', 'FL', 25.7617, -80.1918],
  ['Tampa', 'FL', 27.9506, -82.4572],
  ['Raleigh', 'NC', 35.7796, -78.6382],
  ['Charlotte', 'NC', 35.2271, -80.8431],
  ['Nashville', 'TN', 36.1627, -86.7816],
  ['Washington', 'DC', 38.9072, -77.0369],
  ['Arlington', 'VA', 38.8816, -77.091],
  ['Baltimore', 'MD', 39.2904, -76.6122],
  ['Philadelphia', 'PA', 39.9526, -75.1652],
  ['Pittsburgh', 'PA', 40.4406, -79.9959],
  ['New York', 'NY', 40.7128, -74.006],
  ['Brooklyn', 'NY', 40.6782, -73.9442],
  ['Boston', 'MA', 42.3601, -71.0589],
  ['Cambridge', 'MA', 42.3736, -71.1097],
  ['Providence', 'RI', 41.824, -71.4128],
  ['Hartford', 'CT', 41.7658, -72.6734],
];
const CITY_INDEX = new Map(
  CITIES.map(([c, s, lat, lng]) => [`${c.toLowerCase()}|${s}`, { c, s, lat, lng }]),
);
const CITY_ONLY = new Map<string, string[]>();
for (const [c, s] of CITIES)
  CITY_ONLY.set(c.toLowerCase(), [...(CITY_ONLY.get(c.toLowerCase()) ?? []), s]);
const ALIASES: Record<string, string> = {
  sf: 'san francisco',
  nyc: 'new york',
  la: 'los angeles',
  dc: 'washington',
  atx: 'austin',
};

const clean = (s: string): string =>
  s.normalize('NFKC').replace(/\s+/g, ' ').replace(/[.]/g, '').trim();

/** A US place with the fields a given kind does not have left empty. */
function place(
  text: string,
  kind: ParsedLocation['kind'],
  fields: Partial<Pick<ParsedLocation, 'city' | 'region' | 'geo' | 'resolved'>> = {},
): ParsedLocation {
  return {
    text,
    kind,
    city: null,
    region: null,
    country: 'US',
    geo: null,
    resolved: true,
    ...fields,
  };
}

/** A whole state by its two letters, as its full name would be parsed. */
export function stateLocation(code: string): ParsedLocation | null {
  const name = STATES[code];
  return name === undefined ? null : place(name, 'state', { region: code });
}

/**
 * Parses "Remote", "Austin, TX", "Austin TX", "SF", "New York", "California" into a structured place.
 * Returns null for text that is empty or not a US place at all.
 */
export function parseLocation(input: string): ParsedLocation | null {
  const text = clean(input);
  if (text === '' || text.length > 100) return null;
  const lower = text.toLowerCase();
  if (/^(remote|work from home|wfh)(\s*[-,(]?\s*(us|usa|united states)\)?)?$/.test(lower)) {
    return place(text, 'remote');
  }
  const stateCode = text.length === 2 ? text.toUpperCase() : STATE_BY_NAME.get(lower);
  if (stateCode && STATES[stateCode]) {
    return place(text, 'state', { region: stateCode });
  }
  const m = /^(.+?)(?:,\s*|\s+)([A-Za-z]{2}|[A-Za-z ]{4,})$/.exec(text);
  let cityPart = ALIASES[lower] ?? lower;
  let state: string | null = null;
  if (m) {
    const maybe = (m[2] ?? '').trim();
    const code = maybe.length === 2 ? maybe.toUpperCase() : STATE_BY_NAME.get(maybe.toLowerCase());
    if (code && STATES[code]) {
      state = code;
      const head = (m[1] ?? '').trim().toLowerCase();
      cityPart = ALIASES[head] ?? head;
    }
  }
  const states = CITY_ONLY.get(cityPart);
  const hit = state
    ? CITY_INDEX.get(`${cityPart}|${state}`)
    : states?.length === 1
      ? CITY_INDEX.get(`${cityPart}|${states[0] ?? ''}`)
      : undefined;
  if (hit) {
    return place(text, 'city', {
      city: hit.c,
      region: hit.s,
      geo: { lat: hit.lat, lng: hit.lng },
    });
  }
  if (state) {
    const name = cityPart.replace(/\b\w/g, (ch) => ch.toUpperCase());
    return place(text, 'city', { city: name, region: state, resolved: false });
  }
  return null;
}

const EARTH_MILES = 3958.8;

export function distanceMiles(a: Geo, b: Geo): number {
  const rad = (d: number): number => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.sqrt(h));
}

export interface PreferredLocation extends ParsedLocation {
  radiusMiles: number;
}

/** Whether a job location is inside any preferred location: same state for state entries, within the radius for cities. */
export function locationMatches(
  preferred: readonly PreferredLocation[],
  job: ParsedLocation,
): boolean {
  return preferred.some((p) => {
    if (p.kind === 'remote' || job.kind === 'remote') return p.kind === job.kind;
    if (p.kind === 'state') return job.region === p.region;
    if (p.geo && job.geo) return distanceMiles(p.geo, job.geo) <= p.radiusMiles;
    return p.city !== null && p.city === job.city && p.region === job.region;
  });
}
