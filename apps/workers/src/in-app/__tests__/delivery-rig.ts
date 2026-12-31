/** Tests only (T-969 part 3b): what the delivery needs around `in-app-rig.ts`, and a reader of the copy. */
import { randomUUID } from 'node:crypto';
import { LocalKms, SharedCopyKeyService, UserKeyring, type SharedCopyKey } from '@autopilot/crypto';
import { createWrappedKeyStore, encryptField, saveApplicationAnswer } from '@autopilot/db';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type { InAppSendDeps } from '@autopilot/sending';
import type { InAppRig } from './in-app-rig.js';
import { sharedWriter } from '@autopilot/sending';

const trace = testTraceOrigin();

interface CopyRow {
  readonly id: string;
  readonly org: string;
  readonly enc: Buffer;
  readonly wrapped: Buffer;
  readonly files: string[];
  readonly digest: string;
  readonly draftVersion: number;
}

export interface Sender {
  readonly deps: InAppSendDeps;
  /** Everything the attempts stored, by object key. */
  readonly objects: Map<string, Uint8Array>;
  /** A draft the renderer accepts, and the person's name. */
  readonly writeResume: (id: string, bullet?: string) => Promise<void>;
  /** The next `n` transactions that delivered roll back at the end, as when the process dies. */
  readonly failCommits: (n: number) => void;
  readonly beforePut: (fn: () => Promise<void>) => void;
  readonly counts: (id: string) => Promise<Record<string, number>>;
  readonly open: (
    id: string,
  ) => Promise<{ json: string; pdf: Buffer; row: CopyRow; stored: string }>;
  readonly plant: (id: string) => Promise<string[]>;
  /** What the answer step stores for the other fields: the resume on file, and self-ID choices. */
  readonly answerRest: (id: string, selfId: string) => Promise<string[]>;
  readonly snapshot: (id: string) => Promise<unknown>;
  readonly killSwitch: () => Promise<unknown>;
  readonly audits: (id: string) => Promise<string[]>;
}

/** The parts of the delivery that differ per test, read when they are used: the engine registers once. */
export const forwarded = (
  deps: () => InAppSendDeps,
): Pick<InAppSendDeps, 'data' | 'keys' | 'copyKeys' | 'store'> => ({
  data: { withUserTx: (user, fn) => deps().data.withUserTx(user, fn) },
  keys: { get: (user) => deps().keys.get(user) },
  copyKeys: { create: (org, copy) => deps().copyKeys.create(org, copy) },
  store: { put: (key, sealed) => deps().store.put(key, sealed) },
});

const resumeOf = (role: string, fact: string, bullet: string) => ({
  summary: null,
  sections: [
    {
      roleId: role,
      header: {
        title: 'Backend engineer',
        employer: 'Initech',
        startDate: '2020-01',
        endDate: null,
        isCurrent: true,
      },
      bullets: [{ text: bullet, factIds: [fact] }],
    },
  ],
  skills: ['TypeScript'],
});

function readerOf(
  r: InAppRig,
  copyKeys: SharedCopyKeyService,
  objects: Map<string, Uint8Array>,
): Pick<Sender, 'open' | 'counts' | 'snapshot' | 'audits'> {
  const count = async (text: string, id: string) =>
    (await r.q<{ n: number }>(`SELECT count(*)::int AS n FROM ${text}`, [id]))[0]?.n ?? -1;
  const fileOf = (key: SharedCopyKey, objectKey: string): Buffer => {
    const sealed = objects.get(objectKey);
    if (sealed === undefined) throw new Error('the copy names an object that was never stored');
    return Buffer.from(key.openFile(objectKey.split('/').at(-1) ?? '', sealed));
  };
  return {
    open: async (id) => {
      const [row] = await r.q<CopyRow & { stored: string }>(
        `SELECT s.id, s.org_id AS org, s.enc_payload AS enc, s.wrapped_key AS wrapped, s.file_keys AS files,
                s.payload_digest AS digest, d.draft_version AS "draftVersion", to_jsonb(s)::text AS stored
           FROM application_receipts d JOIN shared_applications s ON s.id = d.copy_id
          WHERE d.application_id = $1`,
        [id],
      );
      if (row === undefined) throw new Error('no copy');
      const key = await copyKeys.open(row.org, row.id, row.wrapped);
      const [file] = row.files;
      return {
        json: key.openPayload(row.enc),
        pdf: file === undefined ? Buffer.alloc(0) : fileOf(key, file),
        row,
        stored: row.stored,
      };
    },
    counts: async (id) => ({
      copies: await count(
        `shared_applications WHERE org_id = (SELECT e.org_id FROM employer_jobs e
           JOIN applications a ON a.job_id = e.job_id WHERE a.id = $1)`,
        id,
      ),
      receipts: await count('application_receipts WHERE application_id = $1', id),
      delivered: await count(
        `audit_events WHERE target_id = $1::text AND action = 'application.delivered'`,
        id,
      ),
      submitted: await count(
        `application_events WHERE application_id = $1 AND event = 'submit_succeeded'`,
        id,
      ),
    }),
    snapshot: (id) => r.q('SELECT * FROM application_snapshots WHERE application_id = $1', [id]),
    audits: async (id) =>
      (
        await r.q<{ action: string }>(
          'SELECT action FROM audit_events WHERE target_id = $1::text',
          [id],
        )
      ).map((a) => a.action),
  };
}

function writerOf(r: InAppRig): Pick<Sender, 'writeResume' | 'plant'> {
  return {
    writeResume: async (id, bullet = 'Built the billing service') => {
      await r.q(`UPDATE users SET legal_name = 'Dana Example' WHERE id = $1`, [r.user]);
      const [fact] = await r.q<{ id: string }>(
        'SELECT id FROM experience_facts WHERE user_id = $1 LIMIT 1',
        [r.user],
      );
      const f = fact?.id ?? '';
      await r.q(
        `UPDATE application_drafts SET resume = $2::jsonb,
                version = version + CASE WHEN resume = '{}'::jsonb THEN 0 ELSE 1 END
          WHERE application_id = $1`,
        [id, JSON.stringify(resumeOf(f, f, bullet))],
      );
    },
    plant: async (id) => {
      await r.q(
        `UPDATE matches SET score = 87, explanation = 'PLANTED-FIT-REASON', lane_reasons = ARRAY['PLANTED-LANE-REASON']
          WHERE id = (SELECT match_id FROM applications WHERE id = $1)`,
        [id],
      );
      await r.q(`INSERT INTO experience_facts (user_id, text) VALUES ($1, 'PLANTED-UNUSED-FACT')`, [
        r.user,
      ]);
      return ['PLANTED-FIT-REASON', 'PLANTED-LANE-REASON', 'PLANTED-UNUSED-FACT', 'my-old-resume'];
    },
  };
}

interface Field {
  readonly signature: string;
  readonly intent: string;
}

async function uploadedResume(r: InAppRig): Promise<string> {
  const id = randomUUID();
  await r.q(
    `INSERT INTO files (id, user_id, purpose, object_key, original_filename, mime_sniffed, size_bytes, sha256, scan_status)
     VALUES ($1, $2, 'resume', $3, 'my-old-resume.docx', 'application/pdf', 10, $4, 'clean')`,
    [id, r.user, `users/${r.user}/${id}`, 'a'.repeat(64)],
  );
  return `file:${id}`;
}

/** One self-ID choice, encrypted under the person's key as the onboarding stores it. */
async function selfIdAnswer(
  r: InAppRig,
  keys: UserKeyring,
  intent: string,
  value: string,
): Promise<string> {
  const id = randomUUID();
  await r.q(
    `INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type)
     VALUES ($1, 1, $1, 'risky', 'S3', 'single_select') ON CONFLICT DO NOTHING`,
    [intent],
  );
  const ref = { userId: r.user, table: 'answers', column: 'enc_value', rowId: id };
  const sealed = encryptField(await keys.get(r.user), ref, value);
  await r.q(
    `INSERT INTO answers (id, user_id, intent_id, enc_value, confirmed_at)
     SELECT $1, $2, q.id, $3, now() FROM question_intents q WHERE q.key = $4 LIMIT 1`,
    [id, r.user, Buffer.from(sealed), intent],
  );
  return `answer:${id}`;
}

const restOf =
  (r: InAppRig, keys: UserKeyring): Sender['answerRest'] =>
  async (id, selfId) => {
    const fields = await r.q<Field>(
      `SELECT f ->> 'signature' AS signature, f ->> 'knownIntent' AS intent
         FROM applications a JOIN jobs j ON j.id = a.job_id
         JOIN form_schemas s ON s.id = j.form_schema_id, jsonb_array_elements(s.schema -> 'fields') f
        WHERE a.id = $1 AND f ->> 'knownIntent' <> 'email'`,
      [id],
    );
    for (const { signature, intent } of fields) {
      const answerRef =
        intent === 'resume' ? await uploadedResume(r) : await selfIdAnswer(r, keys, intent, selfId);
      await r.asWorker((tx) =>
        saveApplicationAnswer(tx, {
          trace,
          userId: r.user,
          applicationId: id,
          fieldSignature: signature,
          intentKey: intent,
          decision: 'stored',
          status: 'ready',
          answerRef,
          value: null,
          factIds: [],
          validatorReport: { source: 'test' },
          promptVersion: null,
        }),
      );
    }
    return fields.filter((f) => f.intent !== 'resume').map((f) => f.signature);
  };

/** The emergency stop is one row for everyone, so each test starts with it off. */
const setKill = (r: InAppRig, on: boolean) =>
  r.q(
    `INSERT INTO feature_flags (key, default_value) VALUES ('auto.kill', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET default_value = EXCLUDED.default_value`,
    [String(on)],
  );

/** The worker's stand-ins for KMS and the bucket, and this person's data key. */
export async function senderOf(r: InAppRig): Promise<Sender> {
  const kms = new LocalKms();
  const keys = new UserKeyring({
    kms,
    wrappingKeyId: kms.createKey(),
    store: createWrappedKeyStore(r.data),
  });
  await keys.provision(r.user);
  await setKill(r, false);
  const copyKeys = new SharedCopyKeyService(kms, kms.createKey());
  const objects = new Map<string, Uint8Array>();
  let failures = 0;
  let hook: () => Promise<void> = () => Promise.resolve();
  const deps: InAppSendDeps = {
    data: {
      withUserTx: (user, fn) =>
        r.data.withUserTx(user, async (tx) => {
          const out = await fn(tx);
          if (failures > 0 && (out as { kind?: string } | undefined)?.kind === 'sent') {
            failures -= 1;
            throw new Error('the process died before the commit');
          }
          return out;
        }),
    },
    keys,
    copyKeys,
    store: sharedWriter(async (key, sealed) => {
      await hook();
      objects.set(key, sealed);
    }),
    deployment: { env: 'prod', isProd: true, reasons: [] },
    logger: { info: () => undefined, warn: () => undefined },
  };
  return {
    deps,
    objects,
    failCommits: (n) => {
      failures = n;
    },
    beforePut: (fn) => {
      hook = fn;
    },
    killSwitch: () => setKill(r, true),
    answerRest: restOf(r, keys),
    ...writerOf(r),
    ...readerOf(r, copyKeys, objects),
  };
}
