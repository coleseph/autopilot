/**
 * User-added companies (T-304, AB-04). A submission is accepted only if it is a known ATS board
 * or a career page with JobPosting markup; aggregator URLs are never fetched; each user is capped.
 * Per-host request limits are global (HostLimiter), so many users cannot multiply load on one host.
 */
import { resolveJobUrl } from '../core/resolver.js';
import { boardFromUrl } from './boards.js';
import { discoverFromPage, type DiscoverDeps } from './discover.js';
import type { RegistryStore } from './types.js';

export const MAX_USER_COMPANIES = 25;

export type UserBoardResult =
  | { readonly status: 'added' | 'exists'; readonly ats: string; readonly slug: string }
  | {
      readonly status: 'rejected';
      readonly reason:
        | 'limit'
        | 'invalid_url'
        | 'aggregator'
        | 'not_a_board'
        | 'robots'
        | 'unreachable'
        | 'no_jobs'
        | 'unsupported';
    };

/** With an authorizer the result may also be a refusal of the board's owner (T-967 D3). */
export type AuthorizedBoardResult =
  UserBoardResult | { readonly status: 'rejected'; readonly reason: 'not_your_domain' };

/** One listing call to a board that is not yet in the registry (T-951 AC 4). */
export type BoardJobCheck = (board: {
  readonly ats: string;
  readonly slug: string;
  readonly url: string;
}) => Promise<'jobs' | 'none' | 'unreachable' | 'unsupported'>;

/**
 * T-967 D3: decides whether the caller may add this board at all. It runs after the board is read
 * and before the registry store is touched, so a refused link leaves no company_boards row.
 */
export type BoardAuthorizer = (board: {
  readonly ats: string;
  readonly slug: string;
  readonly url: string;
}) => Promise<boolean>;

type Deps = DiscoverDeps & { readonly store: RegistryStore; readonly hasJobs?: BoardJobCheck };
type Input = { readonly userId: string; readonly url: string };

export function addUserBoard(deps: Deps, input: Input): Promise<UserBoardResult>;
export function addUserBoard(
  deps: Deps & { readonly authorize: BoardAuthorizer },
  input: Input,
): Promise<AuthorizedBoardResult>;
export async function addUserBoard(
  deps: Deps & { readonly authorize?: BoardAuthorizer },
  input: Input,
): Promise<AuthorizedBoardResult> {
  if ((await deps.store.countAddedBy(input.userId)) >= MAX_USER_COMPANIES) {
    return { status: 'rejected', reason: 'limit' };
  }
  const resolved = resolveJobUrl(input.url);
  if (resolved.kind === 'aggregator') return { status: 'rejected', reason: 'aggregator' };
  if (resolved.kind === 'invalid') return { status: 'rejected', reason: 'invalid_url' };

  let ats: string;
  let slug: string;
  let url: string;
  const direct = boardFromUrl(input.url);
  if (direct) {
    ({ ats, slug } = direct);
    url = direct.boardUrl;
  } else {
    const page = await discoverFromPage(deps, input.url);
    if (page.kind === 'forbidden') return { status: 'rejected', reason: 'aggregator' };
    if (page.kind === 'disallowed') return { status: 'rejected', reason: 'robots' };
    if (page.kind === 'unreachable') return { status: 'rejected', reason: 'unreachable' };
    if (page.kind === 'not_html') return { status: 'rejected', reason: 'not_a_board' };
    const linked = page.boards[0];
    if (linked) {
      ({ ats, slug } = linked);
      url = linked.boardUrl;
    } else if (page.jobPostingCount > 0) {
      const u = new URL(input.url);
      ats = 'jsonld';
      slug = u.hostname.toLowerCase();
      url = u.href;
    } else {
      return { status: 'rejected', reason: 'not_a_board' };
    }
  }
  if (deps.authorize !== undefined && !(await deps.authorize({ ats, slug, url }))) {
    return { status: 'rejected', reason: 'not_your_domain' };
  }
  // A board joins the crawl only after a reader for it lists at least one job.
  if (deps.hasJobs !== undefined) {
    const seen = await deps.hasJobs({ ats, slug, url });
    if (seen === 'unsupported') return { status: 'rejected', reason: 'unsupported' };
    if (seen === 'unreachable') return { status: 'rejected', reason: 'unreachable' };
    if (seen === 'none') return { status: 'rejected', reason: 'no_jobs' };
  }
  const r = await deps.store.addUserBoard({
    userId: input.userId,
    ats: ats as 'greenhouse',
    slug,
    url,
  });
  return { status: r.created || !r.confirmed ? 'added' : 'exists', ats, slug };
}
