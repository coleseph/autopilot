/**
 * T-855: which disclosed employer is this posting's company? Conservative on purpose: an exact key and
 * nothing fuzzy. Two employers with one key, or a reported match (`hidden` holds `<company key>|<employer id>`), show nothing, because a wrong company
 * match is worse than none (F-82).
 */
import { employerKey } from './normalize.js';

export interface Employers {
  /** key -> the distinct employer ids that share it (an id names the key and the state of a disclosure row). */
  readonly byKey: ReadonlyMap<string, readonly string[]>;
}

export function indexEmployers(entries: Iterable<{ id: string; name: string }>): Employers {
  const byKey = new Map<string, string[]>();
  for (const e of entries) {
    const key = employerKey(e.name);
    if (key === null) continue;
    const ids = byKey.get(key) ?? [];
    if (!ids.includes(e.id)) ids.push(e.id);
    byKey.set(key, ids);
  }
  return { byKey };
}

/**
 * The one employer id, or null when the name has no key, no employer has it, two do, or the match was
 * reported and waits for a check (`hidden`).
 */
export function matchEmployer(
  employers: Employers,
  companyName: string,
  hidden: ReadonlySet<string> = new Set(),
): string | null {
  const key = employerKey(companyName);
  if (key === null) return null;
  const ids = employers.byKey.get(key);
  if (ids?.length !== 1) return null;
  const id = ids[0] ?? null;
  return id === null || hidden.has(`${key}|${id}`) ? null : id;
}
