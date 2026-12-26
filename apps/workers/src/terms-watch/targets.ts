/**
 * What the terms watcher fetches and where it may go (T-953 D5). Everything comes from the register:
 * the pages are the register's `termsUrl`s, and the only hosts the worker may reach are those pages'
 * hosts. A register edit that adds a page adds its host here and nowhere else (watchdog condition 4).
 */
import { TERMS_REGISTER } from '@autopilot/core';
import type { TermsEntry } from '@autopilot/contracts';

export interface TermsWatchTarget {
  readonly url: string;
  /** Every register entry that names this page, with its re-read date. */
  readonly entries: readonly { readonly key: string; readonly rereadBy: string }[];
}

export const entryKey = (e: Pick<TermsEntry, 'system' | 'employer'>): string =>
  e.employer === undefined ? e.system : `${e.system}/${e.employer}`;

export function termsWatchTargets(
  register: readonly TermsEntry[] = TERMS_REGISTER,
): TermsWatchTarget[] {
  const byUrl = new Map<string, { key: string; rereadBy: string }[]>();
  for (const e of register) {
    const list = byUrl.get(e.termsUrl) ?? [];
    list.push({ key: entryKey(e), rereadBy: e.rereadBy });
    byUrl.set(e.termsUrl, list);
  }
  return [...byUrl.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([url, entries]) => ({ url, entries: entries.sort((x, y) => (x.key < y.key ? -1 : 1)) }));
}

/** The hosts of the register's terms pages, and no others. */
export function termsWatchHosts(register: readonly TermsEntry[] = TERMS_REGISTER): string[] {
  return [...new Set(register.map((e) => new URL(e.termsUrl).hostname.toLowerCase()))].sort();
}

export const TERMS_WATCH_HOSTS: readonly string[] = termsWatchHosts();
