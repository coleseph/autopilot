/**
 * The start of onboarding (T-853 D3): one card for titles and place, and the first jobs on the same
 * page as soon as the place is saved. Forms post and come back, so both work without scripts.
 */
import { loadFeed, loadProfiles } from '@autopilot/app-client/jobs';
import type { OnboardingView } from '@autopilot/contracts';
import { Button, Card } from '@autopilot/ui';
import Link from 'next/link';
import { MAX_START_TITLES, START_ERROR_TEXT } from '../../../lib/onboarding-start.js';
import { searchTitles } from '../../../lib/profiles-api.js';
import { failureText } from '../../../lib/profiles-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import { call } from '../../../lib/support-api.js';
import { Facts } from '../jobs/card.js';
import { saveStartAction } from './actions.js';

type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (typeof v === 'string' ? v : '');

/** How many of the first jobs the page shows (AC 1 asks for at least 10). */
const FIRST_JOBS = 10;

function PlaceFields() {
  return (
    <fieldset>
      <legend>Where can you work?</legend>
      <p>
        <label htmlFor="s-place">City or state</label>{' '}
        <input id="s-place" name="place" maxLength={100} autoComplete="address-level2" />
      </p>
      {(['remote', 'hybrid', 'onsite'] as const).map((m) => (
        <p key={m}>
          <input id={`s-mode-${m}`} type="checkbox" name="mode" value={m} />{' '}
          <label htmlFor={`s-mode-${m}`}>
            {m === 'remote' ? 'Remote' : m === 'hybrid' ? 'Hybrid' : 'In the office'}
          </label>
        </p>
      ))}
    </fieldset>
  );
}

async function Results({ search, placeOpen }: { search: string; placeOpen: boolean }) {
  const found = await searchTitles(await serverDeps(), search);
  if (!found.ok) return <p role="alert">{failureText(found.reason)}</p>;
  if (found.value.hits.length === 0)
    return <p role="status">No titles matched that search. Try a shorter or more common word.</p>;
  return (
    <form action={saveStartAction} noValidate aria-labelledby="start-heading">
      <input type="hidden" name="tq" value={search} />
      <fieldset>
        <legend>Choose up to {String(MAX_START_TITLES)} titles</legend>
        {found.value.hits.map((h) => (
          <p key={h.id}>
            <input id={`s-t-${h.id}`} type="checkbox" name="titleId" value={h.id} />{' '}
            <label htmlFor={`s-t-${h.id}`}>
              {h.title} <span>({h.familyName})</span>
            </label>
            <input type="hidden" name={`label:${h.id}`} value={h.title} />
          </p>
        ))}
      </fieldset>
      {found.value.attributions.map((a) => (
        <p key={a.tag}>
          {a.text} <a href={a.url}>{a.licence}</a>
        </p>
      ))}
      {placeOpen ? <PlaceFields /> : null}
      <Button type="submit">Show me jobs</Button>
    </form>
  );
}

/** Only the place, for a person whose titles are saved already (a claim without a place). */
function PlaceOnly() {
  return (
    <form action={saveStartAction} noValidate aria-labelledby="start-heading">
      <PlaceFields />
      <Button type="submit">Show me jobs</Button>
    </form>
  );
}

/** The titles and place card, for whichever of titles, profile and targets is current. */
export function StartCard({
  q,
  titlesOpen,
  placeOpen,
}: {
  q: Query;
  titlesOpen: boolean;
  placeOpen: boolean;
}) {
  const search = one(q.tq).trim().slice(0, 100);
  const error = one(q.start);
  const alert = Object.hasOwn(START_ERROR_TEXT, error) ? (
    <p role="alert">{START_ERROR_TEXT[error as keyof typeof START_ERROR_TEXT]}</p>
  ) : null;
  if (!titlesOpen) {
    return (
      <div id="start">
        <p>Say where you can work. We show you real jobs that fit right after.</p>
        {alert}
        <PlaceOnly />
      </div>
    );
  }
  return (
    <div id="start">
      <p>
        Say what job you want{placeOpen ? ' and where' : ''}. We show you real jobs that fit right
        after, before you upload anything. Tick every title you want from one search; you can add
        more on Profiles later.
      </p>
      {alert}
      <form method="get" role="search" aria-label="Search job titles" action="/onboarding#start">
        <label htmlFor="s-q">Job title</label>{' '}
        <input id="s-q" name="tq" type="search" defaultValue={search} maxLength={100} />{' '}
        <Button type="submit" variant="secondary">
          Search
        </Button>
      </form>
      {search === '' ? null : <Results search={search} placeOpen={placeOpen} />}
    </div>
  );
}

/**
 * The first jobs (T-853 D3, AC 1): the best fits of the default profile, with the T-852 facts. While
 * the first run is going, one status line and a way to look again.
 */
export async function FirstJobs({ view }: { view: OnboardingView }) {
  const deps = await serverDeps();
  const profiles = await loadProfiles((fn) => call(deps, fn));
  const profile = profiles.ok
    ? (profiles.value.find((p) => p.isDefault) ?? profiles.value[0])
    : undefined;
  const feed =
    profile === undefined ? undefined : await loadFeed((fn) => call(deps, fn), profile.id);
  const ran = view.steps.find((s) => s.id === 'first_results')?.status === 'done';
  const items = feed?.ok === true ? [...feed.value.items].sort((a, b) => b.fit - a.fit) : [];
  const shown = items.slice(0, FIRST_JOBS);
  return (
    <section id="first-jobs" aria-labelledby="first-jobs-heading">
      <h2 id="first-jobs-heading">Jobs that fit you</h2>
      {feed !== undefined && !feed.ok ? (
        <p role="alert">We could not load your jobs just now. Try again in a moment.</p>
      ) : shown.length === 0 && !ran ? (
        <>
          <p role="status">Finding jobs that fit you. This takes about a minute.</p>
          <p>
            <Link href={`/onboarding?at=${String(Date.now())}#first-jobs`}>
              Look for jobs again
            </Link>
          </p>
        </>
      ) : (
        <>
          <p role="status">
            {shown.length === 0
              ? 'No open jobs fit these titles and this place yet.'
              : `The ${String(shown.length)} that fit best of ${String(items.length)} so far.`}
            {shown.length < FIRST_JOBS ? ' More titles or Remote usually find more.' : ''}
          </p>
          <ul>
            {shown.map((item) => (
              <li key={item.matchId}>
                <Card>
                  <Facts job={item} />
                  <p>Fit {String(Math.round(item.fit))} out of 100.</p>
                </Card>
              </li>
            ))}
          </ul>
          <p>
            <Link href="/jobs">See all your jobs</Link>
            {shown.length < FIRST_JOBS ? (
              <>
                {' '}
                or <Link href="/profiles">change your titles and place</Link>
              </>
            ) : null}
          </p>
        </>
      )}
    </section>
  );
}
