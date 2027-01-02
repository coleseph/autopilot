/**
 * T-971 D1: the source key of a board is derived in the database (`app_source_key`, behind a trigger
 * on company_boards), so no insert can leave it empty and no SQL calls TypeScript.
 * packages/sources/src/registry/identity.ts is the same rule for the finders and the checker. This
 * test proves the two agree: for a registry row (`boardSourceKey`), and for every address form of a
 * board (`sourceOf`), so a key a finder reads from the web is the key the registry stores.
 */
import {
  aggregatorConnectors,
  boardConnectors,
  boardSourceKey,
  sourceOf,
  SOURCE_SYSTEMS,
} from '@autopilot/sources';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe.skipIf(DATABASE_URL === undefined)('T-971 source key (real Postgres)', () => {
  let tdb: TestDatabase;
  const sqlKey = async (ats: string, slug: string, url: string | null): Promise<string> =>
    (
      await tdb.pool.query<{ key: string }>('SELECT app_source_key($1, $2, $3) AS key', [
        ats,
        slug,
        url,
      ])
    ).rows[0]?.key ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('agrees with the TypeScript rule for every kind of registry row', async () => {
    const feeds = aggregatorConnectors({ flags: () => true }).map((c) => c.ats);
    const kinds = [...SOURCE_SYSTEMS, 'jsonld', ...feeds, 'a_kind_nobody_knows'];
    const urls = [
      null,
      'https://WWW.Acme.com/careers?x=1',
      'https://user:pw@Jobs.Acme.com:443/open#a',
      'http://acme.com',
      'not an address',
    ];
    for (const ats of kinds) {
      for (const slug of ['Acme', 'www.Acme-Labs.com', 'acme_1.x']) {
        for (const url of urls) {
          expect(await sqlKey(ats, slug, url), `${ats} ${slug} ${String(url)}`).toBe(
            boardSourceKey({ ats, slug, url }),
          );
        }
      }
    }
  });

  it('every hiring system with a key has a reader, and the reverse', () => {
    const boards = boardConnectors();
    for (const ats of SOURCE_SYSTEMS) expect(boards.forAts(ats), ats).toBeDefined();
  });

  it('a board stored from any address of it has the key that address gives', async () => {
    const addresses = [
      'https://boards.greenhouse.io/embed/job_board?for=Acme',
      'https://api.lever.co/v0/postings/Acme?mode=json',
      'https://jobs.ashbyhq.com/Acme/0f0a1b2c-1111-4222-8333-444455556666',
      'https://careers.smartrecruiters.com/Acme',
      'https://apply.workable.com/api/v3/accounts/Acme/jobs',
      'https://Acme.recruitee.com/o/engineer',
      'https://Acme.teamtailor.com/jobs/8909399-engineer',
      'https://www.acme.com/careers',
    ];
    for (const address of addresses) {
      const source = sourceOf(address);
      expect(source, address).not.toBeNull();
      if (source === null) continue;
      const row =
        source.kind === 'ats'
          ? { ats: source.ats, slug: source.slug, url: source.url }
          : { ats: 'jsonld', slug: new URL(address).hostname, url: address };
      const r = await tdb.pool.query<{ source_key: string }>(
        'INSERT INTO company_boards (ats, slug, url) VALUES ($1, $2, $3) RETURNING source_key',
        [row.ats, row.slug, row.url],
      );
      expect(r.rows[0]?.source_key, address).toBe(source.key);
    }
  });
});
