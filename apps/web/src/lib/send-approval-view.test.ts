import { describe, expect, it } from 'vitest';
import {
  parseSendForm,
  safeSendReturn,
  scopeFromQuery,
  stepUpAddress,
} from './send-approval-view.js';

const P1 = '018f0000-0000-7000-8000-0000000000a1';
const P2 = '018f0000-0000-7000-8000-0000000000a2';
const C1 = '018f0000-0000-7000-8000-0000000000c1';

function form(fields: [string, string][]): FormData {
  const f = new FormData();
  for (const [k, v] of fields) f.append(k, v);
  return f;
}
const GOOD: [string, string][] = [
  ['version', '1'],
  ['returnTo', '/onboarding'],
  ['profileId', P1],
  ['profileId', P2],
  ['dailyLimit', '5'],
  ['minFit', '40'],
  ['answerGroup', 'contact'],
  ['excludedCompanyId', C1],
];

describe('send approval form and address (T-955)', () => {
  it('reads the version, return path and scope from a form', () => {
    expect(parseSendForm(form(GOOD))).toEqual({
      version: 1,
      back: '/onboarding',
      scope: {
        profileIds: [P1, P2],
        dailyLimit: 5,
        minFit: 40,
        excludedCompanyIds: [C1],
        answerGroups: ['contact'],
      },
    });
  });

  it('refuses a form with no version, no profile, or a number out of range', () => {
    const without = (key: string) => GOOD.filter(([k]) => k !== key);
    expect(parseSendForm(form(without('version')))).toBeUndefined();
    expect(parseSendForm(form(without('profileId')))).toBeUndefined();
    expect(parseSendForm(form([...without('dailyLimit'), ['dailyLimit', '99']]))).toBeUndefined();
    expect(parseSendForm(form([...without('version'), ['version', '0']]))).toBeUndefined();
    expect(parseSendForm(form([...without('version'), ['version', '1e3']]))).toBeUndefined();
  });

  it('sends an unknown return path to the settings page', () => {
    expect(safeSendReturn('/onboarding')).toBe('/onboarding');
    expect(safeSendReturn('https://x.test')).toBe('/settings/sending');
    expect(safeSendReturn(undefined)).toBe('/settings/sending');
    expect(
      parseSendForm(form([...GOOD.filter(([k]) => k !== 'returnTo'), ['returnTo', '//x']]))?.back,
    ).toBe('/settings/sending');
  });

  it('carries a scope through the step-up address and reads the same scope back', () => {
    const parsed = parseSendForm(form(GOOD));
    if (parsed === undefined) throw new Error('the form should parse');
    const address = stepUpAddress(parsed.back, parsed.version, parsed.scope, 'ch-1');
    const url = new URL(address, 'https://app.test');
    expect(url.pathname).toBe('/onboarding');
    expect(url.searchParams.get('stepup')).toBe('grant');
    expect(url.searchParams.get('challenge')).toBe('ch-1');
    const q: Record<string, string | string[]> = {};
    for (const k of new Set(url.searchParams.keys())) {
      const all = url.searchParams.getAll(k);
      q[k] = all.length === 1 ? (all[0] ?? '') : all;
    }
    expect(scopeFromQuery(q)).toEqual({ version: 1, scope: parsed.scope });
  });

  it('refuses a step-up address whose scope was edited into something invalid', () => {
    expect(
      scopeFromQuery({ v: '1', p: 'nope', limit: '5', fit: '0', g: 'contact' }),
    ).toBeUndefined();
    expect(scopeFromQuery({ v: '1', p: P1, limit: '500', fit: '0', g: 'contact' })).toBeUndefined();
    expect(scopeFromQuery({ p: P1, limit: '5', fit: '0', g: 'contact' })).toBeUndefined();
  });
});
