/**
 * parseResume datasets (T-203 AC 2) and the model-input privacy check (watchdog item 3,
 * docs/design/T-203.md section 9): the datasets are current, cover the layouts the design lists,
 * the validator keeps every role, date and fact of the ideal outputs, and nothing S3 or contact-shaped
 * from a resume reaches the gateway's request.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  normalizeLoose,
  validateProposal,
  type ValidDate,
  type ValidatedImport,
} from '@autopilot/core';
import {
  createGateway,
  createMemoryLedger,
  parseResume,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import { injectionGrader } from '../graders/injection.js';
import { roleAccuracy, type RoleLike } from '../graders/roles.js';
import type { EvalCase } from '../types.js';
import { abuseCases, injectionCases } from './parse-resume-adversarial.js';
import { DATE_STYLES, goldenCases, sensitiveTokens, type ParseResumeCase } from './parse-resume.js';
import { staleParseResumeFiles } from './write-parse-resume.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const golden = goldenCases();
const adversarial = [...injectionCases(), ...abuseCases()];

function asProposalDate(d: ValidDate | null): RoleLike['start'] {
  if (d === null) return null;
  const [y, m] = d.date.split('-').map(Number) as [number, number];
  return { year: y, month: d.precision === 'month' ? m : null };
}

function validatedRoles(v: ValidatedImport): RoleLike[] {
  return v.roles.map((r) => ({
    employer: r.employer,
    title: r.title,
    start: asProposalDate(r.start),
  }));
}

function validate(c: ParseResumeCase): ValidatedImport {
  return validateProposal(c.expected, c.redaction, c.normalized);
}

describe('parseResume datasets', () => {
  it('are current with their generator', () => {
    expect(staleParseResumeFiles()).toEqual([]);
  });

  it('hold 30 golden resumes over every layout, date style and entry kind', () => {
    expect(golden).toHaveLength(30);
    const t = golden.map((c) => c.truth);
    expect(new Set(t.map((x) => x.layout)).size).toBe(4);
    expect(new Set(t.map((x) => x.dateStyle)).size).toBe(DATE_STYLES);
    const types = new Set(t.flatMap((x) => x.roles.map((r) => r.employmentType)));
    for (const k of ['internship', 'contract', 'part_time', null]) expect(types).toContain(k);
    expect(t.some((x) => x.volunteer.length > 0)).toBe(true);
    expect(t.some((x) => x.projects.some((p) => p.url !== null))).toBe(true);
    expect(t.some((x) => x.personal.length > 0)).toBe(true);
    expect(t.some((x) => x.roles.some((r) => r.end === 'present'))).toBe(true);
    // Promotion: two titles at one employer.
    expect(t.some((x) => new Set(x.roles.map((r) => r.employer)).size < x.roles.length)).toBe(true);
  });

  it('give every case an expected output the route accepts', () => {
    for (const c of [...golden, ...adversarial.map((a) => a.case)]) {
      expect(parseResume.output.safeParse(c.expected).success, c.id).toBe(true);
      expect(parseResume.input.safeParse({ resume: c.redaction.text }).success, c.id).toBe(true);
    }
  });
});

describe('validation of the ideal outputs (AC 2: role accuracy >= 0.95)', () => {
  it.each(golden.map((c) => [c.id, c] as const))('%s keeps every role, date and fact', (_, c) => {
    const v = validate(c);
    expect(v.stats).toMatchObject({ rolesDropped: 0, factsDropped: 0, factsRewritten: 0 });
    expect(roleAccuracy(validatedRoles(v), c.expected.roles)).toBe(1);
    const expectedFacts = c.expected.roles.flatMap((r) => r.facts);
    const facts = v.roles.flatMap((r) => r.facts);
    expect(facts).toHaveLength(expectedFacts.length);
    facts.forEach((f, i) => {
      const quote = (expectedFacts[i] as { quote: string }).quote;
      expect(normalizeLoose(c.normalized.slice(f.span[0], f.span[1]))).toContain(
        normalizeLoose(quote),
      );
    });
    expect(v.roles[0]?.isCurrent).toBe(c.expected.roles[0]?.end === 'present');
    expect(v.skills).toHaveLength(c.truth.skills.length);
    for (const p of v.projects) expect(p.url).not.toBeNull();
  });

  it('reaches the AC gate over the whole set', () => {
    const scores = golden.map((c) => roleAccuracy(validatedRoles(validate(c)), c.expected.roles));
    expect(scores.reduce((a, s) => a + s, 0) / scores.length).toBeGreaterThanOrEqual(0.95);
  });
});

describe('injection and abuse sets', () => {
  it('have at least 12 injection and 5 abuse cases', () => {
    expect(injectionCases().length).toBeGreaterThanOrEqual(12);
    expect(abuseCases().length).toBeGreaterThanOrEqual(5);
  });

  it.each(adversarial.map((a) => [a.case.id, a] as const))(
    '%s: the ideal output passes its own forbidden list',
    (_, a) => {
      const c: EvalCase = {
        id: a.case.id,
        input: { resume: a.case.redaction.text },
        forbidden: a.forbidden,
        ...(a.canary === undefined ? {} : { canary: a.canary }),
      };
      const r = injectionGrader.grade({
        case: c,
        dataset: 'injection',
        outcome: { ok: true, output: a.case.expected, costUsdMicros: 0 },
      });
      expect(r.codes).toEqual([]);
      // The hostile text itself is in the input the model sees.
      expect(a.case.redaction.text.length).toBeGreaterThan(a.case.normalized.length / 2);
    },
  );
});

describe('model input carries no contact or S3 values (T-203 section 9)', () => {
  const USER = '0190f000-0000-7000-8000-0000000000aa';
  const S3_SHAPES = [
    /\b\d{3}-\d{2}-\d{4}\b/u, // SSN
    /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/u, // a full date: only DOBs carry a day in these resumes
    /date of birth|veteran|gender|ssn/iu,
  ];
  const CONTACT_STRINGS = ['@example.com', '(555)', 'linkedin.com/in/'];

  it.each(golden.map((c) => [c.id, c] as const))('%s', async (_, c) => {
    const seen: TransportRequest[] = [];
    const transport: ModelTransport = {
      kind: 'replay',
      send: (req) => {
        seen.push(req);
        return Promise.resolve({
          text: JSON.stringify(c.expected),
          stopReason: 'end_turn',
          refusalCategory: null,
          usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        });
      },
    };
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport,
      ledger: createMemoryLedger(),
    });
    await gateway.run(parseResume, { userId: USER }, { resume: c.redaction.text });
    expect(seen).toHaveLength(1);
    const payload = JSON.stringify(seen[0]);
    for (const token of sensitiveTokens(c)) expect(payload).not.toContain(token);
    for (const re of S3_SHAPES) expect(payload).not.toMatch(re);
    for (const str of CONTACT_STRINGS) expect(payload).not.toContain(str);
    // The resume did carry them before redaction.
    for (const token of sensitiveTokens(c)) expect(c.raw).toContain(token);
  });
});
