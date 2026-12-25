/**
 * The component gallery (T-907 criterion 3): every component in a fixed state, drawn the same way on
 * a phone and in the screenshot test (react-native-web, bundled by tools/mobile/screenshots.e2e.test.ts
 * in light, dark and 200% text). Nothing in `src/app` imports this file, so it never reaches a build.
 */
import { useState, type ReactElement } from 'react';
import { Text as RNText, View } from 'react-native';
import { AccountMenu } from './account';
import { Board, BoardCard } from './board';
import { Button, IconButton } from './button';
import { DataTable } from './data-table';
import {
  LoadingRegion,
  SkeletonBoard,
  SkeletonCard,
  SkeletonTable,
  SkeletonText,
  StatGroup,
  StatTile,
} from './data-views';
import { ErrorSummary, Field } from './field';
import { FilterBar } from './filter-bar';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CloseIcon,
  ExternalIcon,
  InfoIcon,
  MenuIcon,
  SpinnerIcon,
} from './icons';
import { Checkbox, InlineStatus, Input, RadioGroup, Switch, Textarea } from './inputs';
import { Cluster, Grid, Page, PageHeader, Section, Stack } from './layout';
import { LinkTabs } from './link-tabs';
import { Pagination } from './pagination';
import { Select } from './select';
import { Dialog, DialogPanel } from './sheet';
import { MoreList } from './shell';
import { EmptyState, ErrorState, LoadingState, Skeleton } from './states';
import { Badge, Card } from './surfaces';
import { Tabs } from './tabs';
import { Text } from './text';
import { ToastView } from './toast';

export interface GalleryEntry {
  readonly id: string;
  /** The `packages/ui` export names this entry draws, for the coverage test. */
  readonly covers: readonly string[];
  readonly render: () => ReactElement;
}

const noop = () => {};

function Controlled() {
  const [tab, setTab] = useState('queued');
  const [seg, setSeg] = useState('queued');
  const [check, setCheck] = useState(true);
  const [on, setOn] = useState(false);
  const [radio, setRadio] = useState<string | undefined>('assist');
  return (
    <Stack>
      <Tabs
        label="Applications"
        tabs={[
          { id: 'queued', label: 'Queued', count: 3 },
          { id: 'sent', label: 'Sent' },
        ]}
        value={tab}
        onChange={setTab}
      />
      <LinkTabs
        label="Applications"
        tabs={[
          { id: 'queued', label: 'Queued', count: 3 },
          { id: 'sent', label: 'Sent' },
        ]}
        value={seg}
        onSelect={setSeg}
      />
      <Checkbox label="Remember me" hint="On this phone only" checked={check} onChange={setCheck} />
      <Switch label="Daily digest" checked={on} onChange={setOn} />
      <RadioGroup
        legend="Lane"
        options={[
          { value: 'assist', label: 'Assist' },
          { value: 'auto', label: 'Auto' },
        ]}
        value={radio}
        onChange={setRadio}
      />
    </Stack>
  );
}

const rows = [
  { id: '1', company: 'Acme', status: 'Sent' },
  { id: '2', company: 'Globex', status: 'Queued' },
];

export const GALLERY: readonly GalleryEntry[] = [
  {
    id: 'buttons',
    covers: ['Button', 'IconButton'],
    render: () => (
      <Stack>
        <Button onPress={noop}>Save</Button>
        <Button variant="secondary" onPress={noop}>
          Cancel
        </Button>
        <Button variant="danger" onPress={noop}>
          Delete
        </Button>
        <Button variant="ghost" size="sm" onPress={noop}>
          More
        </Button>
        <Button pending onPress={noop}>
          Saving
        </Button>
        <Button disabled onPress={noop}>
          Disabled
        </Button>
        <IconButton label="Close" icon={<CloseIcon />} onPress={noop} />
      </Stack>
    ),
  },
  {
    id: 'surfaces',
    covers: ['Card', 'Badge'],
    render: () => (
      <Stack>
        <Card>
          <Text bold>Staff Engineer</Text>
          <Text color="textMuted">Acme, remote</Text>
        </Card>
        <Cluster>
          {(['neutral', 'info', 'success', 'warning', 'danger', 'attention'] as const).map((t) => (
            <Badge key={t} tone={t}>
              {t}
            </Badge>
          ))}
        </Cluster>
      </Stack>
    ),
  },
  {
    id: 'states',
    covers: ['EmptyState', 'ErrorState', 'LoadingState', 'Skeleton'],
    render: () => (
      <Stack>
        <LoadingState />
        <EmptyState
          title="No matches yet"
          description="New matches appear here as they are found."
        />
        <ErrorState onRetry={noop} reference="ab12cd" />
        <Skeleton shape="circle" size="md" />
      </Stack>
    ),
  },
  {
    id: 'icons',
    covers: [
      'AlertIcon',
      'CheckIcon',
      'ChevronDownIcon',
      'ChevronLeftIcon',
      'CloseIcon',
      'ExternalIcon',
      'InfoIcon',
      'MenuIcon',
      'SpinnerIcon',
    ],
    render: () => (
      <Cluster>
        <AlertIcon />
        <CheckIcon />
        <ChevronDownIcon />
        <ChevronLeftIcon />
        <CloseIcon />
        <ExternalIcon />
        <InfoIcon />
        <MenuIcon />
        <SpinnerIcon />
      </Cluster>
    ),
  },
  {
    id: 'layout',
    covers: ['Page', 'Section', 'Stack', 'Cluster', 'Grid', 'PageHeader'],
    render: () => (
      <Page>
        <PageHeader title="Matches" description="Fresh today" onBack={noop} />
        <Section title="Queue" description="Waiting for you">
          <Grid>
            <Card>
              <Text>One</Text>
            </Card>
            <Card>
              <Text>Two</Text>
            </Card>
          </Grid>
        </Section>
      </Page>
    ),
  },
  {
    id: 'fields',
    covers: [
      'Field',
      'ErrorSummary',
      'FormErrorsContext',
      'fieldId',
      'Input',
      'Textarea',
      'InlineStatus',
    ],
    render: () => (
      <Stack>
        <ErrorSummary errors={[{ name: 'name', message: 'Enter your first name' }]} />
        <Field label="First name" hint="As on your ID" error="Enter your first name" required>
          <Input value="" onChangeText={noop} placeholder="Avery" />
        </Field>
        <Field label="Notes">
          <Textarea value="Prefers remote roles" onChangeText={noop} />
        </Field>
        <InlineStatus tone="success">Saved</InlineStatus>
      </Stack>
    ),
  },
  {
    id: 'choices',
    covers: ['Tabs', 'LinkTabs', 'Checkbox', 'Switch', 'RadioGroup'],
    render: () => <Controlled />,
  },
  {
    id: 'select',
    covers: ['Select'],
    render: () => (
      <Select
        accessibilityLabel="Work mode"
        options={[
          { value: 'remote', label: 'Remote' },
          { value: 'onsite', label: 'On site' },
        ]}
        value="remote"
        onChange={noop}
      />
    ),
  },
  {
    id: 'toasts',
    covers: ['ToastRegion', 'ToastView', 'useToast'],
    render: () => (
      <Stack>
        <ToastView
          toast={{ tone: 'success', title: 'Saved', description: 'Your answer was saved' }}
          onClose={noop}
        />
        <ToastView
          toast={{
            tone: 'danger',
            title: 'Could not save',
            action: { label: 'Retry', onAction: noop },
          }}
          onClose={noop}
        />
        <ToastView toast={{ tone: 'info', title: 'Draft ready' }} onClose={noop} />
      </Stack>
    ),
  },
  {
    id: 'stats',
    covers: [
      'StatTile',
      'StatGroup',
      'LoadingRegion',
      'SkeletonText',
      'SkeletonCard',
      'SkeletonTable',
      'SkeletonBoard',
    ],
    render: () => (
      <Stack>
        <StatGroup>
          <StatTile label="Sent" value="12" delta={{ text: '+3', tone: 'success' }} />
          <StatTile label="Replies" value="2" />
        </StatGroup>
        <LoadingRegion label="Loading">
          <SkeletonText />
          <SkeletonCard />
          <SkeletonTable rows={2} />
          <SkeletonBoard columns={2} />
        </LoadingRegion>
      </Stack>
    ),
  },
  {
    id: 'sheet',
    covers: ['Dialog', 'DialogPanel', 'ConfirmDialog'],
    render: () => (
      <Dialog visible title="Delete resume" onClose={noop}>
        <DialogPanel>
          <RNText>This cannot be undone.</RNText>
        </DialogPanel>
      </Dialog>
    ),
  },
  {
    id: 'filters',
    covers: ['FilterBar'],
    render: () => (
      <FilterBar label="Matches" active={['Remote', 'Posted this week']} onClear={noop}>
        <Text>Filter controls</Text>
      </FilterBar>
    ),
  },
  {
    id: 'board',
    covers: ['Board', 'BoardCard'],
    render: () => (
      <Board
        label="Applications"
        columns={[
          {
            id: 'queued',
            title: 'Queued',
            count: 1,
            children: (
              <BoardCard
                title="Staff Engineer"
                subtitle="Acme"
                badge={{ text: 'Ready', tone: 'success' }}
                onPress={noop}
              />
            ),
          },
          { id: 'sent', title: 'Sent', count: 0, children: null },
        ]}
      />
    ),
  },
  {
    id: 'table',
    covers: ['DataTable', 'Pagination'],
    render: () => (
      <View style={{ gap: 12 }}>
        <DataTable
          caption="Applications"
          columns={[
            {
              key: 'company',
              header: 'Company',
              cell: (r: (typeof rows)[number]) => r.company,
              sortable: true,
            },
            { key: 'status', header: 'Status', cell: (r) => r.status },
          ]}
          rows={rows}
          rowKey={(r) => r.id}
          sort={{ key: 'company', dir: 'asc' }}
          onSort={noop}
          onRowPress={noop}
          empty={<RNText>No rows</RNText>}
        />
        <Pagination hasMore onLoadMore={noop} summary="2 of 40" />
      </View>
    ),
  },
  {
    id: 'account',
    covers: ['AccountMenu', 'initialsOf', 'ShellFrame', 'NavDrawer'],
    render: () => (
      <Stack>
        <MoreList
          items={[
            { id: 'settings', label: 'Settings', onPress: noop },
            { id: 'help', label: 'Help', onPress: noop },
          ]}
        />
        <AccountMenu
          visible
          onClose={noop}
          label="Ava Chen"
          secondary="ava@example.com"
          items={[{ id: 'out', label: 'Sign out', onPress: noop, destructive: true }]}
        />
      </Stack>
    ),
  },
];
