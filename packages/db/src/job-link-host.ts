/**
 * T-961 D10: a posting link is shown as a link only when it is https and on the host the copy was
 * crawled from. Anything else is returned as no link, and the client shows the source name as text.
 * The domains below are the ones each hiring system or aggregator posts under (the crawl hosts are
 * in packages/sources/src/core/lanes.ts, which db may not import).
 */
const SOURCE_DOMAINS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  greenhouse: ['greenhouse.io'],
  lever: ['lever.co'],
  ashby: ['ashbyhq.com'],
  smartrecruiters: ['smartrecruiters.com'],
  workable: ['workable.com'],
  recruitee: ['recruitee.com'],
  teamtailor: ['teamtailor.com'],
  hn_whos_hiring: ['ycombinator.com'],
  the_muse: ['themuse.com'],
  arbeitnow: ['arbeitnow.com'],
  adzuna: ['adzuna.com'],
  usajobs: ['usajobs.gov'],
});

const within = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

function hostOf(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * `link` when it is https and on the crawled source's domain (the hiring system's, or the host of
 * the company-site board's own address); otherwise null. A copy with no board (an employer's own
 * posting) is checked for https only by the caller.
 */
export function linkOnSourceHost(
  link: string | null,
  board: { readonly ats: string | null; readonly url: string | null },
): string | null {
  const host = hostOf(link);
  if (link === null || host === null || new URL(link).protocol !== 'https:') return null;
  const listed = board.ats === null ? undefined : SOURCE_DOMAINS[board.ats];
  const own = hostOf(board.url);
  const domains: readonly string[] = listed ?? (own === null ? [] : [own]);
  return domains.some((d) => within(host, d)) ? link : null;
}
