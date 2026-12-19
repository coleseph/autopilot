import { describe, expect, it } from 'vitest';
import {
  createGeoIndex,
  parseLocations,
  placeNamesNeeded,
  type GeoPlace,
  type RemoteType,
} from './locations.js';

const P = (
  id: string,
  name: string,
  region: string | null,
  country: string,
  population: number,
  lat = 0,
  lon = 0,
): GeoPlace => ({
  id,
  name,
  asciiName: name,
  region,
  country,
  lat,
  lon,
  population,
});
const PLACES = [
  P('nyc', 'New York', 'US-NY', 'US', 8_800_000, 40.71, -74.0),
  P('sf', 'San Francisco', 'US-CA', 'US', 870_000, 37.77, -122.42),
  P('sj', 'San Jose', 'US-CA', 'US', 1_000_000, 37.34, -121.89),
  P('la', 'Los Angeles', 'US-CA', 'US', 3_900_000, 34.05, -118.24),
  P('sea', 'Seattle', 'US-WA', 'US', 750_000, 47.61, -122.33),
  P('aus', 'Austin', 'US-TX', 'US', 960_000, 30.27, -97.74),
  P('ausmn', 'Austin', 'US-MN', 'US', 26_000, 43.67, -92.97),
  P('bos', 'Boston', 'US-MA', 'US', 650_000, 42.36, -71.06),
  P('camma', 'Cambridge', 'US-MA', 'US', 118_000, 42.37, -71.11),
  P('camuk', 'Cambridge', 'GB-ENG', 'GB', 145_000, 52.2, 0.12),
  P('chi', 'Chicago', 'US-IL', 'US', 2_700_000, 41.88, -87.63),
  P('dc', 'Washington', 'US-DC', 'US', 690_000, 38.9, -77.04),
  P('wash', 'Washington', 'US-PA', 'US', 13_000, 40.17, -80.25),
  P('pdx', 'Portland', 'US-OR', 'US', 650_000, 45.52, -122.68),
  P('pme', 'Portland', 'US-ME', 'US', 68_000, 43.66, -70.26),
  P('lon', 'London', 'GB-ENG', 'GB', 8_900_000, 51.51, -0.13),
  P('lonon', 'London', 'CA-ON', 'CA', 400_000, 42.98, -81.25),
  P('tor', 'Toronto', 'CA-ON', 'CA', 2_900_000, 43.65, -79.38),
  P('dub', 'Dublin', null, 'IE', 1_200_000, 53.35, -6.26),
  P('ber', 'Berlin', null, 'DE', 3_600_000, 52.52, 13.4),
  P('par', 'Paris', null, 'FR', 2_100_000, 48.86, 2.35),
  P('partx', 'Paris', 'US-TX', 'US', 25_000, 33.66, -95.56),
  P('den', 'Denver', 'US-CO', 'US', 710_000, 39.74, -104.99),
  P('atl', 'Atlanta', 'US-GA', 'US', 500_000, 33.75, -84.39),
  P('mia', 'Miami', 'US-FL', 'US', 440_000, 25.76, -80.19),
  P('blr', 'Bengaluru', 'IN-KA', 'IN', 8_400_000, 12.97, 77.59),
];
const geo = createGeoIndex(
  PLACES.map((p) => (p.id === 'blr' ? { ...p, altNames: ['Bangalore'] } : p)),
);

interface Expect {
  readonly remote: RemoteType | null;
  readonly rows: ReadonlyArray<readonly [string | null, string | null, string | null, RemoteType]>; // city, region, country, kind
}

const CASES: ReadonlyArray<readonly [string[], Expect]> = [
  [['San Francisco, CA'], { remote: 'onsite', rows: [['San Francisco', 'US-CA', 'US', 'onsite']] }],
  [
    ['San Francisco, California'],
    { remote: 'onsite', rows: [['San Francisco', 'US-CA', 'US', 'onsite']] },
  ],
  [['New York, NY'], { remote: 'onsite', rows: [['New York', 'US-NY', 'US', 'onsite']] }],
  [['NYC'], { remote: 'onsite', rows: [['New York', 'US-NY', 'US', 'onsite']] }],
  [['SF Bay Area'], { remote: 'onsite', rows: [['San Francisco', 'US-CA', 'US', 'onsite']] }],
  [['Seattle, WA'], { remote: 'onsite', rows: [['Seattle', 'US-WA', 'US', 'onsite']] }],
  [['Seattle'], { remote: 'onsite', rows: [['Seattle', 'US-WA', 'US', 'onsite']] }],
  [['Austin, TX'], { remote: 'onsite', rows: [['Austin', 'US-TX', 'US', 'onsite']] }],
  [['Austin'], { remote: 'onsite', rows: [['Austin', 'US-TX', 'US', 'onsite']] }],
  [['Austin, MN'], { remote: 'onsite', rows: [['Austin', 'US-MN', 'US', 'onsite']] }],
  [['Remote'], { remote: 'remote', rows: [[null, null, null, 'remote']] }],
  [['Remote, US'], { remote: 'remote', rows: [[null, null, 'US', 'remote']] }],
  [['Remote - US'], { remote: 'remote', rows: [[null, null, 'US', 'remote']] }],
  [['US-Remote'], { remote: 'remote', rows: [[null, null, 'US', 'remote']] }],
  [['United States (Remote)'], { remote: 'remote', rows: [[null, null, 'US', 'remote']] }],
  [['Remote - Canada'], { remote: 'remote', rows: [[null, null, 'CA', 'remote']] }],
  [['Anywhere'], { remote: 'remote', rows: [[null, null, null, 'remote']] }],
  [['Remote (USA)'], { remote: 'remote', rows: [[null, null, 'US', 'remote']] }],
  [
    ['San Francisco, CA (Remote)'],
    { remote: 'remote', rows: [['San Francisco', 'US-CA', 'US', 'remote']] },
  ],
  [['Hybrid - London, UK'], { remote: 'hybrid', rows: [['London', 'GB-ENG', 'GB', 'hybrid']] }],
  [['London, United Kingdom'], { remote: 'onsite', rows: [['London', 'GB-ENG', 'GB', 'onsite']] }],
  [['London'], { remote: 'onsite', rows: [['London', 'GB-ENG', 'GB', 'onsite']] }],
  [['London, Ontario, Canada'], { remote: 'onsite', rows: [['London', 'CA-ON', 'CA', 'onsite']] }],
  [['Toronto, ON'], { remote: 'onsite', rows: [['Toronto', 'CA-ON', 'CA', 'onsite']] }],
  [['Dublin, Ireland'], { remote: 'onsite', rows: [['Dublin', null, 'IE', 'onsite']] }],
  [['Berlin, Germany'], { remote: 'onsite', rows: [['Berlin', null, 'DE', 'onsite']] }],
  [['Paris, France'], { remote: 'onsite', rows: [['Paris', null, 'FR', 'onsite']] }],
  [['Paris, TX'], { remote: 'onsite', rows: [['Paris', 'US-TX', 'US', 'onsite']] }],
  [['Bangalore, India'], { remote: 'onsite', rows: [['Bengaluru', 'IN-KA', 'IN', 'onsite']] }],
  [
    ['Boston, MA; New York, NY'],
    {
      remote: 'onsite',
      rows: [
        ['Boston', 'US-MA', 'US', 'onsite'],
        ['New York', 'US-NY', 'US', 'onsite'],
      ],
    },
  ],
  [
    ['Boston, MA | Cambridge, MA'],
    {
      remote: 'onsite',
      rows: [
        ['Boston', 'US-MA', 'US', 'onsite'],
        ['Cambridge', 'US-MA', 'US', 'onsite'],
      ],
    },
  ],
  [
    ['Multiple locations: Chicago, IL; Denver, CO'],
    {
      remote: 'onsite',
      rows: [
        ['Chicago', 'US-IL', 'US', 'onsite'],
        ['Denver', 'US-CO', 'US', 'onsite'],
      ],
    },
  ],
  [
    ['San Francisco, CA, New York, NY'],
    {
      remote: 'onsite',
      rows: [
        ['San Francisco', 'US-CA', 'US', 'onsite'],
        ['New York', 'US-NY', 'US', 'onsite'],
      ],
    },
  ],
  [
    ['Atlanta or Miami'],
    {
      remote: 'onsite',
      rows: [
        ['Atlanta', 'US-GA', 'US', 'onsite'],
        ['Miami', 'US-FL', 'US', 'onsite'],
      ],
    },
  ],
  [
    ['Remote or San Francisco'],
    {
      remote: 'onsite',
      rows: [
        [null, null, null, 'remote'],
        ['San Francisco', 'US-CA', 'US', 'onsite'],
      ],
    },
  ],
  [
    ['Remote | Denver, CO (Hybrid)'],
    {
      remote: 'remote',
      rows: [
        [null, null, null, 'remote'],
        ['Denver', 'US-CO', 'US', 'hybrid'],
      ],
    },
  ],
  [['Washington, DC'], { remote: 'onsite', rows: [['Washington', 'US-DC', 'US', 'onsite']] }],
  [['Washington, D.C.'], { remote: 'onsite', rows: [['Washington', 'US-DC', 'US', 'onsite']] }],
  [['Portland, OR'], { remote: 'onsite', rows: [['Portland', 'US-OR', 'US', 'onsite']] }],
  [['Portland, Maine'], { remote: 'onsite', rows: [['Portland', 'US-ME', 'US', 'onsite']] }],
  [['EMEA'], { remote: null, rows: [[null, null, null, 'remote']] }],
  [['Narnia, ZZ'], { remote: 'onsite', rows: [['Narnia', null, null, 'onsite']] }],
  [['On-site - Chicago, IL'], { remote: 'onsite', rows: [['Chicago', 'US-IL', 'US', 'onsite']] }],
  [
    ['Los Angeles, CA / Remote'],
    {
      remote: 'onsite',
      rows: [
        ['Los Angeles', 'US-CA', 'US', 'onsite'],
        [null, null, null, 'remote'],
      ],
    },
  ],
  [['Greater Boston Area'], { remote: 'onsite', rows: [['Boston', 'US-MA', 'US', 'onsite']] }],
  [['  '], { remote: null, rows: [] }],
  [[], { remote: null, rows: [] }],
];

describe('parseLocations', () => {
  it.each(CASES)('%j', (raw, expected) => {
    const got = parseLocations({ raw }, geo);
    expect(got.locations.map((l) => [l.city, l.region, l.country, l.kind])).toEqual(
      expected.rows.map((r) => [...r]),
    );
    expect(got.remoteType).toBe(expected.remote);
  });

  it('geocodes a resolved place and leaves an unknown one without coordinates', () => {
    const sf = parseLocations({ raw: ['San Francisco, CA'] }, geo).locations[0];
    expect(sf).toMatchObject({ geoPlaceId: 'sf', lat: 37.77, lon: -122.42 });
    const nowhere = parseLocations({ raw: ['Narnia, ZZ'] }, geo).locations[0];
    expect(nowhere).toMatchObject({ geoPlaceId: null, lat: null, lon: null });
  });

  it('lets the connector workplace type win over the text', () => {
    expect(
      parseLocations({ raw: ['San Francisco, CA'], workplace: 'hybrid' }, geo).remoteType,
    ).toBe('hybrid');
    expect(parseLocations({ raw: ['Remote'], workplace: 'onsite' }, geo).remoteType).toBe('onsite');
  });

  it('uses description cues only to fill a missing type', () => {
    expect(
      parseLocations({ raw: [], description: 'This is a fully remote role.' }, geo).remoteType,
    ).toBe('remote');
    expect(
      parseLocations({ raw: ['Austin, TX'], description: 'This is a fully remote role.' }, geo)
        .remoteType,
    ).toBe('onsite');
    expect(parseLocations({ raw: [], title: 'Engineer (Remote)' }, geo).remoteType).toBe('remote');
  });

  it('prefers the other parts country for an ambiguous city', () => {
    const got = parseLocations({ raw: ['Cambridge', 'London, UK'] }, geo).locations[0];
    expect(got?.country).toBe('GB');
  });

  it('keeps at most 20 locations', () => {
    const raw = Array.from({ length: 30 }, (_, i) => `Town${String(i)}, TX`);
    expect(parseLocations({ raw }, geo).locations).toHaveLength(20);
  });
});

describe('placeNamesNeeded', () => {
  it('lists the city names to look up', () => {
    expect(placeNamesNeeded(['Boston, MA; New York, NY', 'Remote, US']).sort()).toEqual([
      'boston',
      'new york',
    ]);
  });
});
