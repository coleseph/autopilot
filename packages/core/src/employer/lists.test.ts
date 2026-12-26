import { describe, expect, it } from 'vitest';
import { CONFUSABLES, FREE_MAIL, TOP_EMPLOYERS, type DomainList } from './lists.js';

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/u;
const ISO = /^\d{4}-\d{2}-\d{2}$/u;
const DAY = 86_400_000;

describe('T-966 list lint (the same shape as the T-953 register lint)', () => {
  for (const [name, list] of [
    ['free mail', FREE_MAIL],
    ['top employers', TOP_EMPLOYERS],
  ] as const satisfies readonly (readonly [string, DomainList])[]) {
    it(`${name}: every entry is a lower-case A-label domain, and the list is sorted and unique`, () => {
      expect(list.domains.filter((d) => !DOMAIN.test(d))).toEqual([]);
      expect([...list.domains]).toEqual([...list.domains].sort());
      expect(new Set(list.domains).size).toBe(list.domains.length);
    });

    it(`${name}: it names its source and is read again within a quarter`, () => {
      expect(list.source.length).toBeGreaterThan(10);
      expect(list.readOn).toMatch(ISO);
      expect(list.readAgainBy).toMatch(ISO);
      const span = (Date.parse(list.readAgainBy) - Date.parse(list.readOn)) / DAY;
      expect(span).toBeGreaterThan(0);
      expect(span).toBeLessThanOrEqual(100);
    });
  }

  it('the two lists share no domain: a company is not a free-mail provider', () => {
    expect(FREE_MAIL.domains.filter((d) => TOP_EMPLOYERS.domains.includes(d))).toEqual([]);
  });

  it('the confusables map one character to one lower-case ASCII letter or digit', () => {
    for (const [from, to] of Object.entries(CONFUSABLES)) {
      expect(Array.from(from), from).toHaveLength(1);
      expect(to, from).toMatch(/^[a-z]$/u);
      expect(from, from).not.toBe(to);
    }
  });
});
