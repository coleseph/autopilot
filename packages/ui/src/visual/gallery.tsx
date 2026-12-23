/**
 * The component gallery (T-719 section 10): every component in its states, rendered to static
 * HTML. The visual test serves it with the real stylesheet and a CSP like the app's, then runs
 * axe and a screenshot per component, per theme. A component that is not here has no visual test,
 * so a new component adds an entry in the same PR (the registry test enforces it).
 */
import type { ReactNode } from 'react';
import {
  AccountMenu,
  ActionForm,
  Board,
  BoardCard,
  DataTable,
  LinkTabs,
  LoadingRegion,
  Pagination,
  SkeletonBoard,
  SkeletonCard,
  SkeletonTable,
  SkeletonText,
  StatGroup,
  StatTile,
  Tabs,
  Checkbox,
  ConfirmDialog,
  Dialog,
  DialogPanel,
  ErrorSummary,
  Field,
  FilterBar,
  IconButton,
  InlineStatus,
  Input,
  RadioGroup,
  Select,
  Switch,
  Textarea,
  ToastRegion,
  ToastView,
  AlertIcon,
  Badge,
  Button,
  Card,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  CloseIcon,
  Cluster,
  EmptyState,
  ErrorState,
  ExternalIcon,
  Grid,
  InfoIcon,
  LoadingState,
  MenuIcon,
  NavDrawer,
  Page,
  PageHeader,
  Section,
  ShellFrame,
  SkipLink,
  Skeleton,
  SpinnerIcon,
  Stack,
  VisuallyHidden,
} from '../index.js';

interface Row {
  readonly company: string;
  readonly role: string;
  readonly status: string;
  readonly score: string;
}
const ROWS: readonly Row[] = [
  { company: 'Acme', role: 'Backend Engineer', status: 'Ready', score: '92' },
  { company: 'Globex', role: 'Platform Engineer', status: 'Sent', score: '81' },
];

export interface GalleryEntry {
  readonly id: string;
  /** Component names from index.ts that this entry covers. */
  readonly covers: readonly string[];
  readonly render: () => ReactNode;
}

export const GALLERY: readonly GalleryEntry[] = [
  {
    id: 'button',
    covers: ['Button'],
    render: () => (
      <div className="ap-gallery-row">
        <Button>Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="danger">Danger</Button>
        <Button disabled>Disabled</Button>
        <Button asChild variant="secondary">
          <a href="#main">As a link</a>
        </Button>
      </div>
    ),
  },
  {
    id: 'badge',
    covers: ['Badge'],
    render: () => (
      <div className="ap-gallery-row">
        <Badge>Neutral</Badge>
        <Badge tone="info">Info</Badge>
        <Badge tone="success">Success</Badge>
        <Badge tone="warning">Warning</Badge>
        <Badge tone="danger">Danger</Badge>
        <Badge tone="attention">Attention (alias)</Badge>
      </div>
    ),
  },
  {
    id: 'card',
    covers: ['Card'],
    render: () => (
      <Card>
        <h3>Card title</h3>
        <p>Card body text on the raised surface.</p>
      </Card>
    ),
  },
  {
    id: 'skeleton',
    covers: ['Skeleton', 'LoadingState'],
    render: () => (
      <>
        <LoadingState label="Loading applications" />
        <Skeleton />
      </>
    ),
  },
  {
    id: 'empty-state',
    covers: ['EmptyState'],
    render: () => (
      <EmptyState
        title="No applications yet"
        description="When you approve a draft it shows up here."
        action={<Button variant="secondary">Find jobs</Button>}
      />
    ),
  },
  {
    id: 'error-state',
    covers: ['ErrorState'],
    render: () => <ErrorState reference="req-123" onRetry={() => undefined} />,
  },
  {
    id: 'skip-link',
    covers: ['SkipLink'],
    render: () => <SkipLink href="#main">Skip to content</SkipLink>,
  },
  {
    id: 'visually-hidden',
    covers: ['VisuallyHidden'],
    render: () => (
      <p>
        Visible text <VisuallyHidden>and text only a screen reader gets</VisuallyHidden>
      </p>
    ),
  },
  {
    id: 'inputs',
    covers: [],
    render: () => (
      <div className="ap-gallery-row">
        <label>
          Search
          <input className="ap-input" type="text" defaultValue="Platform engineer" />
        </label>
        <label>
          Notes
          <textarea className="ap-textarea" defaultValue="Some notes" />
        </label>
      </div>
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
      <div className="ap-gallery-row">
        <MenuIcon />
        <CloseIcon />
        <ChevronDownIcon />
        <ChevronLeftIcon />
        <CheckIcon />
        <AlertIcon />
        <InfoIcon />
        <ExternalIcon />
        <SpinnerIcon />
      </div>
    ),
  },
  {
    id: 'page-header',
    covers: ['Page', 'PageHeader'],
    render: () => (
      <Page>
        <PageHeader
          back={{ href: '#main', label: 'Back to jobs' }}
          title="Applications"
          description="Your pipeline from queued to offer."
          actions={
            <>
              <Button>Export</Button>
              <Button variant="secondary">Filters</Button>
            </>
          }
        />
      </Page>
    ),
  },
  {
    id: 'layout-helpers',
    covers: ['Section', 'Grid', 'Stack', 'Cluster'],
    render: () => (
      <Section
        id="gallery-section"
        title="Section title"
        description="A description under the heading."
        actions={<Button variant="secondary">Action</Button>}
      >
        <Grid min="12rem">
          <Card>One</Card>
          <Card>Two</Card>
          <Card>Three</Card>
        </Grid>
        <Stack gap="2">
          <Cluster>
            <Badge>One</Badge>
            <Badge tone="info">Two</Badge>
          </Cluster>
        </Stack>
      </Section>
    ),
  },
  {
    id: 'account-menu',
    covers: ['AccountMenu'],
    render: () => (
      <AccountMenu label="Avery Stone" secondary="avery@example.com">
        <a href="#main">Settings</a>
      </AccountMenu>
    ),
  },
  {
    id: 'nav-drawer',
    covers: ['NavDrawer'],
    render: () => (
      <NavDrawer fallbackHref="#main" pathname="/">
        <nav aria-label="Main">
          <a href="#main">Today</a>
        </nav>
      </NavDrawer>
    ),
  },
  {
    id: 'shell-frame',
    covers: ['ShellFrame'],
    render: () => (
      <ShellFrame
        sidebar={<p className="ap-shell__brand">Autopilot</p>}
        topbar={<span className="ap-shell__brand">Autopilot</span>}
      >
        <p>Page content</p>
      </ShellFrame>
    ),
  },
  {
    id: 'button-states',
    covers: ['IconButton'],
    render: () => (
      <div className="ap-gallery-row">
        <Button variant="ghost">Ghost</Button>
        <Button size="sm" variant="secondary">
          Small
        </Button>
        <Button pending>Saving</Button>
        <Button variant="secondary" pending>
          Saving
        </Button>
        <IconButton label="Close" icon={<CloseIcon />} variant="secondary" />
        <IconButton label="Menu" icon={<MenuIcon />} variant="ghost" size="sm" />
      </div>
    ),
  },
  {
    id: 'fields',
    covers: ['Field', 'Input', 'Textarea', 'Select', 'Checkbox', 'Switch', 'RadioGroup'],
    render: () => (
      <Stack>
        <Field name="title" label="Job title" hint="As it appears on your resume." required>
          <Input defaultValue="Platform engineer" />
        </Field>
        <Field name="email" label="Email" error="Enter an email address like name@example.com.">
          <Input defaultValue="not-an-email" />
        </Field>
        <Field name="lane" label="Lane">
          <Select defaultValue="one-tap">
            <option value="auto">Auto</option>
            <option value="one-tap">One-tap</option>
          </Select>
        </Field>
        <Field name="notes" label="Notes">
          <Textarea defaultValue="Some notes" />
        </Field>
        <Checkbox label="Remote only" hint="Hide on-site roles." defaultChecked />
        <Switch label="Weekly digest" />
        <RadioGroup
          legend="Work authorization"
          name="auth"
          defaultValue="yes"
          options={[
            { value: 'yes', label: 'Authorized' },
            { value: 'no', label: 'Needs sponsorship' },
          ]}
        />
      </Stack>
    ),
  },
  {
    id: 'error-summary',
    covers: ['ErrorSummary'],
    render: () => (
      <ErrorSummary
        errors={[
          { name: 'email', message: 'Enter an email address.' },
          { message: 'Try again in a minute.' },
        ]}
      />
    ),
  },
  {
    id: 'filter-bar',
    covers: ['FilterBar', 'InlineStatus'],
    render: () => (
      <>
        <FilterBar label="Filter applications">
          <Select aria-label="Lane" defaultValue="">
            <option value="">Any lane</option>
            <option value="auto">Auto</option>
          </Select>
          <Input aria-label="Search" type="search" placeholder="Search" />
        </FilterBar>
        <Cluster>
          <InlineStatus tone="success">Saved</InlineStatus>
          <InlineStatus tone="danger">Could not save</InlineStatus>
          <InlineStatus>Saving…</InlineStatus>
        </Cluster>
      </>
    ),
  },
  {
    id: 'toast',
    covers: ['ToastView', 'ToastRegion'],
    render: () => (
      <ToastRegion>
        <Stack>
          <ToastView
            toast={{ tone: 'success', title: 'Application moved to Interview' }}
            onClose={() => undefined}
          />
          <ToastView
            toast={{
              tone: 'info',
              title: 'Labelled 3 messages',
              description: 'Nothing was deleted.',
              action: { label: 'Undo', onAction: () => undefined },
            }}
            onClose={() => undefined}
          />
          <ToastView
            toast={{ tone: 'danger', title: 'Could not save', description: 'Nothing was lost.' }}
            onClose={() => undefined}
          />
        </Stack>
      </ToastRegion>
    ),
  },
  {
    id: 'dialog',
    covers: ['Dialog', 'DialogPanel', 'ConfirmDialog', 'ActionForm'],
    render: () => (
      <>
        <dialog open className="ap-dialog" aria-labelledby="g-title" aria-describedby="g-desc">
          <DialogPanel
            titleId="g-title"
            descriptionId="g-desc"
            title="Revoke session"
            description="This signs that device out."
            onClose={() => undefined}
            footer={
              <>
                <Button variant="secondary">Cancel</Button>
                <Button variant="danger">Revoke session</Button>
              </>
            }
          >
            <p>Dialog body.</p>
          </DialogPanel>
        </dialog>
        <Dialog open={false} onOpenChange={() => undefined} title="Closed" />
        <ConfirmDialog
          open={false}
          onOpenChange={() => undefined}
          title="Closed"
          confirmLabel="Delete"
          onConfirm={() => undefined}
        />
        <ActionForm action={() => Promise.resolve({ ok: true })} submitLabel="Save">
          <Field name="name" label="Name">
            <Input />
          </Field>
        </ActionForm>
      </>
    ),
  },
  {
    id: 'link-tabs',
    covers: ['LinkTabs'],
    render: () => (
      <LinkTabs
        label="Inbox views"
        items={[
          { href: '#all', label: 'All', current: true, count: 12 },
          { href: '#needs', label: 'Needs you', count: 3 },
          { href: '#done', label: 'Done' },
        ]}
      />
    ),
  },
  {
    id: 'tabs',
    covers: ['Tabs'],
    render: () => (
      <Tabs
        label="Application details"
        tabs={[
          { id: 'answers', label: 'Answers', panel: <p>Answers panel</p> },
          { id: 'history', label: 'History', panel: <p>History panel</p> },
          { id: 'notes', label: 'Notes', panel: <p>Notes panel</p> },
        ]}
      />
    ),
  },
  {
    id: 'data-table',
    covers: ['DataTable', 'Pagination'],
    render: () => (
      <Stack>
        <DataTable
          id="apps"
          caption="Applications"
          columns={[
            {
              key: 'company',
              header: 'Company',
              cell: (r: Row) => r.company,
              sortable: true,
              width: 'grow',
            },
            { key: 'role', header: 'Role', cell: (r: Row) => r.role },
            {
              key: 'status',
              header: 'Status',
              cell: (r: Row) => <Badge tone="info">{r.status}</Badge>,
            },
            {
              key: 'score',
              header: 'Fit',
              cell: (r: Row) => r.score,
              align: 'end',
              sortable: true,
            },
          ]}
          rows={ROWS}
          rowKey={(r) => r.company}
          sort={{ key: 'company', dir: 'asc' }}
          sortHref={(key, dir) => `?sort=${key}&dir=${dir}`}
          empty={<EmptyState id="no-apps" title="No applications" description="Nothing yet." />}
        />
        <DataTable
          id="none"
          caption="None"
          columns={[]}
          rows={[]}
          rowKey={() => ''}
          empty={
            <EmptyState id="no-rows" title="No applications yet" description="Nothing here." />
          }
        />
        <Pagination prevHref="?page=1" nextHref="?page=3" summary="Page 2" />
        <Pagination nextHref="?page=2" />
      </Stack>
    ),
  },
  {
    id: 'board',
    covers: ['Board', 'BoardCard'],
    render: () => (
      <Board
        label="Applications by stage"
        columns={[
          {
            id: 'ready',
            title: 'Ready',
            tone: 'info',
            count: 1,
            children: (
              <BoardCard
                href="#a"
                title="Acme"
                subtitle="Backend Engineer"
                status={<Badge tone="success">Ready</Badge>}
                meta={<span>Today</span>}
                actions={
                  <Button size="sm" variant="secondary">
                    Move to
                  </Button>
                }
              />
            ),
          },
          { id: 'sent', title: 'Sent', count: 0, children: null },
        ]}
      />
    ),
  },
  {
    id: 'stat-tile',
    covers: ['StatTile', 'StatGroup'],
    render: () => (
      <StatGroup>
        <StatTile
          label="Applied"
          value="42"
          delta={{ text: '+6 this week (n=42)', tone: 'success' }}
        />
        <StatTile label="Replies" value="7" href="#replies" />
        <StatTile label="Needs you" value="3" delta={{ text: 'Open now', tone: 'warning' }} />
      </StatGroup>
    ),
  },
  {
    id: 'skeletons',
    covers: ['SkeletonText', 'SkeletonCard', 'SkeletonTable', 'SkeletonBoard', 'LoadingRegion'],
    render: () => (
      <Stack>
        <LoadingRegion label="Loading text">
          <SkeletonText />
        </LoadingRegion>
        <SkeletonCard />
        <SkeletonTable rows={3} columns={3} />
        <SkeletonBoard columns={2} />
        <Cluster>
          <Skeleton shape="circle" />
          <Skeleton shape="line" size="lg" />
        </Cluster>
      </Stack>
    ),
  },
];
