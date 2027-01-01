/**
 * The attempt in hand, written before each step (T-957 D7). The service worker can be stopped at any
 * moment; the next one reads this and never presses twice. It lives in `storage.session`, which
 * content scripts cannot read (`TRUSTED_CONTEXTS`), because it holds the attempt token. It never
 * holds the permit, the plan or a value. A browser restart clears it, and the server's sweeper then
 * settles the attempt.
 */
import type { ExtensionSendOutcome } from '@autopilot/contracts';
import { z } from 'zod';
import type { StorageArea } from '../chrome.js';

export const SEND_KEY = 'send.attempt';

const Entry = z.strictObject({
  token: z.string().min(1).max(200),
  tabId: z.number().int().nonnegative().optional(),
  /**
   * `filling` and `redeeming`: the button was not pressed, because `pressing` is written first.
   * `pressing`: it may have been. `reporting`: the outcome is known, the server may not have it.
   */
  stage: z.enum(['filling', 'redeeming', 'pressing', 'reporting']),
  outcome: z
    .enum(['submitted', 'challenge', 'not_clicked', 'site_rejected', 'unclear'])
    .optional() satisfies z.ZodType<ExtensionSendOutcome | undefined>,
});
export type JournalEntry = z.infer<typeof Entry>;

export interface Journal {
  read(): Promise<JournalEntry | null>;
  write(entry: JournalEntry): Promise<void>;
  clear(): Promise<void>;
}

export function createJournal(session: StorageArea): Journal {
  return {
    async read() {
      const parsed = Entry.safeParse((await session.get(SEND_KEY))[SEND_KEY]);
      return parsed.success ? parsed.data : null;
    },
    write: (entry) => session.set({ [SEND_KEY]: Entry.parse(entry) }),
    clear: () => session.remove(SEND_KEY),
  };
}
