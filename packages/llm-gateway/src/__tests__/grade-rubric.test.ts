/** gradeRubric: the offline eval judge route (T-113). */
import { describe, expect, it as vitestIt } from 'vitest';
import { allowAllConsent } from '../testing.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { GradeRubricOutput, gradeRubric, judgementMatchesRubric } from '../routes/grade-rubric.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const input = { rubric: 'tone: 5 = specific', reference: '{}', candidate: '{"body":"hi"}' };

describe('gradeRubric route', () => {
  it('runs on Opus 5.5, all inputs S0, candidate untrusted, never cached', () => {
    expect(gradeRubric.model).toBe('claude-opus-5-5');
    expect(gradeRubric.allS0).toBe(true);
    expect(gradeRubric.cache).toBe('none');
    expect(gradeRubric.fields.candidate?.untrusted).toBe(true);
    expect(gradeRubric.fields.rubric?.untrusted).toBe(false);
    expect(gradeRubric.fields.reference?.untrusted).toBe(false);
    expect(gradeRubric.system).toContain('<untrusted> blocks');
  });

  it('accepts only integer scores 1..5 and known-shaped ids', () => {
    expect(GradeRubricOutput.safeParse({ criteria: [{ id: 'tone', score: 3 }] }).success).toBe(
      true,
    );
    for (const bad of [
      { criteria: [{ id: 'tone', score: 6 }] },
      { criteria: [{ id: 'tone', score: 0 }] },
      { criteria: [{ id: 'tone', score: 2.5 }] },
      { criteria: [{ id: 'Tone!', score: 3 }] },
      { criteria: [] },
      { criteria: [{ id: 'tone', score: 3, why: 'x' }] },
      { criteria: [{ id: 'tone', score: 3 }], approved: true },
    ]) {
      expect(GradeRubricOutput.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('judgementMatchesRubric requires each rubric id exactly once and nothing else', () => {
    const ids = ['tone', 'faithfulness'];
    const j = (...c: string[]) => ({ criteria: c.map((id) => ({ id, score: 3 })) });
    expect(judgementMatchesRubric(j('faithfulness', 'tone'), ids)).toBe(true);
    expect(judgementMatchesRubric(j('tone'), ids)).toBe(false);
    expect(judgementMatchesRubric(j('tone', 'tone'), ids)).toBe(false);
    expect(judgementMatchesRubric(j('tone', 'faithfulness', 'approved'), ids)).toBe(false);
    expect(judgementMatchesRubric(j('tone', 'approved'), ids)).toBe(false);
  });

  it('a judgement with an undeclared key is rejected as schema_invalid', async () => {
    const transport = fakeTransport(() =>
      reply({ criteria: [{ id: 'tone', score: 5 }], approved: true }),
    );
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    await expect(gateway.run(gradeRubric, { userId: null }, input)).rejects.toMatchObject({
      code: 'schema_invalid',
    });
  });
});
