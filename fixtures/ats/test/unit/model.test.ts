import { describe, expect, it } from 'vitest';
import { jobIdFor } from '../../src/ids.js';
import { VENDORS, parseVariants } from '../../src/model.js';
import { buildVariants } from '../../src/variants/catalogue.js';

describe('variant catalogue', () => {
  for (const vendor of VENDORS) {
    it(`${vendor} has 10+ valid variants with unique ids and job ids`, () => {
      const variants = buildVariants(vendor);
      expect(variants.length).toBeGreaterThanOrEqual(10);
      expect(new Set(variants.map((v) => v.id)).size).toBe(variants.length);
      expect(new Set(variants.map((v) => jobIdFor(vendor, v.id))).size).toBe(variants.length);
    });

    it(`${vendor} covers every challenge and the standard feature set`, () => {
      const variants = buildVariants(vendor);
      const challenges = new Set(variants.map((v) => v.challenge));
      expect(challenges).toEqual(new Set(['none', 'captcha', 'email-code', 'login']));
      const sections = new Set(variants.flatMap((v) => v.fields.map((f) => f.section)));
      for (const s of ['standard', 'custom', 'eeoc', 'demographic', 'consent'])
        expect(sections.has(s as never)).toBe(true);
      const kinds = new Set(variants.flatMap((v) => v.fields.map((f) => f.kind)));
      for (const k of [
        'text',
        'textarea',
        'select',
        'multiselect',
        'radio',
        'checkbox',
        'file',
        'number',
        'date',
        'url',
      ]) {
        expect(kinds.has(k as never)).toBe(true);
      }
      expect(variants.some((v) => v.fields.some((f) => f.page > 0))).toBe(true);
      expect(variants.some((v) => v.closed)).toBe(true);
    });

    it(`${vendor} variants are plain JSON that round-trips through the schema`, () => {
      const variants = buildVariants(vendor);
      expect(parseVariants(JSON.parse(JSON.stringify(variants)) as unknown[])).toEqual(variants);
    });
  }

  it('rejects duplicate field keys and choice fields without options', () => {
    const base = { id: 'x', title: 't', description: 'd' };
    expect(() =>
      parseVariants([
        {
          ...base,
          fields: [
            { key: 'a', label: 'A', kind: 'text' },
            { key: 'a', label: 'B', kind: 'text' },
          ],
        },
      ]),
    ).toThrow();
    expect(() =>
      parseVariants([{ ...base, fields: [{ key: 'a', label: 'A', kind: 'select' }] }]),
    ).toThrow();
  });

  it('job ids are deterministic and vendor shaped', () => {
    expect(jobIdFor('greenhouse', 'minimal')).toMatch(/^\d{10}$/);
    expect(jobIdFor('lever', 'minimal')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(jobIdFor('ashby', 'minimal')).toBe(jobIdFor('ashby', 'minimal'));
    expect(jobIdFor('lever', 'minimal')).not.toBe(jobIdFor('ashby', 'minimal'));
  });
});
