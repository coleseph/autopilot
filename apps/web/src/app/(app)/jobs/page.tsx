import type { QueueItem } from '@autopilot/contracts';
import {
  ActionForm,
  Badge,
  Card,
  EmptyState,
  ErrorState,
  LinkTabs,
  PageHeader,
  Select,
  Stack,
  Textarea,
} from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { loadFeed, loadProfiles } from '../../../lib/jobs-api.js';
import {
  FAILURE_TEXT,
  GHOST_TEXT,
  LANES,
  LANE_BLURB,
  LANE_LABEL,
  SKIP_OPTIONS,
  ageText,
  canAdd,
  formLine,
  ghostDetail,
  ghostLevel,
  knockoutLines,
  laneLine,
  parseLane,
  POSTING_REPORT_NOTE_MAX,
  REPORT_OPTIONS,
  splitByLane,
  type FeedLane,
} from '../../../lib/jobs-view.js';
import { acceptAction, reportAction, skipAction } from './actions.js';
import { serverDeps } from '../../../lib/server-api.js';

export const metadata: Metadata = { title: 'Jobs' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function QueueActions({ item }: { item: QueueItem }) {
  return (
    <Stack gap="3">
      {canAdd(item) ? (
        <ActionForm
          action={acceptAction}
          submitLabel="Add to my applications"
          pendingText="Adding…"
        >
          <input type="hidden" name="matchId" value={item.matchId} />
        </ActionForm>
      ) : null}
      <ActionForm
        action={skipAction}
        submitLabel="Skip"
        variant="secondary"
        pendingText="Skipping…"
      >
        <input type="hidden" name="matchId" value={item.matchId} />
        <label>
          Skip because{' '}
          <Select name="reason" defaultValue="not_interested">
            {SKIP_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </label>
      </ActionForm>
      <details>
        <summary>Report this posting</summary>
        <ActionForm
          action={reportAction}
          submitLabel="Report and hide"
          variant="danger"
          pendingText="Reporting…"
        >
          <input type="hidden" name="jobId" value={item.jobId} />
          <label>
            Why{' '}
            <Select name="reason" defaultValue="scam">
              {REPORT_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label>
            Anything we should know (optional)
            <Textarea name="note" rows={2} maxLength={POSTING_REPORT_NOTE_MAX} />
          </label>
        </ActionForm>
      </details>
    </Stack>
  );
}

function Card1({ item }: { item: QueueItem }) {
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
        {formLine(item) === null ? null : <p>{formLine(item)}</p>}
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
        <QueueActions item={item} />
      </Card>
    </li>
  );
}

const feedHref = (profile: string, lane: FeedLane) => `/jobs?profile=${profile}&lane=${lane}`;

/** The cap line, the lane tabs and the jobs of the chosen lane. */
function LaneFeed({
  profileId,
  lane,
  remaining,
  groups,
}: {
  profileId: string;
  lane: FeedLane;
  remaining: { day: number; week: number };
  groups: ReturnType<typeof splitByLane>;
}) {
  return (
    <>
      <p>
        You can start {String(remaining.day)} more today and {String(remaining.week)} more this week
        for this profile.
      </p>
      <LinkTabs
        label="Lanes"
        items={LANES.map((l) => ({
          href: feedHref(profileId, l),
          label: LANE_LABEL[l],
          count: groups[l].length,
          current: l === lane,
        }))}
      />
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
              <Card1 key={item.matchId} item={item} />
            ))}
          </ul>
        )}
      </section>
    </>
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

export default async function JobsPage({ searchParams }: Props) {
  const q = await searchParams;
  const deps = await serverDeps();
  const profiles = await loadProfiles(deps);
  if (!profiles.ok) {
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
  const lane = parseLane(one(q.lane));
  const feed = await loadFeed(deps, profile.id);
  const groups = feed.ok ? splitByLane(feed.value.items) : null;

  return (
    <>
      <PageHeader title="Jobs" />
      <AddCompanyLink />
      <LinkTabs
        label="Profiles"
        items={active.map((p) => ({
          href: feedHref(p.id, lane),
          label: p.name,
          current: p.id === profile.id,
        }))}
      />
      {!feed.ok || groups === null ? (
        <ErrorState
          title="Could not load your jobs"
          description={FAILURE_TEXT[feed.ok ? 'unavailable' : feed.reason]}
        />
      ) : (
        <LaneFeed
          profileId={profile.id}
          lane={lane}
          remaining={feed.value.remaining}
          groups={groups}
        />
      )}
    </>
  );
}
