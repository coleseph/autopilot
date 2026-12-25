import { describe, expect, it } from 'vitest';
import {
  MOBILE_TAB_SLUGS,
  MORE_SECTIONS,
  NAV_SECTIONS,
  findSection,
  isActive,
  isMobileTab,
  mobileHref,
  tapsTo,
} from './nav.js';

describe('shared navigation (T-912)', () => {
  it('T-912 AC 1: every web section is reachable in at most two taps', () => {
    for (const s of NAV_SECTIONS) expect(tapsTo(s.slug)).toBeLessThanOrEqual(2);
  });

  it('T-912 AC 1: every section is either a tab or listed under More, never both or neither', () => {
    const tabs = NAV_SECTIONS.filter((s) => isMobileTab(s.slug)).map((s) => s.slug);
    const more = MORE_SECTIONS.map((s) => s.slug);
    expect(tabs).toEqual([...MOBILE_TAB_SLUGS]);
    expect([...tabs, ...more].sort()).toEqual(NAV_SECTIONS.map((s) => s.slug).sort());
    expect(tabs.filter((t) => more.includes(t))).toEqual([]);
  });

  it('T-912 AC 1: each section has its own route and no two share one', () => {
    const hrefs = NAV_SECTIONS.map((s) => mobileHref(s.slug));
    expect(new Set(hrefs).size).toBe(hrefs.length);
    expect(mobileHref('today')).toBe('/today');
    expect(mobileHref('settings')).toBe('/more/settings');
  });

  it('keeps the web helpers working from the shared list', () => {
    expect(findSection('jobs')?.href).toBe('/jobs');
    expect(findSection('today')).toBeUndefined();
    expect(isActive('/jobs', '/jobs/42')).toBe(true);
    expect(isActive('/', '/jobs')).toBe(false);
  });
});
