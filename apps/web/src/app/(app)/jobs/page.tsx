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
import { loadFeed, loadProfiles } from '../../../lib/jobs-api.js';
import {
  FAILURE_TEXT,
  GHOST_TEXT,
  LANES,
  LANE_BLURB,
  LANE_LABEL,
  SKIP_OPTIONS,
  ageText,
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
        <Stack gap="3">
          <ActionForm
            action={acceptAction}
            submitLabel="Add to my applications"
            pendingText="Adding…"
          >
            <input type="hidden" name="matchId" value={item.matchId} />
          </ActionForm>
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
      </Card>
    </li>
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
      <PageHeader title="Jobs" />
      <LinkTabs
        label="Profiles"
        items={active.map((p) => ({
          href: href(p.id, lane),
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
        <>
          <p>
            You can start {String(feed.value.remaining.day)} more today and{' '}
            {String(feed.value.remaining.week)} more this week for this profile.
          </p>
          <LinkTabs
            label="Lanes"
            items={LANES.map((l) => ({
              href: href(profile.id, l),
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
      )}
    </>
  );
}
