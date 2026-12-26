/**
 * T-968 review condition 2 and T-969 D3: the one switch over form hosts. A native form goes to in-app
 * delivery only; every page-filling path refuses it.
 */
import { SEND_FORM_HOSTS } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { createAdapter, type AdapterSpec } from '../adapter.js';
import type { FillPlan } from '../plan/types.js';
import { adapterKindOf, NativeFormNotFillableError, sendPathFor } from './host.js';
import { ATS_KINDS, FORM_HOSTS, type FormSchema } from './schema.js';

describe('sendPathFor (T-969 D3)', () => {
  it('sends every outside system to its own adapter and autopilot to the app, and nothing else', () => {
    expect(FORM_HOSTS.map((h) => [h, sendPathFor(h)])).toEqual([
      ['greenhouse', { kind: 'adapter', ats: 'greenhouse' }],
      ['lever', { kind: 'adapter', ats: 'lever' }],
      ['ashby', { kind: 'adapter', ats: 'ashby' }],
      ['autopilot', { kind: 'in_app' }],
    ]);
  });

  it('adapterKindOf refuses autopilot and passes every outside system through', () => {
    for (const ats of ATS_KINDS) expect(adapterKindOf(ats)).toBe(ats);
    expect(() => adapterKindOf('autopilot')).toThrow(NativeFormNotFillableError);
  });

  it('throws for a host no switch arm knows (a value that slipped past the types)', () => {
    expect(() => sendPathFor('workday' as never)).toThrow(NativeFormNotFillableError);
  });

  it('core’s send-route hosts are exactly FORM_HOSTS', () => {
    expect([...SEND_FORM_HOSTS]).toEqual([...FORM_HOSTS]);
  });
});

describe('adapters refuse a native form (T-968 condition 2)', () => {
  const adapter = createAdapter({ ats: 'greenhouse' } as unknown as AdapterSpec);
  const native: FormSchema = { version: 1, ats: 'autopilot', source: 'native', fields: [] };

  it('plan throws for a native schema', () => {
    expect(() => adapter.plan(native, {} as never)).toThrow(NativeFormNotFillableError);
  });

  it('fill throws for a native plan before touching the page', () => {
    const plan = { version: 1, ats: 'autopilot', ops: [], needsYou: [] } as unknown as FillPlan;
    expect(() => adapter.fill({} as never, plan, {} as never)).toThrow(NativeFormNotFillableError);
  });
});
