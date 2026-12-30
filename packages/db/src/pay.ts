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
 * The pay range as a reader takes it: the bigint column, or the 32-bit one for a row an older
 * release wrote. float8 so the driver returns a number (every stored figure is below 2^53).
 */
export const PAY_MIN = sql.raw('coalesce(pay_min, comp_min)::float8');
export const PAY_MAX = sql.raw('coalesce(pay_max, comp_max)::float8');
