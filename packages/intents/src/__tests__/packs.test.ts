/** T-207: every pack validates, and every pack question resolves to its declared intent through the real matcher. */
import { FAMILIES } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { taxonomyExemplars } from '../exemplars.js';
import { createMatcher } from '../matcher.js';
import { loadPacks } from '../packs.js';
import { createTrigramIndex } from '../similarity.js';
import { intentByKey, TAXONOMY } from '../taxonomy/index.js';
import { loadLabelled } from './eval-support.js';

const packs = loadPacks();
const matcher = createMatcher({
  taxonomy: TAXONOMY,
  index: createTrigramIndex(taxonomyExemplars(TAXONOMY)),
});

describe('question packs', () => {
  it('has a pack for every launch family and no unknown family', () => {
    expect(packs.map((p) => p.family).sort()).toEqual(FAMILIES.map((f) => f.key).sort());
  });

  it('each pack has 10 to 20 uniquely identified questions', () => {
    for (const p of packs) {
      expect(p.questions.length).toBeGreaterThanOrEqual(10);
      expect(p.questions.length).toBeLessThanOrEqual(20);
      expect(new Set(p.questions.map((q) => q.id)).size).toBe(p.questions.length);
      for (const q of p.questions) expect(q.id.startsWith(`${p.family}-`)).toBe(true);
    }
  });

  it("maps every question to a taxonomy intent with an exemplar and the intent's answer type", () => {
    const withExemplar = new Set(taxonomyExemplars(TAXONOMY).map((e) => e.intent));
    for (const p of packs) {
      for (const q of p.questions) {
        const def = intentByKey(q.intent);
        expect(def, `${q.id} names unknown intent ${q.intent}`).toBeDefined();
        expect(withExemplar.has(q.intent), `${q.intent} has no exemplar`).toBe(true);
        expect(q.answer_type, q.id).toBe(def?.answerType);
      }
    }
  });

  it('resolves every question and variant to its declared intent, deterministically', async () => {
    const wrong: string[] = [];
    for (const p of packs) {
      for (const q of p.questions) {
        for (const text of [q.text, ...(q.variants ?? [])]) {
          const m = await matcher.match(text);
          if (m.kind !== 'matched' || m.intent !== q.intent) {
            wrong.push(`${q.id}: "${text}" -> ${m.kind === 'matched' ? m.intent : m.reason}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });

  it('names a topic for every skill question', () => {
    for (const p of packs) {
      for (const q of p.questions) {
        if (q.intent === 'years_experience_skill' || q.intent === 'has_skill_experience') {
          expect(q.topic, q.id).toBeDefined();
          expect(q.text.toLowerCase()).toContain((q.topic ?? '').toLowerCase());
        }
      }
    }
  });

  it('never puts a sensitive (S3) intent in a pack', () => {
    for (const p of packs) {
      for (const q of p.questions) expect(intentByKey(q.intent)?.sensitivity).not.toBe('S3');
    }
  });
});

describe('coverage report', () => {
  /** The seed set is labelled by intent, not family: coverage is measured at intent level. */
  it("packs cover at least 80% of the seed set's role-specific questions", () => {
    const used = new Set(packs.flatMap((p) => p.questions.map((q) => q.intent)));
    const roleSpecific = new Set([
      'years_experience_skill',
      'has_skill_experience',
      'describe_project',
      'certifications',
      'github_url',
      'portfolio_url',
      'security_clearance',
      'travel_willingness',
    ]);
    const rows = loadLabelled().filter((r) => roleSpecific.has(r.label));
    expect(rows.length).toBeGreaterThan(20);
    const covered = rows.filter((r) => used.has(r.label)).length / rows.length;
    const perFamily = packs.map((p) => `${p.family}:${String(p.questions.length)}`).join(' ');
    console.info(
      `pack coverage ${(covered * 100).toFixed(1)}% of ${String(rows.length)} rows; ${perFamily}`,
    );
    expect(covered).toBeGreaterThanOrEqual(0.8);
  });
});
