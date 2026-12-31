/**
 * T-824: the crawl writes the same job rows as the duplicate finder, the role steps and enrichment.
 * Two such transactions can meet in a circle, and Postgres then ends one of them. Nothing of it was
 * written and nothing is wrong with the board, so the transaction runs again, whole. Before, the
 * error ended the lane loop and with it the crawl process.
 */
import { isDeadlock } from '../processing/drain.js';

const MAX_RETRIES = 5;

/** Runs one transaction, and again when Postgres ended it to break a deadlock. */
export async function retryDeadlock<T>(transaction: () => Promise<T>): Promise<T> {
  for (let retries = 0; ; retries += 1) {
    try {
      return await transaction();
    } catch (err) {
      if (!isDeadlock(err) || retries >= MAX_RETRIES) throw err;
    }
  }
}
