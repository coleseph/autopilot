/** What the saved-searches screens say, and how a form becomes a request body (T-963). */
import type { FailureReason } from '../outcome.js';
import type { SavedSearchCreate, SavedSearchFilters, SavedSearchView } from '@autopilot/contracts';

export const CADENCE_LABEL = {
  instant: 'As they arrive',
  daily: 'Once a day',
  weekly: 'Once a week',
} as const;

export const REMOTE_LABEL = { remote: 'Remote', hybrid: 'Hybrid', onsite: 'On site' } as const;

export const SAVED_SEARCH_INTRO =
  'Save a search and we tell you when new jobs match it. You always see them in the app; you can also get an email or a push.';
export const SAVED_SEARCH_EMPTY = 'You have no saved searches yet.';
export const SAVED_SEARCH_LIMIT = 'You can keep 25 saved searches. Delete one to add another.';

export const SAVED_SEARCH_FAILURE: Record<FailureReason, string> = {
  signed_out: 'Please sign in again.',
  step_up_required: 'Please confirm it is you, then try again.',
  enroll_factor: 'Please set up a second step first.',
  limit_reached: SAVED_SEARCH_LIMIT,
  invalid: 'Check the name and the words, then try again.',
  not_found: 'That search is gone.',
  unavailable: 'We could not reach the server. Try again in a moment.',
};

/** One line that says what a search looks for, in the person's own words; never a count or an id. */
export function describeFilters(f: SavedSearchFilters): string {
  const parts: string[] = [];
  if (f.q !== undefined && f.q !== '') parts.push(`"${f.q}"`);
  if (f.remote !== undefined && f.remote.length > 0) {
    parts.push(f.remote.map((r) => REMOTE_LABEL[r]).join(' or '));
  }
  if (f.minPay !== undefined) parts.push(`${f.minPay.toLocaleString('en-US')} or more a year`);
  if (f.postedWithin !== undefined) parts.push(`posted in the last ${String(f.postedWithin)} days`);
  return parts.length === 0 ? 'Every job' : parts.join(', ');
}

export function channelsText(s: Pick<SavedSearchView, 'byEmail' | 'byPush'>): string {
  const ways = ['in the app'];
  if (s.byEmail) ways.push('by email');
  if (s.byPush) ways.push('by push');
  return ways.join(', ');
}

/** What a create form holds, read from the form by the screen (app-client has no DOM types). */
export interface CreateInput {
  readonly name: string;
  readonly q: string;
  readonly remote: readonly string[];
  readonly cadence: string;
  readonly byEmail: boolean;
  readonly byPush: boolean;
}

/** The request body a create form asks for, or undefined when it cannot be one. */
export function createBodyOf(input: CreateInput): SavedSearchCreate | undefined {
  const name = input.name.trim();
  if (name === '' || !(input.cadence in CADENCE_LABEL)) return undefined;
  const filters: SavedSearchFilters = {};
  const q = input.q.trim();
  if (q !== '') filters.q = q;
  const kinds = input.remote.filter((r) => r in REMOTE_LABEL);
  if (kinds.length > 0) filters.remote = kinds as NonNullable<SavedSearchFilters['remote']>;
  return {
    name,
    filters,
    cadence: input.cadence as SavedSearchCreate['cadence'],
    byEmail: input.byEmail,
    byPush: input.byPush,
  };
}
