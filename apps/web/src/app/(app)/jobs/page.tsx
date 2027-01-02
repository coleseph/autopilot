import type { QueueItem, ShelfItem } from '@autopilot/contracts';
import { EmptyState, ErrorState, LinkTabs, PageHeader, Pagination } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadFeed, loadProfiles, loadShelf } from '../../../lib/jobs-api.js';
import Link from 'next/link';
import {
  applyFeed,
  FAILURE_TEXT,
  feedSearch,
  filtersActive,
  parseFeedState,
  VIEW_LABEL,
  type FeedState,
} from '../../../lib/jobs-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import { QueueCard, ShelfCard } from './card.js';
import { JobFilters } from './filters.js';
import { AllJobs } from './all-jobs.js';
import { MarkedSection } from './role-marks.js';

export const metadata: Metadata = { title: 'Jobs' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

const href = (state: FeedState, change: Partial<FeedState>) =>
  `/jobs?${feedSearch({ ...state, page: 1, ...change })}`;

/** One page of the matching jobs, with the links to the others. */
function Matches({
  list,
  state,
}: {
  list: ReturnType<typeof applyFeed<QueueItem>>;
  state: FeedState;
}) {
  return (
    <>
      <ul>
        {list.shown.map((item) => (
          <QueueCard key={item.matchId} item={item} />
        ))}
      </ul>
      {list.pages === 1 ? null : (
        <Pagination
          prevHref={list.page > 1 ? href(state, { page: list.page - 1 }) : undefined}
          nextHref={list.page < list.pages ? href(state, { page: list.page + 1 }) : undefined}
          summary={`Page ${String(list.page)} of ${String(list.pages)}`}
        />
      )}
    </>
  );
}

/**
 * The cap line, the filters and the jobs for the chosen profile, one list in strength order. How a
 * job gets sent is not a tab; an old `?lane=` address opens this list too.
 */
function ForYou({
  state,
  profileId,
  remaining,
  items,
}: {
  state: FeedState;
  profileId: string;
  remaining: { day: number; week: number };
  items: readonly QueueItem[];
}) {
  const list = applyFeed(items, state);
  const workTypes = [...new Set(items.flatMap((i) => (i.workType === null ? [] : [i.workType])))];
  return (
    <>
      <p>
        You can start {String(remaining.day)} more today and {String(remaining.week)} more this week
        for this profile.
      </p>
      <section aria-labelledby="for-you-heading">
        <h2 id="for-you-heading">For you</h2>
        <JobFilters state={state} profileId={profileId} workTypes={workTypes} />
        {filtersActive(state) ? (
          <p>
            <a href={href(parseFeedState({ profile: profileId }), {})}>Clear the filters</a>
          </p>
        ) : null}
        {list.total === 0 ? (
          <EmptyState
            title={items.length === 0 ? 'No jobs for you right now' : 'No jobs pass these filters'}
            description={list.loosen ?? 'New matches show up here as they are found and scored.'}
          />
        ) : (
          <Matches list={list} state={state} />
        )}
      </section>
    </>
  );
}

/** Kept jobs, or the ones skipped in the last 30 days. */
function Shelf({ view, items }: { view: 'saved' | 'skipped'; items: readonly ShelfItem[] }) {
  return (
    <section aria-labelledby="shelf-heading">
      <h2 id="shelf-heading">{VIEW_LABEL[view]}</h2>
      {view === 'skipped' ? <p>You can bring a skipped job back for 30 days.</p> : null}
      {items.length === 0 ? (
        <EmptyState
          title={view === 'saved' ? 'Nothing saved yet' : 'Nothing skipped lately'}
          description={
            view === 'saved'
              ? 'Press “Save for later” on a job and it waits here.'
              : 'Jobs you skip are listed here.'
          }
        />
      ) : (
        <ul>
          {items.map((item) => (
            <ShelfCard key={item.matchId} item={item} view={view} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The profile named in the URL, else the default one, else the first. */
function chooseProfile<P extends { readonly id: string; readonly isDefault: boolean }>(
  active: readonly P[],
  wanted: string | undefined,
): P | undefined {
  return active.find((p) => p.id === wanted) ?? active.find((p) => p.isDefault) ?? active[0];
}

function AddCompanyLink() {
  return (
    <p>
      Missing a company? <Link href="/jobs/companies">Add its careers page</Link>.
    </p>
  );
}

type TabId = 'matches' | 'all' | 'saved' | 'skipped';

/** The four tabs, in the same order on every view. The profile stays in the address when there is one. */
function JobTabs({ current, profile }: { current: TabId; profile: string | null }) {
  const at = (view: string) =>
    `/jobs${view === '' && profile === null ? '' : `?${[view === '' ? '' : `view=${view}`, profile === null ? '' : `profile=${profile}`].filter(Boolean).join('&')}`}`;
  const tabs: readonly [TabId, string, string][] = [
    ['matches', VIEW_LABEL.matches, at('')],
    ['all', 'All jobs', '/jobs?view=all'],
    ['saved', VIEW_LABEL.saved, at('saved')],
    ['skipped', VIEW_LABEL.skipped, at('skipped')],
  ];
  return (
    <LinkTabs
      label="Your jobs"
      items={tabs.map(([id, label, to]) => ({ href: to, label, current: id === current }))}
    />
  );
}

/** T-962: All jobs needs no profile, so a person can search before finishing onboarding. */
function AllJobsView({
  raw,
  deps,
}: {
  raw: Record<string, string | string[] | undefined>;
  deps: Awaited<ReturnType<typeof serverDeps>>;
}) {
  return (
    <>
      <PageHeader title="Jobs" />
      <JobTabs current="all" profile={null} />
      <AllJobs raw={raw} deps={deps} />
    </>
  );
}

/** Saved and Hidden need no profile: the jobs a person saved or hid from search are theirs alone. */
function MarksOnlyView({
  kind,
  deps,
}: {
  kind: 'saved' | 'hidden';
  deps: Awaited<ReturnType<typeof serverDeps>>;
}) {
  return (
    <>
      <PageHeader title="Jobs" />
      <JobTabs current={kind === 'saved' ? 'saved' : 'skipped'} profile={null} />
      <MarkedSection kind={kind} deps={deps} />
    </>
  );
}

export default async function JobsPage({ searchParams }: Props) {
  const [q, deps] = [await searchParams, await serverDeps()];
  if (one(q.view) === 'all') return <AllJobsView raw={q} deps={deps} />;
  const profiles = await loadProfiles(deps);
  const marksView = one(q.view) === 'saved' ? 'saved' : one(q.view) === 'skipped' ? 'hidden' : null;
  if (!profiles.ok) {
    if (marksView !== null) return <MarksOnlyView kind={marksView} deps={deps} />;
    return (
      <>
        <PageHeader title="Jobs" />
        <ErrorState
          title="Could not load your profiles"
          description={FAILURE_TEXT[profiles.reason]}
        />
      </>
    );
  }
  const active = profiles.value.filter((p) => p.archivedAt === null);
  if (active.length === 0) {
    if (marksView !== null) return <MarksOnlyView kind={marksView} deps={deps} />;
    return (
      <>
        <PageHeader title="Jobs" />
        <EmptyState
          title="Make a profile to see jobs"
          description="Jobs are matched to a profile. Create one and your feed fills within minutes."
        />
      </>
    );
  }
  const profile = chooseProfile(active, one(q.profile));
  if (profile === undefined) return null;
  const state = {
    ...parseFeedState(Object.fromEntries(Object.entries(q).map(([k, v]) => [k, one(v)] as const))),
    profile: profile.id,
  };

  return (
    <>
      <PageHeader title="Jobs" />
      <AddCompanyLink />
      <LinkTabs
        label="Profiles"
        items={active.map((p) => ({
          href: href(state, { profile: p.id }),
          label: p.name,
          current: p.id === profile.id,
        }))}
      />
      <JobTabs current={state.view} profile={profile.id} />
      <Body state={state} profileId={profile.id} deps={deps} />
    </>
  );
}

async function Body({
  state,
  profileId,
  deps,
}: {
  state: FeedState;
  profileId: string;
  deps: Awaited<ReturnType<typeof serverDeps>>;
}) {
  const failed = (reason: keyof typeof FAILURE_TEXT) => (
    <ErrorState title="Could not load your jobs" description={FAILURE_TEXT[reason]} />
  );
  if (state.view !== 'matches') {
    const shelf = await loadShelf(deps, profileId, state.view);
    if (!shelf.ok) return failed(shelf.reason);
    return (
      <>
        <Shelf view={state.view} items={shelf.value} />
        <MarkedSection kind={state.view === 'saved' ? 'saved' : 'hidden'} deps={deps} />
      </>
    );
  }
  const feed = await loadFeed(deps, profileId);
  if (!feed.ok) return failed(feed.reason);
  return (
    <ForYou
      state={state}
      profileId={profileId}
      remaining={feed.value.remaining}
      items={feed.value.items}
    />
  );
}
