import { Badge, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { PipelineUnavailableError, getPipelineSource } from '../../../pipeline/source.js';
import {
  LANE_LABEL,
  PIPELINE_COLUMNS,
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

function Row({ a }: { a: PipelineApplication }) {
  return (
    <li>
      <Link href={`/applications/${a.id}`}>
        {a.title}, {a.company}
      </Link>
      <p>
        <Badge tone={a.state === 'needs_you' ? 'attention' : 'neutral'}>
          {STATE_LABEL[a.state]}
        </Badge>{' '}
        {a.strength === null ? null : <>Strength {clampScore(a.strength)} of 100. </>}
        Updated {when(a.updatedAt)}.
      </p>
    </li>
  );
}

export default async function ApplicationsPage({ searchParams }: Props) {
  const q = await searchParams;
  const view = parseView(one(q.view));
  const sort = parseSort(one(q.sort));
  const profile = one(q.profile) ?? '';
  const column = one(q.column) ?? '';
  let apps: PipelineApplication[];
  try {
    apps = await getPipelineSource().list();
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
    return (
      <>
        <h1>Applications</h1>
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
        <h1>Applications</h1>
        <EmptyState
          title="No applications yet"
          description="Applications you queue or submit are tracked here with their timeline and submitted files."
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
  return (
    <>
      <h1>Applications</h1>
      <p>Your pipeline from queued to offer.</p>
      <nav aria-label="Pipeline view">
        <ul>
          <li>
            <Link href={link('board')} aria-current={view === 'board' ? 'page' : undefined}>
              Board
            </Link>
          </li>
          <li>
            <Link href={link('table')} aria-current={view === 'table' ? 'page' : undefined}>
              Table
            </Link>
          </li>
        </ul>
      </nav>
      <form method="get" action="/applications" aria-label="Filter applications">
        <input type="hidden" name="view" value={view} />
        <label htmlFor="f-profile">Profile</label>
        <select id="f-profile" name="profile" defaultValue={profile}>
          <option value="">All profiles</option>
          {profilesOf(apps).map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <label htmlFor="f-column">Stage</label>
        <select id="f-column" name="column" defaultValue={column}>
          <option value="">All stages</option>
          {PIPELINE_COLUMNS.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        {view === 'table' ? (
          <>
            <label htmlFor="f-sort">Sort by</label>
            <select id="f-sort" name="sort" defaultValue={sort}>
              <option value="updated">Last updated</option>
              <option value="strength">Strength</option>
              <option value="company">Company</option>
            </select>
          </>
        ) : null}
        <button type="submit">Apply</button>
      </form>
      {shown.length === 0 ? (
        <EmptyState title="Nothing matches" description="Try a different profile or stage." />
      ) : view === 'board' ? (
        <div>
          {buildBoard(shown).map(({ column: c, items }) => (
            <section key={c.id} aria-labelledby={`col-${c.id}`}>
              <h2 id={`col-${c.id}`}>
                {c.label} ({items.length})
              </h2>
              {items.length === 0 ? (
                <p>None.</p>
              ) : (
                <ul>
                  {items.map((a) => (
                    <Row key={a.id} a={a} />
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      ) : (
        <table>
          <caption>Applications ({shown.length})</caption>
          <thead>
            <tr>
              <th scope="col">Role</th>
              <th scope="col">Company</th>
              <th scope="col">Profile</th>
              <th scope="col">Lane</th>
              <th scope="col">Status</th>
              <th scope="col">Strength</th>
              <th scope="col">Updated</th>
            </tr>
          </thead>
          <tbody>
            {buildTable(shown, sort).map((a) => (
              <tr key={a.id}>
                <th scope="row">
                  <Link href={`/applications/${a.id}`}>{a.title}</Link>
                </th>
                <td>{a.company}</td>
                <td>{a.profile}</td>
                <td>{a.lane === null ? 'Not set' : LANE_LABEL[a.lane]}</td>
                <td>
                  {STATE_LABEL[a.state]} ({columnOf(a.state).label})
                </td>
                <td>{a.strength === null ? 'Not scored' : `${clampScore(a.strength)} of 100`}</td>
                <td>{when(a.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
