/** Pay columns during the T-822 expand step: bigint `pay_*` beside the 32-bit `comp_*`. */
import { sql } from 'drizzle-orm';

const INT4_MAX = 2_147_483_647;
/**
 * T-822 (F-48): what the 32-bit `comp_min` / `comp_max` hold while they still exist (the expand
 * step): the figure when it fits, else NULL. `pay_min` / `pay_max` always hold it.
 */
export const int4OrNull = (v: number | null | undefined): number | null =>
  v !== null && v !== undefined && Number.isInteger(v) && v >= 0 && v <= INT4_MAX ? v : null;
/**
 * The pay range as a reader takes it, as SQL text (`alias` names the jobs table when it has one).
 * The 32-bit column comes first: the release before this one updates only `comp_*` on an existing
 * row, so during a rollout or after a rollback that is the fresher figure, and this release leaves
 * `comp_*` empty only when the figure does not fit (then `pay_*` has it) or there is none. float8
 * so the driver returns a number (every stored figure is below 2^53).
 */
export const paySql = (which: 'min' | 'max', alias?: string): string => {
  const t = alias === undefined ? '' : `${alias}.`;
  return `coalesce(${t}comp_${which}, ${t}pay_${which})::float8`;
};
export const PAY_MIN = sql.raw(paySql('min'));
export const PAY_MAX = sql.raw(paySql('max'));

/** Pay the posting gave itself: in a field of its own, in its text, or typed by the employer (T-968). */
export const isStatedPay = (source: string | null): boolean =>
  source === 'ats' || source === 'text' || source === 'employer';
