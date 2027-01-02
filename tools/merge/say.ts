/** The words of the queue's log (T-809, T-887). Sessions read them and act on them. */
import type { Decision } from './queue.ts';

/**
 * The log's words for a decision; `held` when the train that is landing comes first, `rides` when it is a
 * car of that train. Nobody has to prepare a car: a session that did so cost a tested train.
 */
export function sayOf(d: Decision, held: boolean, rides = false): string {
  if (d.do === 'merge') return 'ready';
  if (rides && d.do === 'prep')
    return 'wait: the train that is landing gives it main when its turn comes';
  if (held) return `wait: ${d.why}, and main is taken in once the train has landed`;
  return `${d.do}: ${d.why}`;
}
