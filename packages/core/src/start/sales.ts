/**
 * A pay figure from someone with a sales title can mean base pay, or base pay and commission together
 * (T-867). The page asks which before anything is saved; the title decides whether to ask.
 */
const SALES_TITLE =
  /\b(sales|account (executive|manager|representative|rep)|business development|sdr|bdr|customer success|solutions? (engineer|consultant|architect)|revenue)\b/u;

export function isSalesTitle(name: string): boolean {
  return SALES_TITLE.test(name.toLowerCase());
}
