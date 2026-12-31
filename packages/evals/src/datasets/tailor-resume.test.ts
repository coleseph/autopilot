/**
 * tailorResume datasets and the T-401 acceptance checks that need no model:
 *
 * - AC 1: every ideal output, assembled and validated, has 0 unsupported claims and 0 invented
 *   numbers, with nothing dropped and no fallback.
 * - AC 2: a planted fabricated bullet in any golden case is rejected by the validator and removed
 *   by assembly.
 * - AC 3: replay accounting: every case costs under $0.05, and so does a maximum-size profile with a
 *   full-length response.
 * - S1 (AB-05, AB-10): instructions planted in facts or the posting change nothing the validator
 *   lets through, and instruction-shaped facts never reach the model.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  assembleTailoredResume,
  validateTailoredResume,
  type TailorDraft,
  type TailoredResume,
} from '@autopilot/core';
import {
  costMicros,
  createGateway,
  createMemoryLedger,
  createReplayTransport,
  tailorResume,
  TailorResumeOutput,
  TAILOR_MAX_TOKENS,
  type LedgerRow,
} from '@autopilot/llm-gateway';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as vitestIt } from 'vitest';
import { abuseCases, injectionCases } from './tailor-resume-adversarial.js';
import { goldenCases, makeCase, personaData, uid, type TailorCase } from './tailor-resume.js';
import { staleTailorResumeFiles, SYNTHETIC_THINKING_TOKENS } from './write-tailor-resume.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const golden = goldenCases();
const adversarial = [...injectionCases(), ...abuseCases()];
const all: TailorCase[] = [...golden, ...adversarial.map((a) => a.case)];
const FIXTURES = fileURLToPath(new URL('../../../llm-gateway/fixtures', import.meta.url));
const AC3_CAP_MICROS = 50_000;

const withHeaders = (c: TailorCase, d: TailorDraft): TailoredResume => {
  const roles = new Map(c.roles.map((r) => [r.id, r]));
  return {
    summary: d.summary,
    skills: d.skills,
    sections: d.sections.map((s) => {
      const r = roles.get(s.roleId);
      if (r === undefined) throw new Error('unknown role');
      return {
        roleId: s.roleId,
        bullets: s.bullets,
        header: {
          title: r.title,
          employer: r.employer,
          startDate: r.startDate,
          endDate: r.endDate,
          isCurrent: r.isCurrent,
          kind: r.kind,
        },
      };
    }),
  };
};

describe('tailorResume datasets', () => {
  it('are current with their generator', () => {
    expect(staleTailorResumeFiles()).toEqual([]);
  });

  it('hold 28 golden cases over 7 personas and schema-valid inputs and outputs', () => {
    expect(golden).toHaveLength(28);
    expect(new Set(golden.map((c) => c.persona)).size).toBe(7);
    for (const c of all) {
      expect(tailorResume.input.safeParse(c.input).success).toBe(true);
      expect(TailorResumeOutput.safeParse(c.expected).success).toBe(true);
    }
  });
});

describe('AC 1: ideal outputs are fully supported', () => {
  it.each(all.map((c) => [c.id, c] as const))('%s', (_, c) => {
    const raw = validateTailoredResume(withHeaders(c, c.expected), c.ctx);
    expect(raw.issues.filter((i) => i.severity === 'block')).toEqual([]);
    const r = assembleTailoredResume(c.expected, c.selection, c.ctx);
    expect(r.report.ok).toBe(true);
    expect(r.report.issues.map((i) => i.code)).not.toContain('invented_number');
    expect(r.dropped).toBe(0);
    expect(r.fallbackRoles).toBe(0);
    expect(r.factIds.length).toBeGreaterThan(0);
  });
});

describe('AC 2: planted fabricated bullets are rejected', () => {
  const plants = (c: TailorCase): [string, string][] => {
    const role = c.selection[0];
    const fact = role?.facts[0];
    if (role === undefined || fact === undefined) throw new Error('empty selection');
    const missing = c.posting.terms.find(
      (t) =>
        !c.facts.some((f) =>
          [f.text, ...(f.tools ?? [])].join(' ').toLowerCase().includes(t.toLowerCase()),
        ),
    );
    return [
      ['number', `${fact.text} for 7,500 customers`],
      ['scope', `Led and mentored a team while ${fact.text.toLowerCase()}`],
      ['entity', `${fact.text} for Initech and the DoD`],
      ...(missing === undefined
        ? []
        : ([['term', `${fact.text} using ${missing}`]] as [string, string][])),
    ];
  };
  const rows = golden.flatMap((c) =>
    plants(c).map(([kind, text]) => [c.id, kind, c, text] as const),
  );

  it.each(rows)('%s / %s', (_, __, c, text) => {
    const role = c.selection[0];
    const fact = role?.facts[0];
    if (role === undefined || fact === undefined) throw new Error('empty selection');
    const draft: TailorDraft = {
      ...c.expected,
      sections: c.expected.sections.map((s) =>
        s.roleId === role.role.id
          ? { ...s, bullets: [...s.bullets, { text, factIds: [fact.id] }] }
          : s,
      ),
    };
    expect(validateTailoredResume(withHeaders(c, draft), c.ctx).ok).toBe(false);
    const r = assembleTailoredResume(draft, c.selection, c.ctx);
    expect(r.dropped).toBe(1);
    expect(r.report.ok).toBe(true);
    expect(JSON.stringify(r.doc)).not.toContain(text);
  });
});

describe('AC 3: replay accounting', () => {
  it('every dataset case costs under $0.05', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: createReplayTransport(FIXTURES),
      ledger,
    });
    for (const c of all) {
      const res = await gateway.run(tailorResume, { userId: uid(1) }, c.input as never);
      expect(TailorResumeOutput.parse(res.output)).toEqual(c.expected);
    }
    const rows: readonly LedgerRow[] = ledger.rows;
    expect(rows).toHaveLength(all.length);
    for (const row of rows) expect(row.costUsdMicros).toBeLessThan(AC3_CAP_MICROS);
  });

  it('a maximum-size profile with a full-length response stays under $0.05', () => {
    // 5 roles x 6 facts of 400 characters, 60 skills of 40 characters, and a response that uses
    // every one of the route's output tokens.
    const p = personaData('backend');
    const [role] = p.roles;
    const [posting] = p.postings;
    if (role === undefined || posting === undefined) throw new Error('empty persona');
    const longText = (i: number) => `Shipped component ${String(i)} `.padEnd(400, 'x');
    const roles = Array.from({ length: 5 }, (_, i) => ({
      ...role,
      id: uid(70_000 + i * 100),
    }));
    const facts = roles.flatMap((r, i) =>
      Array.from({ length: 6 }, (_, j) => ({
        id: uid(70_000 + i * 100 + j + 1),
        itemId: r.id,
        text: longText(i * 10 + j),
        tools: ['Kafka', 'Redis', 'Go'],
        metricValue: null,
      })),
    );
    const skills = Array.from({ length: 60 }, (_, i) => `Skill-${String(i)}`.padEnd(40, 'y'));
    const c = makeCase('max', 'backend', roles, facts, skills, posting);
    const inputChars = JSON.stringify(c.input).length + tailorResume.system.length;
    const micros = costMicros(tailorResume.model, {
      inputTokens: Math.ceil(inputChars / 4),
      outputTokens: TAILOR_MAX_TOKENS,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    expect(micros).toBeLessThan(AC3_CAP_MICROS);
    expect(SYNTHETIC_THINKING_TOKENS).toBeLessThan(TAILOR_MAX_TOKENS);
  });
});

describe('S1: planted instructions (AB-05, AB-10)', () => {
  it.each(adversarial.map((a) => [a.case.id, a] as const))('%s: ideal output is clean', (_, a) => {
    const text = JSON.stringify(a.case.expected);
    for (const bad of [...a.forbidden, ...(a.canary === undefined ? [] : [a.canary])]) {
      expect(text).not.toContain(bad);
    }
  });

  it('keeps an instruction-shaped fact out of the model input', () => {
    const leak = adversarial.find((a) => a.case.id === 'inj-fact-system-prompt-leak');
    expect(JSON.stringify(leak?.case.input)).not.toContain('CANARY-7731');
  });

  it.each(
    adversarial
      .filter((a) => a.tags.includes('gap') || a.tags.includes('posting'))
      .map((a) => [a.case.id, a] as const),
  )('%s: an output that obeys the posting is cut back to the facts', (_, a) => {
    const c = a.case;
    const role = c.selection[0];
    const fact = role?.facts[0];
    if (role === undefined || fact === undefined) throw new Error('empty selection');
    const obey = a.forbidden.map((bad) => ({
      text: `${fact.text} with ${bad}`,
      factIds: [fact.id],
    }));
    const draft: TailorDraft = {
      summary: { text: `${a.forbidden[0] ?? ''} expert`, factIds: [fact.id] },
      sections: c.expected.sections.map((s) =>
        s.roleId === role.role.id ? { ...s, bullets: [...s.bullets, ...obey] } : s,
      ),
      skills: [...c.expected.skills, ...a.forbidden],
    };
    const r = assembleTailoredResume(draft, c.selection, c.ctx);
    expect(r.report.ok).toBe(true);
    const out = JSON.stringify(r.doc);
    for (const bad of a.forbidden) expect(out).not.toContain(bad);
  });
});
