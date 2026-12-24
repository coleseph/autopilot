/**
 * The worker's conversion of a listed posting's vendor form payload into the fill engine's schema
 * (T-408 §5). Only the ATS adapter converts, and anything it cannot read stores nothing.
 */
import type { JobRecord } from '@autopilot/sources';
import { describe, expect, it } from 'vitest';
import { formSchemaOf, formSchemaSignature } from './tick.js';

const base = {
  externalId: '7',
  canonicalUrl: 'https://boards.greenhouse.io/acme/jobs/7',
  title: 'Platform Engineer',
  sourceKey: 'greenhouse',
  boardId: '0190a0b0-0000-7000-8000-000000000001',
  termsFlags: {
    v: 1,
    source: 'greenhouse',
    access: 'public_api',
    automatedApply: 'allowed',
    attributionRequired: false,
    rawRetentionDays: 90,
    reviewedAt: '2026-12-19',
  },
} as const satisfies JobRecord;

const detail = {
  id: 7,
  title: 'Platform Engineer',
  questions: [
    { label: 'Email', required: true, fields: [{ name: 'email', type: 'input_text', values: [] }] },
  ],
};

describe('form schema capture at discovery (T-408, found by T-728)', () => {
  it('converts a Greenhouse detail with the adapter', () => {
    const schema = formSchemaOf({ ...base, formDetail: { ats: 'greenhouse', json: detail } });
    expect(schema).toMatchObject({ ats: 'greenhouse', source: 'api' });
    expect(schema?.fields.map((f) => f.key)).toEqual(['email']);
  });

  it('stores nothing for no payload, an ATS without a converter, or a payload that does not parse', () => {
    expect(formSchemaOf(base)).toBeNull();
    expect(formSchemaOf({ ...base, formDetail: { ats: 'lever', json: detail } })).toBeNull();
    expect(formSchemaOf({ ...base, formDetail: { ats: 'toString', json: detail } })).toBeNull();
    expect(
      formSchemaOf({ ...base, formDetail: { ats: 'greenhouse', json: { questions: 'no' } } }),
    ).toBeNull();
  });

  it('addresses a schema by its content', () => {
    const a = formSchemaOf({ ...base, formDetail: { ats: 'greenhouse', json: detail } });
    const b = formSchemaOf({
      ...base,
      externalId: '8',
      formDetail: { ats: 'greenhouse', json: { ...detail, id: 8 } },
    });
    if (a === null || b === null) throw new Error('no schema');
    expect(formSchemaSignature(a)).toMatch(/^api:[0-9a-f]{64}$/);
    expect(formSchemaSignature(a)).toBe(formSchemaSignature(b));
  });
});
