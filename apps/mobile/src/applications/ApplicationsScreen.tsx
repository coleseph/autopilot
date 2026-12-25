/**
 * Applications (T-918): web's board as a column pager and its table as a sortable card list, with
 * the same profile and stage filters and the same three sorts. Every rule (columns, labels, filter,
 * sort, tone) comes from `@autopilot/app-client/applications`; this file only lays them out.
 */
import { useState } from 'react';
import { RefreshControl, View } from 'react-native';
import {
  LANE_LABEL,
  PIPELINE_COLUMNS,
  STATE_LABEL,
  applyFilter,
  buildBoard,
  buildTable,
  clampScore,
  columnOf,
  loadApplications,
  loadReady,
  parseSort,
  profilesOf,
  stateTone,
  type PipelineApplication,
  type ReadyApplication,
  type SortKey,
} from '@autopilot/app-client/applications';
import { applicationsList, applicationsReady } from '@autopilot/contracts';
import { keyOf, useQuery } from '../data';
import { OldDataBanner } from '../shell/notes';
import { StateView, stateKindFor } from '../shell/state-view';
import {
  Board,
  BoardCard,
  Button,
  DataTable,
  Field,
  FilterBar,
  LinkTabs,
  Page,
  PageHeader,
  Section,
  Select,
  space,
  type Column,
} from '../ui';

export const LIST_KEY = keyOf(applicationsList.id, {});
export const READY_KEY = keyOf(applicationsReady.id, {});

const when = (iso: string): string => iso.slice(0, 10);

const SORT_OPTIONS: readonly { value: SortKey; label: string }[] = [
  { value: 'updated', label: 'Last updated' },
  { value: 'strength', label: 'Strength' },
  { value: 'company', label: 'Company' },
];

function meta(a: PipelineApplication): string {
  const parts = a.strength === null ? [] : [`Strength ${String(clampScore(a.strength))} of 100`];
  return [...parts, `Updated ${when(a.updatedAt)}`].join('. ');
}

/** T-732 section 5: approved One-tap applications. Nothing here submits; that is the computer's job. */
function ReadySection({
  items,
  onOpen,
}: {
  readonly items: readonly ReadyApplication[];
  readonly onOpen: (id: string) => void;
}) {
  return (
    <Section
      title="Ready to submit on your computer"
      description="Open Autopilot in Chrome on your computer to submit these. Nothing is sent until you click submit on the job's page."
    >
      {items.map((r) => (
        <BoardCard
          key={r.id}
          title={`${r.title}, ${r.company}`}
          subtitle={`Approved ${when(r.approvedAt)}`}
          onPress={() => {
            onOpen(r.id);
          }}
        />
      ))}
    </Section>
  );
}

const TABLE_COLUMNS: readonly Column<PipelineApplication>[] = [
  { key: 'title', header: 'Role', primary: true, cell: (a) => a.title },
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
    cell: (a) => `${STATE_LABEL[a.state]} (${columnOf(a.state).label})`,
  },
  {
    key: 'strength',
    header: 'Strength',
    sortable: true,
    cell: (a) => (a.strength === null ? 'Not scored' : `${String(clampScore(a.strength))} of 100`),
  },
  { key: 'updated', header: 'Updated', sortable: true, cell: (a) => when(a.updatedAt) },
];

/** What the person chose on this screen: view, filters and sort. Kept in memory only. */
interface Controls {
  readonly view: 'board' | 'table';
  readonly profile: string;
  readonly column: string;
  readonly sort: SortKey;
  readonly set: (next: Partial<Omit<Controls, 'set'>>) => void;
}

function useControls(): Controls {
  const [c, setC] = useState<Omit<Controls, 'set'>>({
    view: 'board',
    profile: '',
    column: '',
    sort: 'updated',
  });
  return {
    ...c,
    set: (next) => {
      setC((prev) => ({ ...prev, ...next }));
    },
  };
}

function BoardView({
  shown,
  onOpen,
}: {
  readonly shown: readonly PipelineApplication[];
  readonly onOpen: (id: string) => void;
}) {
  return (
    <Board
      label="Applications by stage"
      columns={buildBoard(shown).map(({ column: c, items }) => ({
        id: c.id,
        title: c.label,
        count: items.length,
        children: items.map((a) => (
          <BoardCard
            key={a.id}
            title={`${a.title}, ${a.company}`}
            subtitle={meta(a)}
            badge={{ text: STATE_LABEL[a.state], tone: stateTone(a.state) }}
            onPress={() => {
              onOpen(a.id);
            }}
          />
        )),
      }))}
    />
  );
}

/** The board, the table, or the empty state the data or the filters leave. */
function PipelineBody({
  apps,
  c,
  onOpen,
}: {
  readonly apps: readonly PipelineApplication[];
  readonly c: Controls;
  readonly onOpen: (id: string) => void;
}) {
  const shown = applyFilter(apps, { profile: c.profile, column: c.column });
  if (apps.length === 0)
    return (
      <StateView
        kind="empty"
        title="No applications yet"
        description="Applications you queue or submit are tracked here with their timeline and submitted files. Save a job to start."
      />
    );
  if (shown.length === 0)
    return (
      <StateView
        kind="empty"
        title="Nothing matches"
        description="Try a different profile or stage."
      />
    );
  if (c.view === 'board') return <BoardView shown={shown} onOpen={onOpen} />;
  return (
    <DataTable
      caption={`Applications (${String(shown.length)})`}
      columns={TABLE_COLUMNS}
      rows={buildTable(shown, c.sort)}
      rowKey={(a) => a.id}
      sort={{ key: c.sort, dir: c.sort === 'company' ? 'asc' : 'desc' }}
      onSort={(key) => {
        c.set({ sort: parseSort(key) });
      }}
      onRowPress={(a) => {
        onOpen(a.id);
      }}
      empty={null}
    />
  );
}

function Choice({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { value: string; label: string }[];
  readonly onChange: (v: string) => void;
}) {
  return (
    <Field label={label}>
      <Select sheetTitle={label} value={value} onChange={onChange} options={options} />
    </Field>
  );
}

function FilterSheet({
  apps,
  c,
}: {
  readonly apps: readonly PipelineApplication[];
  readonly c: Controls;
}) {
  const stageLabel = PIPELINE_COLUMNS.find((col) => col.id === c.column)?.label;
  const active = [
    ...(c.profile === '' ? [] : [`Profile ${c.profile}`]),
    ...(stageLabel === undefined ? [] : [`Stage ${stageLabel}`]),
  ];
  return (
    <FilterBar
      label="Applications"
      active={active}
      onClear={() => {
        c.set({ profile: '', column: '' });
      }}
    >
      <Choice
        label="Profile"
        value={c.profile}
        onChange={(profile) => {
          c.set({ profile });
        }}
        options={[
          { value: '', label: 'All profiles' },
          ...profilesOf(apps).map((p) => ({ value: p, label: p })),
        ]}
      />
      <Choice
        label="Stage"
        value={c.column}
        onChange={(column) => {
          c.set({ column });
        }}
        options={[
          { value: '', label: 'All stages' },
          ...PIPELINE_COLUMNS.map((col) => ({ value: col.id, label: col.label })),
        ]}
      />
      {c.view === 'table' ? (
        <Choice
          label="Sort by"
          value={c.sort}
          onChange={(v) => {
            c.set({ sort: parseSort(v) });
          }}
          options={SORT_OPTIONS}
        />
      ) : null}
    </FilterBar>
  );
}

/** Board or table, then profile and stage, and the sort while the table shows: web's filter bar. */
function PipelineControls({
  apps,
  c,
}: {
  readonly apps: readonly PipelineApplication[];
  readonly c: Controls;
}) {
  return (
    <View style={{ gap: space.space2 }}>
      <LinkTabs
        label="Pipeline view"
        tabs={[
          { id: 'board', label: 'Board' },
          { id: 'table', label: 'Table' },
        ]}
        value={c.view}
        onSelect={(id) => {
          c.set({ view: id === 'table' ? 'table' : 'board' });
        }}
      />
      <FilterSheet apps={apps} c={c} />
    </View>
  );
}

export interface ApplicationsScreenProps {
  readonly onOpen: (applicationId: string) => void;
  readonly onFindJobs: () => void;
  /** The clock for the old-data banner; tests pass a fixed one. */
  readonly now?: () => number;
}

export function ApplicationsScreen({
  onOpen,
  onFindJobs,
  now = Date.now,
}: ApplicationsScreenProps) {
  const list = useQuery(LIST_KEY, loadApplications);
  // The ready list is extra, as on web: when it cannot be read the pipeline still shows.
  const ready = useQuery(READY_KEY, loadReady);
  const c = useControls();
  const refresh = () => {
    list.refresh();
    ready.refresh();
  };
  const s = list.state;
  if (s.status === 'loading') return <StateView kind="loading" />;
  if (s.status === 'error') {
    const kind = stateKindFor(s.reason, s.offline);
    return kind === null ? null : (
      <StateView kind={kind} traceId={s.traceId} onRetry={list.refresh} />
    );
  }
  const readyItems = ready.state.status === 'ready' ? ready.state.data : [];
  return (
    <Page refreshControl={<RefreshControl refreshing={list.refreshing} onRefresh={refresh} />}>
      {s.old ? <OldDataBanner fetchedAt={s.fetchedAt} now={now()} onRetry={refresh} /> : null}
      <PageHeader
        title="Applications"
        description="Your pipeline from queued to offer."
        actions={
          <Button variant="secondary" onPress={onFindJobs}>
            Find jobs
          </Button>
        }
      />
      {readyItems.length === 0 ? null : <ReadySection items={readyItems} onOpen={onOpen} />}
      {s.data.length === 0 ? null : <PipelineControls apps={s.data} c={c} />}
      <PipelineBody apps={s.data} c={c} onOpen={onOpen} />
    </Page>
  );
}
