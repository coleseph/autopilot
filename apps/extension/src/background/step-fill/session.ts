/**
 * The open fill session of a tab (T-754 section 3). Session storage holds ids, the pinned place and
 * flags only, as for every other fill: never a value, a label or a question key. The keys of the
 * person's saved questions stay in memory; a restarted worker opens the session again.
 */
import type { PersonSendsSystem } from '@autopilot/contracts';
import { z } from 'zod';
import type { StorageArea } from '../chrome.js';

export const TabSessionSchema = z.strictObject({
  sessionId: z.uuid(),
  applicationId: z.uuid(),
  system: z.string().max(40),
  script: z.string().max(40),
  tenant: z.string().min(1).max(100),
  jobRef: z.string().min(1).max(200),
  noticeSeen: z.boolean(),
  /** The notice version the server named at `open`; only that one can be marked read. */
  noticeVersion: z.string().regex(/^fill-notice-v[0-9]{1,4}$/u),
  /** When our last fill in this tab ended; null before the first. Watching starts after one. */
  filledAt: z.number().int().nonnegative().nullable(),
  /** The person pressed something in the page after our last fill (D17). */
  pressed: z.boolean(),
  /** The site's last page was seen without a press of the person's: the panel asks. */
  askSent: z.boolean(),
});
export type TabSession = Omit<z.infer<typeof TabSessionSchema>, 'system'> & {
  readonly system: PersonSendsSystem;
};

/**
 * True while the tab still holds this very session, read anew. Every write after a server call
 * asks first, so a Stop, a closed tab or a lost permission in the meantime is never undone
 * (Security, part 4 point 1).
 */
export async function stillOpen(
  sessions: Pick<SessionStore, 'get'>,
  tabId: number,
  s: Pick<TabSession, 'sessionId'>,
): Promise<boolean> {
  const now = await sessions.get(tabId);
  return now !== null && now.sessionId === s.sessionId;
}

const keyOf = (tabId: number) => `step.tab.${String(tabId)}`;
/** The tabs with a session, kept in storage too, so a restarted worker still finds them. */
const TABS = 'step.tabs';
const TabsSchema = z.array(z.number().int().nonnegative()).max(500);
/**
 * Checks seen and not yet taken by the server (Security, part 4 point 2). A check ends filling in
 * its application for good (D16), so it is kept here until `ended` answered, sent again before the
 * next `open`, and while it is here nothing is filled for that application.
 */
const CHECKS = 'step.checks';
const PendingCheckSchema = z.strictObject({
  sessionId: z.uuid(),
  applicationId: z.uuid(),
  reason: z.enum(['check', 'blocked']),
});
type PendingCheck = z.infer<typeof PendingCheckSchema>;
const ChecksSchema = z.array(PendingCheckSchema).max(500);

export interface SessionStore {
  get(tabId: number): Promise<TabSession | null>;
  put(tabId: number, s: TabSession): Promise<void>;
  drop(tabId: number): Promise<void>;
  /** Every tab with an open session, for a permission the person took away. */
  all(): Promise<[number, TabSession][]>;
  savedKeys(sessionId: string): readonly string[] | undefined;
  checks(): Promise<PendingCheck[]>;
  addCheck(c: PendingCheck): Promise<void>;
  removeCheck(sessionId: string): Promise<void>;
  setSavedKeys(sessionId: string, keys: readonly string[]): void;
}

export function createSessionStore(area: StorageArea): SessionStore {
  const saved = new Map<string, readonly string[]>();
  const tabs = async (): Promise<number[]> => {
    const parsed = TabsSchema.safeParse((await area.get(TABS))[TABS]);
    return parsed.success ? parsed.data : [];
  };
  const setTabs = (list: readonly number[]) => area.set({ [TABS]: [...new Set(list)] });
  const get = async (tabId: number): Promise<TabSession | null> => {
    const raw = (await area.get(keyOf(tabId)))[keyOf(tabId)];
    const parsed = TabSessionSchema.safeParse(raw);
    return parsed.success ? (parsed.data as TabSession) : null;
  };
  const checks = async (): Promise<PendingCheck[]> => {
    const parsed = ChecksSchema.safeParse((await area.get(CHECKS))[CHECKS]);
    return parsed.success ? parsed.data : [];
  };
  return {
    get,
    checks,
    async addCheck(c) {
      const list = (await checks()).filter((x) => x.sessionId !== c.sessionId);
      await area.set({ [CHECKS]: [...list, c] });
    },
    async removeCheck(sessionId) {
      await area.set({ [CHECKS]: (await checks()).filter((x) => x.sessionId !== sessionId) });
    },
    async put(tabId, s) {
      await setTabs([...(await tabs()), tabId]);
      await area.set({ [keyOf(tabId)]: s });
    },
    async drop(tabId) {
      const s = await get(tabId);
      if (s !== null) saved.delete(s.sessionId);
      await setTabs((await tabs()).filter((t) => t !== tabId));
      await area.remove(keyOf(tabId));
    },
    async all() {
      const out: [number, TabSession][] = [];
      for (const tabId of await tabs()) {
        const s = await get(tabId);
        if (s !== null) out.push([tabId, s]);
      }
      return out;
    },
    savedKeys: (id) => saved.get(id),
    setSavedKeys: (id, keys) => {
      saved.set(id, keys);
    },
  };
}
