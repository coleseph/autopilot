import { describe, expect, it } from 'vitest';
import {
  answerReach,
  mayReuseAt,
  questionAnswerVerdict,
  sensitiveIntentsFor,
  SHORT_TEXT_MAX,
} from './question-answers.js';
import { TAXONOMY } from './taxonomy/index.js';

const plain = (label: string, family = 'text', value = 'yes') =>
  questionAnswerVerdict({ label, family, intentKey: null, value });

describe('T-956 AC 4: what is saved under a question key', () => {
  it('saves a plain question', () => {
    expect(plain('Which team are you most interested in?')).toEqual({ kind: 'save' });
    expect(plain('Are you willing to work weekends?', 'boolean', 'true')).toEqual({ kind: 'save' });
  });

  it('never saves a field mapped to an intent: that answer goes to answers', () => {
    expect(
      questionAnswerVerdict({
        label: 'Team?',
        family: 'text',
        intentKey: 'why_this_role',
        value: 'x',
      }),
    ).toEqual({ kind: 'refuse', reason: 'mapped_to_intent' });
  });

  it.each([
    'What is your gender?',
    'Please describe your racial or ethnic background',
    'Do you have a disability?',
    'Are you a protected veteran?',
    'Have you ever been convicted of a crime?',
    'What is your date of birth?',
    'Please provide your Social Security number',
    'Will you now or in the future require visa sponsorship?',
    'What are your salary expectations?',
    'Are you legally authorized to work in Canada?',
  ])('never saves a risky or S3-looking question: %s', (label) => {
    expect(plain(label)).toEqual({ kind: 'refuse', reason: 'risky_question' });
  });

  it.each([
    'I confirm everything above is accurate',
    'I acknowledge receipt of this notice',
    'I agree to be bound by the policy above',
    'Certification of my submission',
    'By checking this box I attest to the statements above',
    'I have read the terms',
    'Signature',
    'Please e-sign below',
    'I consent to being contacted',
    'I affirm this is truthful',
  ])('never saves a certification or consent, which always takes a click: %s', (label) => {
    expect(sensitiveIntentsFor(label)).toEqual([]);
    expect(plain(label, 'boolean', 'true')).toEqual({ kind: 'refuse', reason: 'risky_question' });
  });

  it('counts a sensitive intent phrase even when its own veto would clear it', () => {
    const veto = TAXONOMY.find((d) => d.risk !== 'standard' && (d.lexicon.unless ?? []).length > 0);
    if (veto === undefined) throw new Error('no risky intent with a veto');
    const def = veto;
    const probe = [{ ...def, lexicon: { phrases: ['zebra'], unless: ['zebra'] } }];
    expect(sensitiveIntentsFor('Do you like zebra stripes?', probe)).toEqual([def.key]);
  });

  it('every risky or S2/S3 intent exemplar is refused', () => {
    const risky = TAXONOMY.filter(
      (d) => d.risk !== 'standard' || d.sensitivity === 'S2' || d.sensitivity === 'S3',
    );
    const saved = risky.flatMap((d) =>
      d.exemplars.filter((e) => plain(e).kind === 'save').map((e) => `${d.key}: ${e}`),
    );
    expect(saved).toEqual([]);
  });

  it('does not save files, unsupported controls, empty or oversized answers', () => {
    expect(plain('Portfolio', 'file')).toEqual({ kind: 'refuse', reason: 'family_not_saved' });
    expect(plain('Widget', 'unsupported')).toEqual({ kind: 'refuse', reason: 'family_not_saved' });
    expect(plain('Team?', 'text', '  ')).toEqual({ kind: 'refuse', reason: 'empty' });
    expect(plain('Team?', 'long_text', 'x'.repeat(10_001))).toEqual({
      kind: 'refuse',
      reason: 'too_long',
    });
  });
});

describe('T-956 condition 7: where a saved answer is used again', () => {
  const at = (
    family: 'text' | 'long_text' | 'single' | 'boolean',
    value: string,
    reuseEverywhere = false,
  ) => ({ family, value, companyId: 'acme', reuseEverywhere }) as const;

  it('uses a closed control or a short single-line text at any employer', () => {
    expect(mayReuseAt(at('single', 'Remote'), 'globex')).toBe(true);
    expect(mayReuseAt(at('boolean', 'true'), 'globex')).toBe(true);
    expect(mayReuseAt(at('text', 'Platform team'), 'globex')).toBe(true);
    expect(answerReach('text', 'x'.repeat(SHORT_TEXT_MAX))).toBe('every_employer');
  });

  it('uses a long text only at the same employer', () => {
    const essay = at('long_text', 'I want to work at Acme because...');
    expect(mayReuseAt(essay, 'acme')).toBe(true);
    expect(mayReuseAt(essay, 'globex')).toBe(false);
  });

  it('treats a long or multi-line single-line answer as long', () => {
    expect(mayReuseAt(at('text', 'x'.repeat(SHORT_TEXT_MAX + 1)), 'globex')).toBe(false);
    expect(mayReuseAt(at('text', 'line one\nline two'), 'globex')).toBe(false);
  });

  it('uses a long text at every employer once the person opts in', () => {
    expect(mayReuseAt(at('long_text', 'My story', true), 'globex')).toBe(true);
  });
});

describe('T-956 AC 4: one writer for saved answers', () => {
  it('only the intents store calls the raw question_answers and confirmation writers', async () => {
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join, relative } = await import('node:path');
    const root = join(import.meta.dirname, '../../..');
    const allowed = new Set([
      'packages/db/src/question-answers.ts',
      'packages/intents/src/question-answer-store.ts',
    ]);
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const name = entry.name;
        if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
        const p = join(dir, name);
        if (entry.isDirectory()) walk(p);
        else if (entry.isFile() && /\.(ts|tsx|mts)$/.test(name)) {
          const rel = relative(root, p);
          const text = readFileSync(p, 'utf8');
          if (
            /upsert(QuestionAnswer|MappingConfirmation)Row\b|question_answers|field_mapping_confirmations/.test(
              text,
            ) &&
            !allowed.has(rel) &&
            !/\.(int\.)?test\.ts$/.test(name) &&
            !rel.includes('generated') &&
            !rel.startsWith('packages/db/src/schema/') &&
            rel !== 'packages/db/src/table-owners.ts' &&
            rel !== 'packages/core/src/privacy/retention-rules.ts'
          ) {
            callers.push(rel);
          }
        }
      }
    };
    for (const top of ['apps', 'packages']) walk(join(root, top));
    expect(callers).toEqual([]);
  });
});

describe('T-956 the certification backstop is the shared list', () => {
  it.each(['I declare under penalty of perjury', 'The above is true and correct', 'Signed'])(
    'refuses %s, which only the shared CERTIFICATION_WORDS names',
    (label) => {
      expect(questionAnswerVerdict({ label, family: 'text', intentKey: null, value: 'x' })).toEqual(
        { kind: 'refuse', reason: 'risky_question' },
      );
    },
  );
});
