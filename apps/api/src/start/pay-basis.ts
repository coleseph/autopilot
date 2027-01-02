/**
 * A pay figure from a person with a sales title is held back until they say which it is (T-867 AC 6).
 * "$90k" can be base pay, or base pay and commission together, and job posts list base pay, so a
 * wrong guess would shorten the list wrongly. The figure goes back to the page, not into the state.
 */
import type { StartPay, StartState } from '@autopilot/contracts';
import {
  applyReadChanges,
  isSalesTitle,
  type ReadChange,
  type StartLexicon,
} from '@autopilot/core';

export interface Held {
  readonly changes: readonly ReadChange[];
  readonly payCheck: StartPay | null;
}

function titleNames(lex: StartLexicon, ids: readonly string[]): string[] {
  const want = new Set(ids);
  const out: string[] = [];
  for (const e of lex.titles.values()) if (want.has(e.id)) out.push(e.name);
  return out;
}

/** Takes a pay change out of `changes` when the titles after them include a sales title. */
export function holdSalesPay(
  state: StartState,
  changes: readonly ReadChange[],
  lex: StartLexicon | null,
): Held {
  const pay = changes.find((c) => c.key === 'lowestPay');
  if (pay === undefined || pay.value === null || lex === null) return { changes, payCheck: null };
  const ids = applyReadChanges(state, changes).facts.titles?.value ?? [];
  if (!titleNames(lex, ids).some(isSalesTitle)) return { changes, payCheck: null };
  return {
    changes: changes.filter((c) => c.key !== 'lowestPay'),
    payCheck: pay.value,
  };
}
