/**
 * T-754 (W2's build condition 1): the reader never opens a form of a hiring system whose reading
 * note does not say `read`.
 *
 * A reading note (T-973, `packages/sources/src/ats/reading-notes.ts`) records what a system's terms
 * and robots.txt say about reading its pages by program. Workday's says `not_read`. The look step
 * of T-754 extends this reader with the hosts of further systems, so the refusal is here, ahead of
 * the host list and of whatever policy a caller passes: adding a host to a list cannot lift it.
 * A system T-973 names that has no note yet is unread, and unread is refused too.
 *
 * Layouts of such a system come only from our own vendor account (ADR-0040 limit 10), never from
 * an employer's form.
 */
import { TERMS_HOSTS } from '../../packages/contracts/src/submission-terms.js';
import {
  T973_SYSTEMS,
  readingNoteOf,
  type T973System,
} from '../../packages/sources/src/ats/reading-notes.js';

/**
 * Where a system serves employers' forms when that is not under the domains of its own site
 * (`TERMS_HOSTS`). Workday's careers sites live on two domains of their own.
 */
const FORM_DOMAINS: Readonly<Partial<Record<T973System, readonly string[]>>> = {
  workday: ['myworkdayjobs.com', 'myworkdaysite.com'],
};

const domainsOf = (system: T973System): readonly string[] => [
  ...TERMS_HOSTS[system],
  ...(FORM_DOMAINS[system] ?? []),
];

/** The systems whose pages the reader may not open: every T-973 system without a `read` note. */
export const notReadSystems = (): readonly T973System[] =>
  T973_SYSTEMS.filter((system) => readingNoteOf(system)?.verdict !== 'read');

/** The vendor domains of those systems. A host is matched at a label boundary, never by substring. */
export const notReadDomains = (): readonly string[] => notReadSystems().flatMap(domainsOf);

/** The system whose reading note refuses this host, or null when no note speaks of it. */
export function readingRefuses(host: string): T973System | null {
  const h = host.toLowerCase().replace(/\.$/u, '');
  for (const system of notReadSystems()) {
    if (domainsOf(system).some((d) => h === d || h.endsWith(`.${d}`))) return system;
  }
  return null;
}
