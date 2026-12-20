/**
 * The component gallery (T-719 section 10): every component in its states, rendered to static
 * HTML. The visual test serves it with the real stylesheet and a CSP like the app's, then runs
 * axe and a screenshot per component, per theme. A component that is not here has no visual test,
 * so a new component adds an entry in the same PR (the registry test enforces it).
 */
import type { ReactNode } from 'react';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  SkipLink,
  Skeleton,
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
];
