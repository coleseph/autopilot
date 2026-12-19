import { INHERITANCE_SEED } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { createLexicon } from '../lexicon.js';
import { createMatcher } from '../matcher.js';
import { normalizeQuestion } from '../normalize.js';
import { createTrigramIndex } from '../similarity.js';
import { taxonomyExemplars } from '../exemplars.js';
import { TAXONOMY, intentByKey, isRisky } from '../taxonomy/index.js';
import { catalogRows } from '../catalog.js';

describe('taxonomy', () => {
  it('has unique snake_case keys and at least one exemplar and phrase each', () => {
    const keys = TAXONOMY.map((d) => d.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of TAXONOMY) {
      expect(d.key).toMatch(/^[a-z][a-z0-9_]{1,63}$/);
      expect(d.exemplars.length, d.key).toBeGreaterThan(0);
      expect(d.lexicon.phrases.length, d.key).toBeGreaterThan(0);
    }
  });

  it('keeps every S3 intent risky and account-only (ADR-0013)', () => {
    for (const d of TAXONOMY.filter((x) => x.sensitivity === 'S3')) {
      expect(d.risk, d.key).toBe('risky');
      expect(d.rule, d.key).toBe('account_only');
    }
  });

  it('marks the doc 04 risky families risky', () => {
    for (const key of [
      'work_authorization',
      'sponsorship_required',
      'work_auth_no_sponsorship',
      'eeo_gender',
      'eeo_race',
      'eeo_hispanic_latino',
      'veteran_status',
      'disability_status',
      'criminal_history',
      'salary_expectation',
      'current_salary',
      'relocation_willingness',
      'ai_use_attestation',
    ]) {
      expect(isRisky(key), key).toBe(true);
    }
    expect(isRisky('not_an_intent')).toBe(true);
  });

  it('agrees with the T-202 inheritance seed wherever both name an intent', () => {
    for (const seed of INHERITANCE_SEED) {
      const def = intentByKey(seed.key);
      if (!def) continue;
      expect({ rule: def.rule, risk: def.risk, sensitivity: def.sensitivity }, seed.key).toEqual({
        rule: seed.rule,
        risk: seed.risk,
        sensitivity: seed.sensitivity,
      });
    }
  });

  it('every lexicon pattern compiles and every exemplar matches its own intent', async () => {
    expect(() => createLexicon(TAXONOMY)).not.toThrow();
    const matcher = createMatcher({
      taxonomy: TAXONOMY,
      index: createTrigramIndex(taxonomyExemplars(TAXONOMY)),
    });
    for (const d of TAXONOMY) {
      for (const e of d.exemplars) {
        const m = await matcher.match(e);
        expect(m.kind === 'matched' ? m.intent : m.reason, `${d.key}: ${e}`).toBe(d.key);
      }
    }
  });

  it('rejects an override that names an unknown intent', () => {
    const first = TAXONOMY[0];
    if (!first) throw new Error('empty taxonomy');
    const bad = [{ ...first, lexicon: { phrases: ['x'], overrides: ['nope'] } }];
    expect(() => createLexicon(bad)).toThrow(/unknown intent nope/);
  });

  it('catalog rows carry version 1, normalized exemplars and the full lexicon', () => {
    const rows = catalogRows();
    expect(rows).toHaveLength(TAXONOMY.length);
    for (const r of rows) {
      expect(r.version).toBe(1);
      for (const e of r.exemplars) expect(e).toBe(normalizeQuestion(e));
      expect(r.lexicon.some((l) => l.kind === 'phrase')).toBe(true);
    }
  });
});
