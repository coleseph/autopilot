import type { StartState } from '@autopilot/contracts';
import { EMPTY_START_STATE, buildLexicon, type ReadChange } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { holdSalesPay } from './pay-basis';

const AE = '11111111-1111-4111-8111-111111111111';
const SWE = '22222222-2222-4222-8222-222222222222';
const lex = buildLexicon(
  [
    { id: AE, title: 'Account Executive', family: null, aliases: [] },
    { id: SWE, title: 'Backend Engineer', family: null, aliases: [] },
  ] as never,
  [],
  {},
);
const pay = { amount: 90_000, period: 'year', currency: 'USD' } as const;
const titles = (id: string): ReadChange => ({ key: 'titles', value: [id], from: [0] });
const lowestPay: ReadChange = { key: 'lowestPay', value: pay, from: [1] };

describe('T-867 AC 6: a sales title and a pay figure', () => {
  it('holds the figure back, so it is saved neither as base nor as total', () => {
    const held = holdSalesPay(EMPTY_START_STATE, [titles(AE), lowestPay], lex);
    expect(held.payCheck).toEqual(pay);
    expect(held.changes.map((c) => c.key)).toEqual(['titles']);
  });

  it('holds it when the sales title was said earlier and the figure comes now', () => {
    const state: StartState = {
      ...EMPTY_START_STATE,
      facts: { titles: { value: [AE], origin: 'said', confirmed: true } },
    };
    expect(holdSalesPay(state, [lowestPay], lex).payCheck).toEqual(pay);
  });

  it('leaves the figure alone for any other title', () => {
    const held = holdSalesPay(EMPTY_START_STATE, [titles(SWE), lowestPay], lex);
    expect(held.payCheck).toBeNull();
    expect(held.changes).toHaveLength(2);
  });
});
