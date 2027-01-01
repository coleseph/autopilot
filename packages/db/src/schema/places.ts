/** Domain: places (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { doublePrecision, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';

/** geo_places (global, T-306). Retention: versioned; GeoNames cities15000 (CC BY 4.0). */
export const geoPlaces = pgTable(
  'geo_places',
  {
    id: pk(),
    name: text('name').notNull(), // S0
    asciiName: text('ascii_name').notNull(), // S0
    region: text('region'), // S0
    country: text('country').notNull(), // S0
    lat: doublePrecision('lat').notNull(), // S0
    lon: doublePrecision('lon').notNull(), // S0
    population: integer('population'), // S0
    altNames: text('alt_names').array(), // S0
    ...timestamps(),
  },
  (t) => [
    index('geo_places_ascii_region_idx').on(t.asciiName, t.region),
    index('geo_places_ascii_lower_idx').on(sql`lower(${t.asciiName})`),
    index('geo_places_ascii_country_idx').on(t.asciiName, t.country),
    uniqueIndex('geo_places_identity_key').on(
      t.asciiName,
      sql`coalesce(${t.region}, '')`,
      t.country,
      t.lat,
      t.lon,
    ),
  ],
);
