/**
 * The component gallery (T-719 section 10): every component in its states, rendered to static
 * HTML. The visual test serves it with the real stylesheet and a CSP like the app's, then runs
 * axe and a screenshot per component, per theme. A component that is not here has no visual test,
 * so a new component adds an entry in the same PR (the registry test enforces it).
 */
import type { ReactNode } from 'react';
import {
  AccountMenu,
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
];
