/**
 * The scripted responders for the rest of the core journey (T-728 D12 amendment), each driven
 * through the real gateway so the route's output schema and the ledger apply, and the output of the
 * generating routes goes through the same provenance checks as a model's.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import {
  assembleCoverLetter,
  assembleTailoredResume,
  checkComposedAnswer,
  GLOBAL_BANNED_PHRASES,
  selectFacts,
  toTailorRouteInput,
  type CitableFact,
  type ProvenanceContext,
  type SourceRole,
} from '@autopilot/core';
import {
  answerFreeText,
  classifyEmail,
  classifyIntent,
  coverLetter,
  createGateway,
  createMemoryLedger,
  extractJobFacts,
  extractKnockouts,
  extractRequirements,
  rerankMatches,
  tailorResume,
  type LlmRoute,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSystemTestTransport, FIXTURE_FAIL_MODEL, RESPONDERS } from '../src/index.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USER = '0190f000-0000-7000-8000-00000000000a';
const ROLE: SourceRole = {
  id: '0190f000-0000-7000-8000-0000000000a1',
  title: 'Senior Software Engineer',
  employer: 'Initech',
  startDate: '2019-03-01',
  endDate: null,
  isCurrent: true,
};
const FACTS: CitableFact[] = [
  {
    id: '0190f000-0000-7000-8000-0000000000b1',
    itemId: ROLE.id,
    text: 'Cut p95 latency by 40% across 12 services',
    metricValue: 40,
    tools: [],
  },
  {
    id: '0190f000-0000-7000-8000-0000000000b2',
    itemId: ROLE.id,
    text: 'Migrated billing to TypeScript and Postgres',
    metricValue: null,
    tools: ['TypeScript', 'Postgres'],
  },
];
const POSTING = { title: 'Senior Platform Engineer', company: 'Acme', terms: ['TypeScript'] };
const VOICE = { styleHints: [], bannedPhrases: [] };

const DESCRIPTION = [
  'Acme builds payments tooling.',
  'Requirements:',
  '- 5+ years of TypeScript experience',
  '- Bachelor degree in computer science preferred',
  '- Fluent English',
  'This role is on-site in Austin. We cannot offer visa sponsorship. A security clearance is required.',
].join('\n');

function run<O>(route: LlmRoute<O>, input: unknown): Promise<{ output: O }> {
  const ledger = createMemoryLedger();
  const gateway = createGateway({
    consent: allowAllConsent(),
    transport: createSystemTestTransport(),
    ledger,
  });
  return gateway.run(route, { userId: USER }, input).then((res) => {
    expect(ledger.rows[0]).toMatchObject({ transport: 'scripted', costUsdMicros: 0 });
    return res;
  });
}

describe('extract responders', () => {
  const input = { title: 'Senior Platform Engineer', description: DESCRIPTION };

  it('extractRequirements lists bullet lines with kind, years and seniority', async () => {
    const { output } = await run(extractRequirements, input);
    expect(output.seniority).toBe('senior');
    expect(output.requirements).toEqual([
      { text: '5+ years of TypeScript experience', kind: 'experience', required: true, years: 5 },
      {
        text: 'Bachelor degree in computer science preferred',
        kind: 'education',
        required: false,
        years: null,
      },
      { text: 'Fluent English', kind: 'language', required: true, years: null },
    ]);
  });

  it('extractKnockouts quotes the sentences that state them', async () => {
    const { output } = await run(extractKnockouts, input);
    expect(output.knockouts.map((k) => k.kind).sort()).toEqual([
      'clearance',
      'no_sponsorship',
      'on_site',
    ]);
    for (const k of output.knockouts) expect(DESCRIPTION).toContain(k.quote);
  });

  it('extractJobFacts is the two together', async () => {
    const [facts, reqs, ko] = await Promise.all([
      run(extractJobFacts, input),
      run(extractRequirements, input),
      run(extractKnockouts, input),
    ]);
    expect(facts.output).toEqual({ ...reqs.output, knockouts: ko.output.knockouts });
  });
});

describe('rerankMatches responder', () => {
  it('keeps the input order and skips lines that are not job refs', async () => {
    const jobs = ['j1 | Backend Engineer | Go', 'junk', 'j2 | Platform Engineer | TypeScript'].join(
      '\n',
    );
    const { output } = await run(rerankMatches, { seeker: 'Engineer; TypeScript', jobs });
    expect(output.results.map((r) => r.ref)).toEqual(['j1', 'j2']);
    expect(output.results[0]?.fit).toBeGreaterThan(output.results[1]?.fit ?? 1);
  });
});

describe('generating responders cite only the facts they were given', () => {
  const ctx: ProvenanceContext = {
    facts: FACTS,
    roles: [ROLE],
    userSkills: ['TypeScript'],
    postingTerms: POSTING.terms,
    bannedPhrases: GLOBAL_BANNED_PHRASES,
  };

  it('tailorResume echoes each fact as a bullet and the validator keeps all of them', async () => {
    const selection = selectFacts(FACTS, [ROLE], POSTING.terms);
    const input = toTailorRouteInput(selection, ['TypeScript'], POSTING, VOICE);
    const { output } = await run(tailorResume, input);
    const cited = output.sections.flatMap((s) => s.bullets.flatMap((b) => b.factIds));
    expect(cited.every((id) => FACTS.some((f) => f.id === id))).toBe(true);
    const out = assembleTailoredResume(output, selection, ctx);
    expect(out.dropped).toBe(0);
    expect([...out.factIds].sort()).toEqual(FACTS.map((f) => f.id).sort());
  });

  it('T-810: a fact carrying the failure marker gets an off-schema reply the gateway rejects', async () => {
    const poisoned = FACTS.map((f, i) =>
      i === 0 ? { ...f, text: `${f.text} ${FIXTURE_FAIL_MODEL}` } : f,
    );
    const selection = selectFacts(poisoned, [ROLE], POSTING.terms);
    const input = toTailorRouteInput(selection, ['TypeScript'], POSTING, VOICE);
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      transport: createSystemTestTransport(),
      ledger,
      consent: allowAllConsent(),
    });
    await expect(gateway.run(tailorResume, { userId: USER }, input)).rejects.toMatchObject({
      code: 'schema_invalid',
    });
    expect(ledger.rows.at(-1)).toMatchObject({ transport: 'scripted', outcome: 'schema_invalid' });
  });

  it('coverLetter passes the cover letter assembler', async () => {
    const input = {
      posting: { ...POSTING, summary: null },
      facts: FACTS.map((f) => ({ id: f.id, text: f.text })),
      voice: VOICE,
      limit: { maxWords: 330, maxChars: 2_400 },
      retry: null,
    };
    const { output } = await run(coverLetter, input);
    const res = assembleCoverLetter(output, {
      facts: FACTS,
      posting: { company: 'Acme', title: POSTING.title, summary: '', terms: POSTING.terms },
      bannedPhrases: GLOBAL_BANNED_PHRASES,
      signoffName: null,
    });
    expect(res.ok).toBe(true);
    expect(res.dropped).toEqual([]);
  });

  it('answerFreeText passes the composed-answer check within the limit', async () => {
    const limit = { maxChars: 600, targetChars: 480 };
    const input = {
      question: 'Why do you want to work here?',
      intent: 'why_this_role' as const,
      facts: FACTS.map((f) => ({ id: f.id, text: f.text })),
      posting: { company: 'Acme', title: POSTING.title, summary: '', terms: POSTING.terms },
      voice: VOICE,
      limit,
      retry: null,
    };
    const { output } = await run(answerFreeText, input);
    expect(output.declined).toBeNull();
    const res = checkComposedAnswer(output.sentences, false, {
      facts: FACTS,
      posting: input.posting,
      bannedPhrases: GLOBAL_BANNED_PHRASES,
      limit,
    });
    expect(res.ok).toBe(true);
    expect(res.dropped).toEqual([]);
  });
});

describe('classifier responders', () => {
  it('classifyIntent picks the catalog key whose label shares the most words', async () => {
    const candidates = [
      'work_authorization: Are you legally authorized to work',
      'salary: Expected salary',
    ].join('\n');
    const hit = await run(classifyIntent, {
      question: 'Are you authorized to work in the US?',
      candidates,
    });
    expect(hit.output.intent).toBe('work_authorization');
    const miss = await run(classifyIntent, { question: 'Favourite colour?', candidates });
    expect(miss.output).toEqual({ intent: 'unknown', confidence: 0 });
  });

  it.each([
    ['Your verification code is 123456', 'verification_code'],
    ['Unfortunately we are not moving forward', 'rejection'],
    ['Please complete the coding challenge', 'assessment_action'],
    ['Can we schedule an interview?', 'interview_scheduling'],
    ['Thank you for applying to Acme', 'auto_ack'],
    ['Lunch on Friday?', 'other'],
  ])('classifyEmail: %s', async (subject, category) => {
    const { output } = await run(classifyEmail, {
      senderDomain: 'acme.example',
      senderAuthenticated: true,
      subject,
      body: '',
    });
    expect(output.category).toBe(category);
  });
});

describe('determinism', () => {
  it('every responder returns equal output for equal input', () => {
    const input = {
      title: 'Senior Engineer',
      description: DESCRIPTION,
      jobs: 'j1 | A | b',
      facts: [],
      roles: [],
    };
    for (const [name, responder] of Object.entries(RESPONDERS)) {
      if (name === 'parseResume') continue;
      expect(responder(input), name).toEqual(responder(input));
    }
  });
});

describe('hostile input', () => {
  const HOSTILE = [
    ' '.repeat(60_000),
    `- ${'a '.repeat(30_000)}`,
    `${'no '.repeat(20_000)}sponsor`,
    '. '.repeat(30_000),
    `${'1'.repeat(60_000)}+ years`,
    '1'.repeat(60_000),
    `* ${'  '.repeat(30_000)}x`,
    `- ${' '.repeat(60_000)}`,
    `j1 | ${'|'.repeat(60_000)}`,
    'a:'.repeat(30_000),
  ];

  it('every responder finishes in linear time on long adversarial strings', () => {
    for (const [name, responder] of Object.entries(RESPONDERS)) {
      if (name === 'parseResume') continue;
      for (const s of HOSTILE) {
        const input = {
          title: s.slice(0, 300),
          description: s,
          jobs: s,
          candidates: s,
          question: s.slice(0, 1_000),
          subject: s.slice(0, 300),
          body: s.slice(0, 2_000),
          facts: [],
          roles: [],
        };
        const t0 = performance.now();
        responder(input);
        expect(performance.now() - t0, `${name} on ${s.slice(0, 12)}`).toBeLessThan(500);
      }
    }
  });
});

describe('the failure marker stays a fixture (T-810 journey 6)', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (name === 'node_modules' || name.startsWith('.')) return [];
      if (statSync(path).isDirectory()) return sources(path);
      return /\.(ts|tsx|mts|js|mjs)$/.test(name) ? [path] : [];
    });

  it('no production package or app names FIXTURE_FAIL_MODEL', () => {
    const named = ['apps', 'packages']
      .flatMap((top) => sources(join(root, top)))
      .filter((path) => readFileSync(path, 'utf8').includes(FIXTURE_FAIL_MODEL));
    expect(named).toEqual([]);
  });
});
