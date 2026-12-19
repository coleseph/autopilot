import type { QueueItem } from '@autopilot/contracts';
import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { cookies } from 'next/headers';
import { loadFeed, loadProfiles } from '../../../lib/jobs-api.js';
import {
  FAILURE_TEXT,
  GHOST_TEXT,
  LANES,
  LANE_BLURB,
  LANE_LABEL,
  NOTICE_TEXT,
  SKIP_OPTIONS,
  ageText,
  ghostDetail,
  ghostLevel,
  knockoutLines,
  laneLine,
  parseLane,
  splitByLane,
  type FeedLane,
} from '../../../lib/jobs-view.js';
import { acceptAction, skipAction } from './actions.js';

export const metadata: Metadata = { title: 'Jobs' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Card1({ item, profile, lane }: { item: QueueItem; profile: string; lane: FeedLane }) {
  const ghost = ghostLevel(item.ghostScore);
  return (
    <li>
      <Card>
        <h3>
          {item.title}
          {item.company === null ? '' : ` at ${item.company}`}
        </h3>
        <p>
          Fit {String(Math.round(item.fit))} out of 100. Application strength{' '}
          {String(Math.round(item.strength.score))}. {ageText(item.ageDays)}.
        </p>
        <p>{laneLine(item)}</p>
        {item.knockouts.length === 0 ? null : (
          <div>
            <p>This posting says:</p>
            <ul>
              {knockoutLines(item).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>
        )}
        {ghost === 'none' ? null : (
          <p>
            <Badge>{GHOST_TEXT[ghost]}</Badge> {ghostDetail(item.ghostReasons)}
          </p>
        )}
        <form action={acceptAction}>
          <input type="hidden" name="matchId" value={item.matchId} />
          <input type="hidden" name="profile" value={profile} />
          <input type="hidden" name="lane" value={lane} />
          <Button type="submit">Add to my applications</Button>
        </form>
        <form action={skipAction}>
          <input type="hidden" name="matchId" value={item.matchId} />
          <input type="hidden" name="profile" value={profile} />
          <input type="hidden" name="lane" value={lane} />
          <label>
            Skip because{' '}
            <select name="reason" defaultValue="not_interested">
              {SKIP_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>{' '}
          <Button type="submit" variant="secondary">
            Skip
          </Button>
        </form>
      </Card>
    </li>
  );
}

export default async function JobsPage({ searchParams }: Props) {
  const q = await searchParams;
  const jar = await cookies();
  const deps = {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
  const error = one(q.error);
  const notice = one(q.notice);
  const banner =
    error !== undefined ? (
      <p role="alert">
        {Object.hasOwn(FAILURE_TEXT, error)
          ? FAILURE_TEXT[error as keyof typeof FAILURE_TEXT]
          : FAILURE_TEXT.unavailable}
      </p>
    ) : notice !== undefined && Object.hasOwn(NOTICE_TEXT, notice) ? (
      <p role="status">{NOTICE_TEXT[notice]}</p>
    ) : null;

  const profiles = await loadProfiles(deps);
  if (!profiles.ok) {
    return (
      <>
        <h1>Jobs</h1>
        {banner}
        <ErrorState
          title="Could not load your profiles"
          description={FAILURE_TEXT[profiles.reason]}
        />
      </>
    );
  }
  const active = profiles.value.filter((p) => p.archivedAt === null);
  if (active.length === 0) {
    return (
      <>
        <h1>Jobs</h1>
        {banner}
        <EmptyState
          title="Make a profile to see jobs"
          description="Jobs are matched to a profile. Create one and your feed fills within minutes."
        />
      </>
    );
  }
  const chosen =
    active.find((p) => p.id === one(q.profile)) ?? active.find((p) => p.isDefault) ?? active[0];
  const profile = chosen ?? active[0];
  if (profile === undefined) return null;
  const lane = parseLane(one(q.lane));
  const feed = await loadFeed(deps, profile.id);
  const href = (p: string, l: FeedLane) => `/jobs?profile=${p}&lane=${l}`;
  const groups = feed.ok ? splitByLane(feed.value.items) : null;

  return (
    <>
      <h1>Jobs</h1>
      {banner}
      <nav aria-label="Profiles">
        <ul>
          {active.map((p) => (
            <li key={p.id}>
              <Link href={href(p.id, lane)} aria-current={p.id === profile.id ? 'true' : undefined}>
                {p.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {!feed.ok || groups === null ? (
        <ErrorState
          title="Could not load your jobs"
          description={FAILURE_TEXT[feed.ok ? 'unavailable' : feed.reason]}
        />
      ) : (
        <>
          <p>
            You can start {String(feed.value.remaining.day)} more today and{' '}
            {String(feed.value.remaining.week)} more this week for this profile.
          </p>
          <nav aria-label="Lanes">
            <ul>
              {LANES.map((l) => (
                <li key={l}>
                  <Link href={href(profile.id, l)} aria-current={l === lane ? 'page' : undefined}>
                    {LANE_LABEL[l]} ({String(groups[l].length)})
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <section aria-labelledby="lane-heading">
            <h2 id="lane-heading">{LANE_LABEL[lane]}</h2>
            <p>{LANE_BLURB[lane]}</p>
            {groups[lane].length === 0 ? (
              <EmptyState
                title={`No ${LANE_LABEL[lane]} jobs right now`}
                description="New matches show up here as they are found and scored."
              />
            ) : (
              <ul>
                {groups[lane].map((item) => (
                  <Card1 key={item.matchId} item={item} profile={profile.id} lane={lane} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </>
  );
}
