/**
 * An employer that left a hiring system (T-829 part 2). When a board is retired as gone, look for the
 * employer on the other systems and name each board that may be where it moved, with the evidence:
 * the same board name on another system, or a link to another system on the company's careers page.
 * A candidate counts only if it lists at least one job (an empty board proves nothing), so a name
 * that merely exists elsewhere is never proposed. This only finds; nothing here registers a board.
 */
import { probeBoard } from './health.js';
import { discoverFromPage, type DiscoverDeps } from './discover.js';
import type { BoardJobCheck } from './user-board.js';

/** The systems the crawler reads (see ats/index.ts). */
export const MOVE_TARGETS = [
  'greenhouse',
  'lever',
  'ashby',
  'recruitee',
  'smartrecruiters',
  'workable',
] as const;

export interface MovedBoard {
  readonly ats: string;
  readonly slug: string;
  readonly evidence: 'same_slug' | 'careers_link';
  /** Where a link was found (a host and path, never page content). */
  readonly detail?: string | undefined;
}

export interface MoveDeps extends DiscoverDeps {
  readonly hasJobs: BoardJobCheck;
}

const careersUrl = (domain: string): string => `https://${domain}/careers`;

export async function findMovedBoards(
  deps: MoveDeps,
  retired: { readonly ats: string; readonly slug: string; readonly domain?: string | null },
  signal?: AbortSignal,
): Promise<MovedBoard[]> {
  const found = new Map<string, MovedBoard>();
  const consider = async (c: MovedBoard): Promise<void> => {
    const key = `${c.ats}/${c.slug}`;
    if (found.has(key) || (c.ats === retired.ats && c.slug === retired.slug)) return;
    if ((await deps.hasJobs({ ats: c.ats, slug: c.slug, url: '' })) === 'jobs') found.set(key, c);
  };
  for (const ats of MOVE_TARGETS) {
    if (ats === retired.ats) continue;
    const probe = await probeBoard(deps.fetcher, { ats, slug: retired.slug }, signal);
    if (probe.kind === 'ok') await consider({ ats, slug: retired.slug, evidence: 'same_slug' });
  }
  if (retired.domain !== undefined && retired.domain !== null && retired.domain !== '') {
    const page = await discoverFromPage(deps, careersUrl(retired.domain));
    if (page.kind === 'ok')
      for (const b of page.boards)
        await consider({
          ats: b.ats,
          slug: b.slug,
          evidence: 'careers_link',
          detail: `${retired.domain}/careers`,
        });
  }
  return [...found.values()];
}
