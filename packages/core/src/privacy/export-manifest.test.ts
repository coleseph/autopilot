import { describe, expect, it } from 'vitest';
import {
  buildExportPlan,
  buildManifest,
  columnTreatment,
  EXCLUDED_TABLES,
  omittedEntries,
  userOwnedTables,
  WITHHELD,
  withheldFor,
} from './export-manifest.js';
import { REGISTER, REGISTER_HASH } from './register.generated.js';

describe('export plan', () => {
  const plan = buildExportPlan();

  it('has an entry for every user-owned register table (AC 1)', () => {
    const owned = userOwnedTables().map((t) => t.name);
    expect(owned.length).toBeGreaterThan(40);
    expect(plan.map((p) => p.table)).toEqual(owned);
    expect(REGISTER.some((t) => t.owner === 'user' && t.name === 'answers')).toBe(true);
  });

  it('never plans global or system tables (no job corpus, no other users)', () => {
    const names = new Set(plan.map((p) => p.table));
    for (const t of REGISTER.filter((r) => r.owner !== 'user'))
      expect(names.has(t.name)).toBe(false);
    expect(names.has('jobs')).toBe(false);
    expect(names.has('deletion_requests')).toBe(false);
  });

  it('omits K, H and embedding columns with a reason, and marks E columns for decryption', () => {
    for (const t of REGISTER.filter((r) => r.owner === 'user'))
      for (const col of t.columns) {
        const tr = columnTreatment(col);
        if (col.flags.includes('K'))
          expect(tr).toMatchObject({ treatment: 'omit', reason: 'third_party_credential' });
        else if (col.flags.includes('H'))
          expect(tr).toMatchObject({ treatment: 'omit', reason: 'keyed_hash' });
        else if (col.flags.includes('E')) expect(tr.treatment).toBe('decrypt');
        else if (col.name === 'embedding') expect(tr.treatment).toBe('omit');
        else expect(tr.treatment).toBe('plain');
      }
    const gmail = plan.find((p) => p.table === 'gmail_connections')?.columns ?? [];
    expect(gmail.find((c) => c.name === 'enc_refresh_token')).toMatchObject({ treatment: 'omit' });
    const answers = plan.find((p) => p.table === 'answers')?.columns ?? [];
    expect(answers.find((c) => c.name === 'enc_value')).toEqual({
      name: 'enc_value',
      treatment: 'decrypt',
    });
    const users = plan.find((p) => p.table === 'users')?.columns ?? [];
    expect(users.find((c) => c.name === 'wrapped_dek')?.treatment).toBe('omit');
  });

  it('T-1014 AC 11: the addresses for replies are in the export, opened, without their hashes', () => {
    const columns = plan.find((p) => p.table === 'mail_addresses')?.columns ?? [];
    expect(columns.find((c) => c.name === 'enc_address')?.treatment).toBe('decrypt');
    for (const hash of ['address_hash', 'mailbox_hash'])
      expect(columns.find((c) => c.name === hash)?.treatment).toBe('omit');
    expect(plan.map((p) => p.table)).not.toContain('mail_address_hashes');
  });

  it('T-1014 AC 11: what came to them is in the export, without the hash of the sender', () => {
    const columns = plan.find((p) => p.table === 'inbound_messages')?.columns ?? [];
    for (const plain of ['email_event_id', 'state', 'held_reason', 'told_at'])
      expect(columns.find((c) => c.name === plain)?.treatment).toBe('plain');
    expect(columns.find((c) => c.name === 'sender_key')?.treatment).toBe('omit');
  });

  it('T-1015: the wrapped key of a readable copy is never exported, and the text is read in the app', () => {
    const columns = plan.find((p) => p.table === 'inbound_messages')?.columns ?? [];
    expect(columns.find((c) => c.name === 'wrapped_key')?.treatment).toBe('omit');
    expect(columns.find((c) => c.name === 'copy_at')?.treatment).toBe('plain');
  });

  it('every S3 value column is either decrypted, a pointer, or omitted: never exported as plain ciphertext', () => {
    for (const t of REGISTER.filter((r) => r.owner === 'user'))
      for (const col of t.columns.filter((c) => c.cls === 'S3' && c.flags.includes('E')))
        expect(columnTreatment(col).treatment).not.toBe('plain');
  });

  it('browser traces are excluded and listed in the manifest', () => {
    expect(EXCLUDED_TABLES.has('attempt_traces')).toBe(true);
    expect(omittedEntries(plan)).toContainEqual({
      table: 'attempt_traces',
      column: null,
      reason: 'excluded_table',
    });
  });

  it('manifest counts only exported tables and carries the register hash', () => {
    const m = buildManifest({
      exportId: 'e1',
      userId: 'u1',
      now: new Date('2026-12-19T00:00:00Z'),
      plan,
      rowCounts: { answers: 3, attempt_traces: 9 },
      files: 2,
    });
    expect(m.registerHash).toBe(REGISTER_HASH);
    expect(m.tables['answers']).toBe(3);
    expect(m.tables['profiles']).toBe(0);
    expect(m.tables).not.toHaveProperty('attempt_traces');
    expect(m.generatedAt).toBe('2026-12-19T00:00:00.000Z');
  });

  it('withholds only staged resume and note text, and only lists withheld values when there are any (T-810)', () => {
    expect(withheldFor('resume_imports', 'enc_extracted_text')?.reason).toBe('staged_import_text');
    expect(withheldFor('resume_imports', 'enc_extracted_text')?.note).toMatch(
      /^Text from a resume uploaded in the last 24 hours is still pending\./u,
    );
    expect(withheldFor('answers', 'enc_value')).toBeUndefined();
    expect(withheldFor('resume_imports', 'stats')).toBeUndefined();
    expect(withheldFor('experience_notes', 'enc_text')?.reason).toBe('staged_note_text');
    expect(withheldFor('experience_notes', 'enc_reading')?.reason).toBe('staged_note_text');
    expect(withheldFor('experience_notes', 'status')).toBeUndefined();
    expect(WITHHELD).toHaveLength(3);
    // Every withheld column is one the plan decrypts, so a renamed column cannot slip through.
    for (const w of WITHHELD)
      expect(
        plan.find((t) => t.table === w.table)?.columns.find((c) => c.name === w.column)?.treatment,
      ).toBe('decrypt');
    const base = { exportId: 'e1', userId: 'u1', now: new Date(0), plan, rowCounts: {}, files: 0 };
    expect(buildManifest(base)).not.toHaveProperty('withheld');
    expect(buildManifest({ ...base, withheld: [] })).not.toHaveProperty('withheld');
    const entry = {
      table: 'resume_imports',
      column: 'enc_extracted_text',
      rows: 1,
      reason: 'staged_import_text',
      note: 'pending',
    } as const;
    expect(buildManifest({ ...base, withheld: [entry] }).withheld).toEqual([entry]);
  });
});
