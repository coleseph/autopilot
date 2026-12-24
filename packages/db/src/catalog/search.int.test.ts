/**
 * T-201 integration: import the catalog into real Postgres and run the search
 * relevance set (50 queries). AC1: 'staff ml eng' ranks Staff Machine Learning
 * Engineer first. AC2: every stored title has a family.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '../client.js';
import { importTitleCatalog } from '../seed/titles/import.js';
import { readOnetTitles } from '../seed/titles/onet.js';
import { withUserTx } from '../tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from '../__tests__/db.js';
import { searchTitles } from './search.js';

/** A small O*NET sample so ranking is exercised against mixed sources. */
const OCCUPATIONS = [
  'O*NET-SOC Code\tTitle\tDescription',
  '15-1252.00\tSoftware Developers\tx',
  '15-2051.00\tData Scientists\tx',
  '15-1253.00\tSoftware Quality Assurance Analysts and Testers\tx',
  '11-3021.00\tComputer and Information Systems Managers\tx',
  '35-2014.00\tCooks, Restaurant\tx',
  '29-1141.00\tRegistered Nurses\tx',
].join('\n');
const ALTERNATE = [
  'O*NET-SOC Code\tAlternate Title\tShort Title\tSource(s)',
  '15-1252.00\tApplication Developer\t\t08',
  '15-1252.00\tSoftware Engineer\t\t08',
  '15-1252.00\tSenior Software Engineer\t\t08',
  '35-2014.00\tLine Cook\t\t08',
].join('\n');

/** [query, expected top result title] */
const RELEVANCE: ReadonlyArray<readonly [string, string]> = [
  ['staff ml eng', 'Staff Machine Learning Engineer'],
  ['sr swe', 'Senior Software Engineer'],
  ['senior software engineer', 'Senior Software Engineer'],
  ['software engineer', 'Software Engineer'],
  ['backend developer', 'Backend Developer'],
  ['back-end engineer', 'Backend Engineer'],
  ['front end engineer', 'Frontend Engineer'],
  ['full stack dev', 'Full Stack Developer'],
  ['principal software engineer', 'Principal Software Engineer'],
  ['staff software engineer', 'Staff Software Engineer'],
  ['ios dev', 'iOS Developer'],
  ['android engineer', 'Android Engineer'],
  ['ml engineer', 'Machine Learning Engineer'],
  ['machine learning engineer', 'Machine Learning Engineer'],
  ['senior machine learning engineer', 'Senior Machine Learning Engineer'],
  ['ai engineer', 'AI Engineer'],
  ['research scientist', 'Research Scientist'],
  ['applied scientist', 'Applied Scientist'],
  ['data scientist', 'Data Scientist'],
  ['senior data scientist', 'Senior Data Scientist'],
  ['data engineer', 'Data Engineer'],
  ['staff data engineer', 'Staff Data Engineer'],
  ['analytics engineer', 'Analytics Engineer'],
  ['data analyst', 'Data Analyst'],
  ['devops', 'DevOps Engineer'],
  ['dev ops engineer', 'DevOps Engineer'],
  ['site reliability engineer', 'Site Reliability Engineer'],
  ['senior sre', 'Senior Site Reliability Engineer'],
  ['cloud engineer', 'Cloud Engineer'],
  ['security engineer', 'Security Engineer'],
  ['appsec engineer', 'AppSec Engineer'],
  ['qa engineer', 'QA Engineer'],
  ['sdet', 'Software Development Engineer in Test'],
  ['product manager', 'Product Manager'],
  ['sr pm', 'Senior Product Manager'],
  ['associate product manager', 'Associate Product Manager'],
  ['group product manager', 'Group Product Manager'],
  ['technical program manager', 'Technical Program Manager'],
  ['product designer', 'Product Designer'],
  ['ux researcher', 'UX Researcher'],
  ['engineering manager', 'Engineering Manager'],
  ['director of engineering', 'Director of Engineering'],
  ['vp engineering', 'VP of Engineering'],
  ['head of product', 'Head of Product'],
  ['cto', 'Chief Technology Officer'],
  ['solutions engineer', 'Solutions Engineer'],
  ['account executive', 'Account Executive'],
  ['customer success manager', 'Customer Success Manager'],
  ['technical recruiter', 'Technical Recruiter'],
  ['product marketing manager', 'Product Marketing Manager'],
];

describe.skipIf(DATABASE_URL === undefined)('T-201 title catalog (Postgres)', () => {
  let db: TestDatabase;
  let drizzleDb: Database;
  const userId = randomUUID();
  const search = (query: string) => withUserTx(drizzleDb, userId, (tx) => searchTitles(tx, query));

  beforeAll(async () => {
    db = await createTestDatabase();
    drizzleDb = await loginDatabase(db, 'app');
    const onet = readOnetTitles({ occupations: OCCUPATIONS, alternate: ALTERNATE });
    await importTitleCatalog(db.pool, onet);
  });
  afterAll(async () => {
    await db.drop();
  });

  it.each(RELEVANCE)('search %j ranks %j first', async (query, expected) => {
    const hits = await search(query);
    expect(hits[0]?.title, JSON.stringify(hits.slice(0, 3).map((h) => h.title))).toBe(expected);
  });

  it('has 50 relevance queries', () => {
    expect(RELEVANCE).toHaveLength(50);
  });

  it('every stored title maps to a family (AC2)', async () => {
    const { rows } = await db.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM title_catalog c LEFT JOIN title_families f ON f.id = c.family_id WHERE f.id IS NULL',
    );
    expect(rows[0]?.n).toBe('0');
    const null_ = db.pool.query(
      `INSERT INTO title_catalog (title, normalized, source, attribution) VALUES ('x', 'x', 'overlay', 'x')`,
    );
    await expect(null_).rejects.toThrow(/family_id/);
  });

  it('re-importing is idempotent', async () => {
    const before = await db.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM title_catalog',
    );
    const onet = readOnetTitles({ occupations: OCCUPATIONS, alternate: ALTERNATE });
    await importTitleCatalog(db.pool, onet);
    const after = await db.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM title_catalog',
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('returns seniority and family, and tags O*NET hits for attribution', async () => {
    const hits = await search('registered nurse');
    expect(hits[0]?.title).toBe('Registered Nurses');
    expect(hits[0]?.familyName).toBe('Other: Healthcare Practitioners and Technical');
    expect(hits[0]?.attribution).toBe('onet-31.1-cc-by-4.0');
    const staff = await search('staff ml eng');
    expect(staff[0]?.seniority).toBe('staff');
  });

  it('handles empty, punctuation-only and oversized queries', async () => {
    expect(await search('   ')).toEqual([]);
    expect(await search('%%%')).toEqual([]);
    expect(await search('x'.repeat(500))).toEqual([]);
    expect(await search("'; DROP TABLE title_catalog; --")).toBeDefined();
  });

  it('uses the trigram index for candidate lookup', async () => {
    await db.pool.query('SET enable_seqscan = off');
    const { rows } = await db.pool.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN SELECT id FROM title_catalog WHERE normalized % 'software engineer'`,
    );
    expect(rows.map((r) => r['QUERY PLAN']).join('\n')).toContain(
      'title_catalog_normalized_trgm_idx',
    );
  });
});
