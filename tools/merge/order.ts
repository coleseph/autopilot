/** Which queued pull request comes first (T-809, T-887). Everything else goes by number. */

/** Lets the pull request that repairs a red main through, and puts it first. */
export const REPAIR_LABEL = 'fixes-main';
/**
 * Puts a pull request first and does nothing else: the same checks and reviews, and no way past a red main.
 * For one that removes what makes every train fail. The watchdog agrees to it in its review.
 */
export const FIRST_LABEL = 'goes-first';

interface Labelled {
  readonly number: number;
  readonly labels: readonly string[];
}

const rank = (p: Labelled): number =>
  p.labels.includes(REPAIR_LABEL) ? 0 : p.labels.includes(FIRST_LABEL) ? 1 : 2;

/** Lands as soon as it is ready, also while a train is tested, which then starts again. */
export const goesFirst = (p: Labelled): boolean => rank(p) < 2;

export const inOrder = (a: Labelled, b: Labelled): number =>
  rank(a) - rank(b) || a.number - b.number;
