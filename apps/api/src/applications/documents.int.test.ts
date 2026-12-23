/**
 * T-704 part 2 rendered resume files on real Postgres (watchdog conditions 1 to 6): owner only,
 * one sealed file per distinct content even under a race (the loser's object is deleted), a header
 * change renders a new file and keeps the old one, the approval fingerprint covers the header, and
 * every render and download is audited with ids only.
 */
import { AppError } from '@autopilot/contracts';
import { UserKey } from '@autopilot/crypto';
import {
  APPROVAL_INPUTS,
  approvalIsCurrent,
  createDataAccess,
  type DataAccess,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryObjectStore } from '../../test/files-doubles';
import type { Database } from '../deps';
import { createDocumentsService, type DocumentsService } from './documents';

describe.skipIf(DATABASE_URL === undefined)('T-704 part 2 rendered resume files', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let svc: DocumentsService;
  let store: MemoryObjectStore;
  const user = randomUUID();
  const other = randomUUID();
  const keys = new Map<string, UserKey>();
  const keyFor = (u: string): UserKey => {
    let k = keys.get(u);
    if (k === undefined) {
      k = new UserKey(u, 1, randomBytes(32));
      keys.set(u, k);
    }
    return k;
  };
  let fact = '';
  let job = '';
  let phoneIntent = '';

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id as string;
  const resume = () => ({
    summary: null,
    sections: [
      {
        roleId: 'r1',
        header: {
          title: 'Engineer',
          employer: 'Acme',
          startDate: '2021-03',
          endDate: null,
          isCurrent: true,
        },
        bullets: [{ text: 'Moved the order service to PostgreSQL.', factIds: [fact] }],
      },
    ],
    skills: ['PostgreSQL'],
  });
  /** An application with a draft, moved to `state` the way applyTransition does. */
  const newApp = async (state = 'awaiting_review') => {
    const id = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id",
      [user, job],
    );
    await tdb.pool.query(
      `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
       UPDATE applications SET state = '${state}' WHERE id = '${id}';
       INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
       VALUES ('${user}', '${id}', 'queued', '${state}', 'x', 'system'); COMMIT;`,
    );
    await tdb.pool.query(
      `INSERT INTO application_drafts (user_id, application_id, resume, cited_fact_ids)
       VALUES ($1, $2, $3::jsonb, ARRAY[$4]::uuid[])`,
      [user, id, JSON.stringify(resume()), fact],
    );
    return id;
  };
  const rows = async (text: string, values: unknown[]) =>
    (await tdb.pool.query<Record<string, unknown>>(text, values)).rows;
  /** What the approve transition stores (the row was moved to approved directly in newApp). */
  const stampApproval = (app: string) =>
    data.withUserTx(user, (tx) =>
      tx.execute(
        sql`UPDATE applications a SET approval_inputs = ${APPROVAL_INPUTS} WHERE a.id = ${app}`,
      ),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    for (const [id, mail] of [
      [user, 'sam@example.test'],
      [other, 'o@example.test'],
    ] as const)
      await tdb.pool.query(
        'INSERT INTO users (id, workos_user_id, email, legal_name) VALUES ($1, $2, $3, $4)',
        [id, `w_${id}`, mail, 'Sam Rivera'],
      );
    fact = await one('INSERT INTO experience_facts (user_id, text) VALUES ($1, $2) RETURNING id', [
      user,
      'Moved the order service to PostgreSQL.',
    ]);
    job = await one(
      "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Engineer', $1::jsonb, 'dz') RETURNING id",
      [JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const intent = (key: string) =>
      one(
        "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ($1, 1, $1, 'low', 'S2', 'text') RETURNING id",
        [key],
      );
    const emailIntent = await intent('email');
    phoneIntent = await intent('phone');
    await tdb.pool.query(
      'INSERT INTO answers (user_id, intent_id, value) VALUES ($1, $2, $3), ($1, $4, $5)',
      [user, emailIntent, 'sam@example.test', phoneIntent, '555-0100'],
    );
    data = createDataAccess({ connectionString: url, max: 4 });
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    store = new MemoryObjectStore();
    svc = createDocumentsService({
      db,
      keyring: { get: (u: string) => Promise.resolve(keyFor(u)) },
      store,
    });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('renders a PDF and a DOCX, sealed under the user key, one artifact each (AC 1, 2)', async () => {
    const app = await newApp();
    const pdf = await svc.resumeFile(user, app, 'pdf');
    expect(pdf.mimeType).toBe('application/pdf');
    expect(Buffer.from(pdf.contentBase64, 'base64').subarray(0, 5).toString()).toBe('%PDF-');
    const docx = await svc.resumeFile(user, app, 'docx');
    expect(docx.sha256).not.toBe(pdf.sha256);
    const again = await svc.resumeFile(user, app, 'pdf');
    expect(again.sha256).toBe(pdf.sha256);

    const arts = await rows(
      'SELECT a.content_sha256, a.fact_ids, f.dek_encrypted, f.object_key FROM artifacts a JOIN files f ON f.id = a.file_id WHERE a.application_id = $1',
      [app],
    );
    expect(arts).toHaveLength(2);
    for (const a of arts) {
      expect(a['dek_encrypted']).toBe(true);
      expect(a['fact_ids']).toEqual([fact]);
      // The stored object is ciphertext: it never starts with the PDF or ZIP magic.
      const sealed = await store.get('clean', a['object_key'] as string);
      expect(
        Buffer.from(sealed ?? [])
          .subarray(0, 4)
          .toString(),
      ).not.toMatch(/^(%PDF|PK)/);
    }
    const audits = await rows(
      "SELECT action, reason, target_type FROM audit_events WHERE user_id = $1 AND action LIKE 'artifact.%' ORDER BY created_at",
      [user],
    );
    expect(audits.filter((r) => r['action'] === 'artifact.rendered')).toHaveLength(2);
    expect(audits.filter((r) => r['action'] === 'artifact.downloaded')).toHaveLength(3);
    expect(new Set(audits.map((r) => r['target_type']))).toEqual(new Set(['file']));
  });

  it('another user’s application is 404, and nothing is rendered for them (condition 1)', async () => {
    const app = await newApp();
    await expect(svc.resumeFile(other, app, 'pdf')).rejects.toMatchObject({ code: 'not_found' });
    expect(await rows('SELECT 1 FROM artifacts WHERE application_id = $1', [app])).toHaveLength(0);
  });

  it('two racing requests record one artifact and leave no orphan object (condition 2)', async () => {
    const app = await newApp();
    const before = store.objects.size;
    const [a, b] = await Promise.all([
      svc.resumeFile(user, app, 'pdf'),
      svc.resumeFile(user, app, 'pdf'),
    ]);
    expect(a.sha256).toBe(b.sha256);
    const arts = await rows('SELECT file_id FROM artifacts WHERE application_id = $1', [app]);
    expect(arts).toHaveLength(1);
    const files = await rows(
      "SELECT id FROM files WHERE user_id = $1 AND purpose = 'artifact' AND id NOT IN (SELECT file_id FROM artifacts WHERE file_id IS NOT NULL)",
      [user],
    );
    expect(files).toHaveLength(0);
    expect(store.objects.size).toBe(before + 1);
  });

  it('a changed phone renders a new file and keeps the old one; the approval no longer holds (conditions 3, 4)', async () => {
    const app = await newApp('approved');
    await stampApproval(app);
    const current = () => data.withUserTx(user, (tx) => approvalIsCurrent(tx, app));
    expect(await current()).toBe(true);
    const first = await svc.resumeFile(user, app, 'pdf');
    await tdb.pool.query('UPDATE answers SET value = $3 WHERE user_id = $1 AND intent_id = $2', [
      user,
      phoneIntent,
      '555-0199',
    ]);
    expect(await current()).toBe(false);
    const second = await svc.resumeFile(user, app, 'pdf');
    expect(second.sha256).not.toBe(first.sha256);
    expect(await rows('SELECT 1 FROM artifacts WHERE application_id = $1', [app])).toHaveLength(2);
  });

  it('a renamed account voids an approval (condition 4)', async () => {
    const app = await newApp('approved');
    await stampApproval(app);
    const current = () => data.withUserTx(user, (tx) => approvalIsCurrent(tx, app));
    expect(await current()).toBe(true);
    await tdb.pool.query("UPDATE users SET legal_name = 'Sam R. Rivera' WHERE id = $1", [user]);
    expect(await current()).toBe(false);
    await tdb.pool.query("UPDATE users SET legal_name = 'Sam Rivera' WHERE id = $1", [user]);
  });

  it('a draft past the render bounds is refused with its code, and nothing is stored (condition 5)', async () => {
    const app = await newApp();
    const long = {
      ...resume(),
      sections: [
        {
          ...resume().sections[0],
          bullets: Array.from({ length: 300 }, () => ({ text: 'Ran it.', factIds: [fact] })),
        },
      ],
    };
    await tdb.pool.query(
      'UPDATE application_drafts SET resume = $2::jsonb WHERE application_id = $1',
      [app, JSON.stringify(long)],
    );
    const err = await svc.resumeFile(user, app, 'pdf').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).details?.[0]).toEqual({ path: 'resume', code: 'too_many_pages' });
    expect(await rows('SELECT 1 FROM artifacts WHERE application_id = $1', [app])).toHaveLength(0);
  });
});
