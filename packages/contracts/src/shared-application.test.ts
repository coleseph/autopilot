/**
 * T-969 AC 2, schema half (docs/design/T-969.md section 8): the employer copy is strict at every level,
 * and neither it nor any employer response schema has a key from the forbidden list.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { employerRoutes } from './employer';
import {
  EMPLOYER_FORBIDDEN_KEYS,
  isForbiddenEmployerKey,
  SharedApplicationPayload,
} from './shared-application';

/** Every property name in a JSON schema, at any depth, with whether its object refuses extra keys. */
function walk(node: unknown, out: { keys: string[]; open: string[] }, path = '$'): void {
  if (Array.isArray(node)) {
    node.forEach((n, i) => {
      walk(n, out, `${path}[${String(i)}]`);
    });
    return;
  }
  if (node === null || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (o.type === 'object' && o.properties !== undefined && o.additionalProperties !== false)
    out.open.push(path);
  if (o.properties !== null && typeof o.properties === 'object') {
    for (const k of Object.keys(o.properties)) out.keys.push(k);
  }
  for (const [k, v] of Object.entries(o)) walk(v, out, `${path}.${k}`);
}

const keysOf = (schema: z.ZodType) => {
  const out = { keys: [] as string[], open: [] as string[] };
  walk(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }), out);
  return out;
};

const valid = {
  version: 1,
  formVersionId: '0f8c1d3e-58c5-4c5b-9a43-2f7b6f1f9b10',
  candidate: { displayName: 'Ada L', email: 'ada+jobs@example.com', phone: null },
  resume: { fileName: 'resume.pdf', mimeType: 'application/pdf', sizeBytes: 1200 },
  coverText: null,
  answers: [{ key: 'lib_work_authorization', value: 'yes' }],
};

describe('SharedApplicationPayload (T-969 AC 2, schema half; D6)', () => {
  it('accepts a valid copy', () => {
    expect(SharedApplicationPayload.parse(valid)).toEqual(valid);
  });

  it('is strict at every level: an extra key anywhere is refused', () => {
    const cases: unknown[] = [
      { ...valid, fit: 90 },
      { ...valid, candidate: { ...valid.candidate, lane: 'auto' } },
      { ...valid, resume: { ...valid.resume, key: 'users/u/f' } },
      { ...valid, answers: [{ key: 'lib_x', value: 'y', factIds: [] }] },
    ];
    for (const c of cases) expect(SharedApplicationPayload.safeParse(c).success).toBe(false);
    expect(keysOf(SharedApplicationPayload).open).toEqual([]);
  });

  it('never carries a self-ID answer or the same key twice', () => {
    const selfId = { ...valid, answers: [{ key: 'selfid_gender', value: 'decline' }] };
    const twice = { ...valid, answers: [valid.answers[0], valid.answers[0]] };
    expect(SharedApplicationPayload.safeParse(selfId).success).toBe(false);
    expect(SharedApplicationPayload.safeParse(twice).success).toBe(false);
  });

  it('refuses a key that is not a native field key', () => {
    for (const key of ['question_1', 'lib_', 'LIB_x', 'lib_x y'])
      expect(
        SharedApplicationPayload.safeParse({ ...valid, answers: [{ key, value: 'v' }] }).success,
      ).toBe(false);
  });

  it('refuses a non-finite number', () => {
    const inf = { ...valid, answers: [{ key: 'lib_years', value: Number.POSITIVE_INFINITY }] };
    expect(SharedApplicationPayload.safeParse(inf).success).toBe(false);
  });

  it('has no forbidden key at any depth', () => {
    expect(keysOf(SharedApplicationPayload).keys.filter(isForbiddenEmployerKey)).toEqual([]);
  });

  it('no employer response schema has a forbidden key', () => {
    const found: string[] = [];
    let seen = 0;
    for (const [name, c] of Object.entries(employerRoutes)) {
      const { keys } = keysOf(c.response);
      seen += keys.length;
      for (const k of keys.filter(isForbiddenEmployerKey)) found.push(`${name}.${k}`);
    }
    expect(found).toEqual([]);
    // The walk really reads the response schemas.
    expect(seen).toBeGreaterThan(20);
  });
});

describe('isForbiddenEmployerKey', () => {
  it('matches each listed key, its camelCase form and keys that hold it as a part', () => {
    for (const k of EMPLOYER_FORBIDDEN_KEYS) expect(isForbiddenEmployerKey(k)).toBe(true);
    for (const k of [
      'fitScore',
      'fit_score',
      'laneReasons',
      'self-id',
      'otherApplication',
      'inbox_triage',
      'send_channel_name',
    ])
      expect(isForbiddenEmployerKey(k)).toBe(true);
  });

  it('leaves ordinary keys alone', () => {
    for (const k of [
      'displayName',
      'email',
      'formVersionId',
      'answers',
      'fitness',
      'outfit',
      'orgId',
    ])
      expect(isForbiddenEmployerKey(k)).toBe(false);
  });
});
