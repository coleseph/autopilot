import {
  Badge,
  Board,
  BoardCard,
  Button,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  LinkTabs,
  PageHeader,
  Section,
  Select,
  type Column,
} from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  PipelineUnavailableError,
  getPipelineSource,
  type ReadyApplication,
} from '../../../pipeline/source.js';
import {
  LANE_LABEL,
  PIPELINE_COLUMNS,
  SORT_OPTIONS,
  STATE_LABEL,
  applyFilter,
  buildBoard,
  buildTable,
  clampScore,
  columnOf,
  parseSort,
  parseView,
  profilesOf,
  type PipelineApplication,
} from '../../../pipeline/view.js';

export const metadata: Metadata = { title: 'Applications' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

const when = (iso: string): string => iso.slice(0, 10);

const tone = (a: PipelineApplication) => (a.state === 'needs_you' ? 'attention' : 'neutral');

function Meta({ a }: { a: PipelineApplication }) {
  return (
    <>
      {a.strength === null ? null : <span>Strength {clampScore(a.strength)} of 100</span>}
      <span>Updated {when(a.updatedAt)}</span>
    </>
  );
}

/**
 * "Ready to submit on your computer" (T-732 §5): approved One-tap applications whose approval
 * still covers their answers, oldest first. Shown at the top on every device; nothing here
 * submits. Applying happens in the extension, where the person clicks submit.
 */
function ReadySection({ items }: { items: readonly ReadyApplication[] }) {
  return (
    <Section
      id="ready"
      title="Ready to submit on your computer"
      description="Open Autopilot in Chrome on your computer to submit these. Nothing is sent until you click submit on the job's page."
    >
      <ul>
        {items.map((r) => (
          <li key={r.id}>
            <Link className="ap-link-target" href={`/applications/${r.id}`}>
              {r.title}, {r.company}
            </Link>{' '}
            <span>Approved {when(r.approvedAt)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** The ready list is extra: if it cannot be read, the page still shows the pipeline. */
async function readyOrNone(): Promise<ReadyApplication[]> {
  try {
    return await getPipelineSource().ready();
  } catch (e) {
    if (e instanceof PipelineUnavailableError) return [];
    throw e;
  }
}

export default async function ApplicationsPage({ searchParams }: Props) {
  const q = await searchParams;
  const view = parseView(one(q.view));
  const sort = parseSort(one(q.sort));
  const profile = one(q.profile) ?? '';
  const column = one(q.column) ?? '';
  let apps: PipelineApplication[];
  let ready: ReadyApplication[];
  try {
    [apps, ready] = await Promise.all([getPipelineSource().list(), readyOrNone()]);
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
    return (
      <>
        <PageHeader title="Applications" />
        <ErrorState
          title="Applications are not available yet"
          description="This screen is not connected to your applications yet. Nothing was changed."
        />
      </>
    );
  }
  if (apps.length === 0) {
    return (
      <>
        <PageHeader
          title="Applications"
          actions={
            <Button asChild>
              <Link href="/jobs">Find jobs</Link>
            </Button>
          }
        />
        <EmptyState
          title="No applications yet"
          description="Applications you queue or submit are tracked here with their timeline and submitted files. Save a job to start."
        />
      </>
    );
  }
  const shown = applyFilter(apps, { profile, column });
  const link = (v: 'board' | 'table') => {
    const p = new URLSearchParams();
    p.set('view', v);
    if (profile !== '') p.set('profile', profile);
    if (column !== '') p.set('column', column);
    return `/applications?${p.toString()}`;
  };
  const sortHref = (key: string) => {
    const p = new URLSearchParams();
    p.set('view', 'table');
    p.set('sort', key);
    if (profile !== '') p.set('profile', profile);
    if (column !== '') p.set('column', column);
    return `/applications?${p.toString()}`;
  };
  const columns: readonly Column<PipelineApplication>[] = [
    {
      key: 'title',
      header: 'Role',
      cell: (a) => <Link href={`/applications/${a.id}`}>{a.title}</Link>,
    },
    { key: 'company', header: 'Company', sortable: true, cell: (a) => a.company },
    { key: 'profile', header: 'Profile', cell: (a) => a.profile },
    {
      key: 'lane',
      header: 'Lane',
      cell: (a) => (a.lane === null ? 'Not set' : LANE_LABEL[a.lane]),
    },
    {
      key: 'status',
      header: 'Status',
      cell: (a) => (
        <Badge tone={tone(a)}>
          {STATE_LABEL[a.state]} ({columnOf(a.state).label})
        </Badge>
      ),
    },
    {
      key: 'strength',
      header: 'Strength',
      sortable: true,
      cell: (a) => (a.strength === null ? 'Not scored' : `${clampScore(a.strength)} of 100`),
    },
    { key: 'updated', header: 'Updated', sortable: true, cell: (a) => when(a.updatedAt) },
  ];
  return (
    <>
      <PageHeader
        title="Applications"
        description="Your pipeline from queued to offer."
        actions={
          <Button asChild>
            <Link href="/jobs">Find jobs</Link>
          </Button>
        }
      />
      {ready.length === 0 ? null : <ReadySection items={ready} />}
      <LinkTabs
        label="Pipeline view"
        items={[
          { href: link('board'), label: 'Board', current: view === 'board' },
          { href: link('table'), label: 'Table', current: view === 'table' },
        ]}
      />
      <FilterBar label="Filter applications">
        <input type="hidden" name="view" value={view} />
        <label htmlFor="f-profile">Profile</label>
        <Select id="f-profile" name="profile" defaultValue={profile}>
          <option value="">All profiles</option>
          {profilesOf(apps).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
        <label htmlFor="f-column">Stage</label>
        <Select id="f-column" name="column" defaultValue={column}>
          <option value="">All stages</option>
          {PIPELINE_COLUMNS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </Select>
        {view === 'table' ? (
          <>
            <label htmlFor="f-sort">Sort by</label>
            <Select id="f-sort" name="sort" defaultValue={sort}>
              {SORT_OPTIONS.map((o) => (
                <option key={o.key} value={o.key}>
                  {o.label}
                </option>
              ))}
            </Select>
          </>
        ) : null}
      </FilterBar>
      {shown.length === 0 ? (
        <EmptyState title="Nothing matches" description="Try a different profile or stage." />
      ) : view === 'board' ? (
        <Board
          label="Applications by stage"
          columns={buildBoard(shown).map(({ column: c, items }) => ({
            id: c.id,
            title: c.label,
            count: items.length,
            children:
              items.length === 0 ? (
                <li>None.</li>
              ) : (
                items.map((a) => (
                  <BoardCard
                    key={a.id}
                    href={`/applications/${a.id}`}
                    title={`${a.title}, ${a.company}`}
                    status={<Badge tone={tone(a)}>{STATE_LABEL[a.state]}</Badge>}
                    meta={<Meta a={a} />}
                  />
                ))
              ),
          }))}
        />
      ) : (
        <DataTable
          id="applications-table"
          caption={`Applications (${shown.length})`}
          columns={columns}
          rows={buildTable(shown, sort)}
          rowKey={(a) => a.id}
          sort={{ key: sort === 'updated' ? 'updated' : sort, dir: 'desc' }}
          sortHref={sortHref}
          empty={null}
        />
      )}
    </>
  );
}
