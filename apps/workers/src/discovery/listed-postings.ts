import type { ListedPostings } from '@autopilot/db';
import type { RefreshWrite } from '@autopilot/sources';

/** Every posting the listing named, by source: stored, unchanged or set aside. */
export function listedPostings(
  write: RefreshWrite,
  sourceId: (key: string) => string,
): ListedPostings[] {
  const ids = new Map<string, string[]>();
  for (const p of [...write.jobs, ...write.unchanged, ...(write.quarantined ?? [])]) {
    const list = ids.get(p.sourceKey) ?? [];
    list.push(p.externalId);
    ids.set(p.sourceKey, list);
  }
  return [...ids].map(([key, externalIds]) => ({ sourceId: sourceId(key), externalIds }));
}
