/**
 * T-741 part 2 (D9): the first resume from confirmed facts, on real Postgres. Only confirmed,
 * not-never-use facts become lines, each under its entry's true kind; another person's facts never
 * appear; the file is rendered on request and nothing is stored; the download is audited.
 */
import { AppError } from '@autopilot/contracts';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { MemoryObjectStore } from '../../test/files-doubles';
import type { Database } from '../deps';
import { createDocumentsService, type DocumentsService } from './documents';

const it = originIt(vitestIt);
describe.skipIf(DATABASE_URL === undefined)('T-741 AC 2 (part 2): the first resume', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let svc: DocumentsService;
  let store: MemoryObjectStore;
  const user = randomUUID();
  const nameless = randomUUID();
  const other = randomUUID();
  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id as string;
  const item = (u: string, title: string, kind: string) =>
    one('INSERT INTO experience_items (user_id, title, kind) VALUES ($1, $2, $3) RETURNING id', [
      u,
      title,
      kind,
    ]);
  const fact = (u: string, itemId: string, text: string, verified = true, neverUse = false) =>
    one(
      `INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at, never_use)
       VALUES ($1, $2, $3, ${verified ? 'now()' : 'NULL'}, $4) RETURNING id`,
      [u, itemId, text, neverUse],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, name] of [
      [user, 'Sam Rivera'],
      [nameless, null],
      [other, 'Oli Other'],
    ] as const)
      await tdb.pool.query(
        'INSERT INTO users (id, workos_user_id, email, legal_name) VALUES ($1, $2, $3, $4)',
        [id, `w_${id}`, `${id}@example.test`, name],
      );
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    store = new MemoryObjectStore();
    svc = createDocumentsService({
      db,
      keyring: { get: () => Promise.reject(new Error('no key needed: nothing is stored')) },
      store,
    });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('with no confirmed fact: no sections, and the file is a 409 no_confirmed_facts', async () => {
    const first = await svc.firstResume(user);
    expect(first.sections).toEqual([]);
    await expect(svc.firstResumeFile(user, 'pdf')).rejects.toMatchObject({
      code: 'conflict',
      details: [{ path: 'resume', code: 'no_confirmed_facts' }],
    });
  });

  it('prints only confirmed facts, each line with its own id, under the true kind (AC 2)', async () => {
    const project = await item(user, 'Weather app', 'project');
    const club = await item(user, 'Chess club', 'volunteer');
    const f1 = await fact(user, project, 'Built a weather app with two classmates.');
    await fact(user, project, 'Not yet confirmed by the person.', false);
    await fact(user, project, 'Marked never use.', true, true);
    const f2 = await fact(user, club, 'Ran the Friday table for new members.');
    const theirs = await item(other, 'Their project', 'project');
    await fact(other, theirs, 'Somebody else wrote this.');

    const first = await svc.firstResume(user);
    expect(new Map(first.sections.map((s) => [s.title, s.kind]))).toEqual(
      new Map([
        ['Weather app', 'project'],
        ['Chess club', 'volunteer'],
      ]),
    );
    const lines = first.sections.flatMap((s) => s.lines.map((l) => l.factId)).sort();
    expect(lines).toEqual([f1, f2].sort());
    expect(JSON.stringify(first)).not.toContain('Somebody else');
    expect(JSON.stringify(first)).not.toContain('never use');
    expect(first.sections.every((s) => s.kind !== 'role')).toBe(true);
    expect(first.leftOut).toEqual([]);
  });

  it('renders a PDF and a Word file on request, stores nothing, and audits the download', async () => {
    const filesBefore = await tdb.pool.query('SELECT 1 FROM files WHERE user_id = $1', [user]);
    const pdf = await svc.firstResumeFile(user, 'pdf');
    expect(Buffer.from(pdf.contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    const docx = await svc.firstResumeFile(user, 'docx');
    expect(docx.sha256).not.toBe(pdf.sha256);
    expect(store.objects.size).toBe(0);
    const filesAfter = await tdb.pool.query('SELECT 1 FROM files WHERE user_id = $1', [user]);
    expect(filesAfter.rowCount).toBe(filesBefore.rowCount);
    const arts = await tdb.pool.query('SELECT 1 FROM artifacts WHERE user_id = $1', [user]);
    expect(arts.rowCount).toBe(0);
    const audits = await tdb.pool.query<{ target_type: string }>(
      "SELECT target_type FROM audit_events WHERE user_id = $1 AND action = 'resume.base_downloaded'",
      [user],
    );
    expect(audits.rows).toHaveLength(2);
  });

  it('an account without a name is a 409 name_missing', async () => {
    const e = await item(nameless, 'Project', 'project');
    await fact(nameless, e, 'Wrote a small game.');
    const err = await svc.firstResumeFile(nameless, 'pdf').catch((x: unknown) => x);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ details: [{ path: 'resume', code: 'name_missing' }] });
  });

  it('a deleted fact is gone from the next resume', async () => {
    const before = await svc.firstResume(user);
    const gone = before.sections[0]?.lines[0]?.factId ?? '';
    await tdb.pool.query('DELETE FROM experience_facts WHERE id = $1', [gone]);
    const after = await svc.firstResume(user);
    expect(after.sections.flatMap((s) => s.lines.map((l) => l.factId))).not.toContain(gone);
  });
});
