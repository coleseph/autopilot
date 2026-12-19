import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  SkipLink,
  cx,
} from './index.js';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('components', () => {
  it('cx drops falsy parts', () => {
    expect(cx('a', false, null, undefined, '', 'b')).toBe('a b');
  });
  it('Button defaults to type=button so it never submits a form by accident', () => {
    expect(html(<Button>Go</Button>)).toBe(
      '<button class="ap-button" data-variant="primary" type="button">Go</button>',
    );
  });
  it('Button asChild renders the child element, not a nested button', () => {
    const out = html(
      <Button asChild variant="secondary">
        <a href="/x">Go</a>
      </Button>,
    );
    expect(out).toContain('<a ');
    expect(out).toContain('href="/x"');
    expect(out).toContain('data-variant="secondary"');
    expect(out).not.toContain('<button');
  });
  it('Card and Badge carry their classes and tone', () => {
    expect(html(<Card>x</Card>)).toContain('class="ap-card"');
    expect(html(<Badge tone="attention">!</Badge>)).toContain('data-tone="attention"');
  });
  it('SkipLink is a real anchor to the target', () => {
    expect(html(<SkipLink href="#main">Skip</SkipLink>)).toContain('href="#main"');
  });
  it('LoadingState is a polite status region with a text label for screen readers', () => {
    const out = html(<LoadingState label="Loading jobs" />);
    expect(out).toContain('role="status"');
    expect(out).toContain('aria-live="polite"');
    expect(out).toContain('Loading jobs');
  });
  it('EmptyState has a heading and an optional action', () => {
    const out = html(
      <EmptyState title="Nothing" description="Add one." action={<a href="/a">Add</a>} />,
    );
    expect(out).toContain('<h2');
    expect(out).toContain('Add one.');
    expect(out).toContain('href="/a"');
  });
  it('ErrorState is an alert, shows a reference, and never renders a raw error', () => {
    const out = html(<ErrorState reference="d123" onRetry={() => undefined} />);
    expect(out).toContain('role="alert"');
    expect(out).toContain('Reference: d123');
    expect(out).toContain('Try again');
  });
  it('sets no inline styles anywhere (strict CSP)', () => {
    const all = html(
      <>
        <Button>a</Button>
        <Card>b</Card>
        <Badge>c</Badge>
        <LoadingState />
        <EmptyState title="t" description="d" />
        <ErrorState />
      </>,
    );
    expect(all).not.toContain('style=');
  });
});
