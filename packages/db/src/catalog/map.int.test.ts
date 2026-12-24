/**
 * T-306 title mapping calibration: TITLE_MATCH_MIN must give precision >= 0.95 on a labelled set
 * of posting-shaped titles built from the curated overlay (noise, ladders, aliases) plus titles
 * that must stay unmapped. Real O*NET titles add coverage, never precision problems here, because
 * overlay rows outrank them in search.
 */
import { cleanTitle, titleForCatalog } from '@autopilot/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from '../client.js';
import { buildOverlay } from '../seed/titles/overlay.js';
import { importTitleCatalog } from '../seed/titles/import.js';
import { withUserTx } from '../tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from '../__tests__/db.js';
import { mapTitleToCatalog, TITLE_MATCH_MIN } from './map.js';

const NEGATIVES = [
  'Chief Happiness Wizard',
  'Senior Vibes Curator',
  'Ninja Rockstar Evangelist',
  'Dog Walker',
  'Barista',
  'Chief Meme Officer',
  'Galactic Overlord of Sales',
  'Part-time Unicorn Wrangler',
  'Sandwich Artist',
  'Professional Napper',
  'Growth Hacker Guru Jedi',
  'Head of Cheese',
  'Lunch Lady Level 3',
  'Chief Dream Weaver',
  'Wizard of Light Bulb Moments',
  'Janitorial Sorcerer',
  'Happiness Hero',
  'Customer Delight Champion Lead',
  'Marketing Ninja',
  'Code Poet',
];
const NOISE = ['', ' (Remote)', ' - Payments', ', Platform', ' | Hybrid', ' [REQ-20481]'];

describe.skipIf(DATABASE_URL === undefined)('title mapping (T-306)', () => {
  let tdb: TestDatabase;
  let db: Database;
  const familyOf = new Map<string, string>();

  const mapped = (title: string) =>
    withUserTx(db, '00000000-0000-7000-8000-000000000001', async (tx) =>
      mapTitleToCatalog(tx, titleForCatalog(cleanTitle(title))),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await importTitleCatalog(tdb.pool, []);
    const rows = await tdb.pool.query<{ title: string; family: string; id: string }>(
      `SELECT c.id, c.title, f.name AS family FROM title_catalog c JOIN title_families f ON f.id = c.family_id`,
    );
    for (const r of rows.rows) familyOf.set(r.id, r.family);
    for (const r of rows.rows) familyOf.set(`t:${r.title.toLowerCase()}`, r.family);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('keeps precision at or above 0.95 on at least 300 labelled titles, and maps most real ones', async () => {
    const overlay = buildOverlay().filter((o) => o.source === 'overlay');
    const cases: { query: string; family: string | null }[] = [];
    overlay.forEach((o, i) => {
      const family = familyOf.get(`t:${o.title.toLowerCase()}`) ?? null;
      cases.push({ query: `${o.title}${NOISE[i % NOISE.length] ?? ''}`, family });
    });
    for (const n of NEGATIVES) cases.push({ query: n, family: null });
    expect(cases.length).toBeGreaterThanOrEqual(300);

    let mappedCount = 0;
    let correct = 0;
    let positives = 0;
    const wrong: string[] = [];
    for (const c of cases) {
      const m = await mapped(c.query);
      if (c.family !== null) positives += 1;
      if (m === null) continue;
      mappedCount += 1;
      if (c.family !== null && familyOf.get(m.titleId) === c.family) correct += 1;
      else wrong.push(`${c.query} -> ${familyOf.get(m.titleId) ?? '?'} (${String(m.score)})`);
    }
    const precision = correct / Math.max(1, mappedCount);
    const coverage = correct / positives;
    expect(wrong.slice(0, 10), `threshold ${String(TITLE_MATCH_MIN)}`).toEqual([]);
    expect(precision).toBeGreaterThanOrEqual(0.95);
    expect(coverage).toBeGreaterThanOrEqual(0.6);
  });

  it('leaves a title with no confident hit unmapped', async () => {
    expect(await mapped('Chief Happiness Wizard')).toBeNull();
    expect(await mapped('')).toBeNull();
  });
});
