import {
  CADENCE_LABEL,
  channelsText,
  describeFilters,
  REMOTE_LABEL,
  SAVED_SEARCH_EMPTY,
  SAVED_SEARCH_FAILURE,
  SAVED_SEARCH_INTRO,
  type SavedSearchView,
} from '@autopilot/app-client/saved-searches';
import { Button, Card, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadSavedSearches } from '../../../../lib/saved-searches-api.js';
import { serverDeps } from '../../../../lib/server-api.js';
import {
  createSavedSearchAction,
  deleteSavedSearchAction,
  pauseSavedSearchAction,
} from './actions.js';

export const metadata: Metadata = { title: 'Saved searches' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Row({ item }: { readonly item: SavedSearchView }) {
  return (
    <li>
      <strong>{item.name}</strong>
      {item.paused ? ' (paused)' : null}
      <p>
        {describeFilters(item.filters)}. Tell me {CADENCE_LABEL[item.cadence].toLowerCase()},{' '}
        {channelsText(item)}.
      </p>
      <form action={pauseSavedSearchAction}>
        <input type="hidden" name="id" value={item.id} />
        <input type="hidden" name="paused" value={item.paused ? 'false' : 'true'} />
        <Button type="submit">{item.paused ? 'Resume' : 'Pause'}</Button>
      </form>
      <form action={deleteSavedSearchAction}>
        <input type="hidden" name="id" value={item.id} />
        <Button type="submit">Delete</Button>
      </form>
    </li>
  );
}

/** What a search from All jobs brings along, so the person saves the search they are looking at. */
interface Prefill {
  readonly q: string;
  readonly remote: readonly string[];
}

function prefillOf(q: Record<string, string | string[] | undefined>): Prefill {
  const words = one(q.q)?.trim().slice(0, 200) ?? '';
  const raw = q.remote;
  const list = typeof raw === 'string' ? [raw] : (raw ?? []);
  return { q: words, remote: list.filter((r) => r in REMOTE_LABEL) };
}

function CreateForm({ prefill }: { readonly prefill: Prefill }) {
  return (
    <Card>
      <h2>Save a new search</h2>
      <form action={createSavedSearchAction}>
        <label>
          Name
          <input name="name" required maxLength={80} />
        </label>
        <label>
          Words to look for
          <input name="q" maxLength={200} defaultValue={prefill.q} />
        </label>
        <fieldset>
          <legend>Where you would work</legend>
          {Object.entries(REMOTE_LABEL).map(([value, label]) => (
            <label key={value}>
              <input
                type="checkbox"
                name="remote"
                value={value}
                defaultChecked={prefill.remote.includes(value)}
              />{' '}
              {label}
            </label>
          ))}
        </fieldset>
        <label>
          Tell me
          <select name="cadence" defaultValue="daily">
            {Object.entries(CADENCE_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" name="byEmail" /> Email me
        </label>
        <label>
          <input type="checkbox" name="byPush" /> Send me a push
        </label>
        <Button type="submit">Save search</Button>
      </form>
    </Card>
  );
}

export default async function SavedSearchesPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadSavedSearches(await serverDeps());
  const error = one(q.error);
  const failure =
    error === undefined
      ? undefined
      : SAVED_SEARCH_FAILURE[error as keyof typeof SAVED_SEARCH_FAILURE];
  return (
    <>
      <PageHeader title="Saved searches" description={SAVED_SEARCH_INTRO} />
      {one(q.saved) === '1' ? <p role="status">Saved.</p> : null}
      {one(q.deleted) === '1' ? <p role="status">Deleted.</p> : null}
      {failure === undefined ? null : <p role="alert">{failure}</p>}
      {res.ok ? (
        <>
          {res.value.length === 0 ? <p>{SAVED_SEARCH_EMPTY}</p> : null}
          <ul>
            {res.value.map((item) => (
              <Row key={item.id} item={item} />
            ))}
          </ul>
          <CreateForm prefill={prefillOf(q)} />
        </>
      ) : (
        <ErrorState
          title="We could not load your saved searches"
          description={SAVED_SEARCH_FAILURE[res.reason]}
        />
      )}
    </>
  );
}
