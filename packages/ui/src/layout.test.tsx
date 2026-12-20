import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AccountMenu,
  Cluster,
  Grid,
  NavDrawer,
  PageHeader,
  Section,
  ShellFrame,
  SpinnerIcon,
  Stack,
  initialsOf,
} from './index.js';

const html = (node: React.ReactElement) => renderToStaticMarkup(node);

describe('layout and shell parts (T-719 parts 2)', () => {
  it('PageHeader renders the only h1, with description, actions and a back link', () => {
    const out = html(
      <PageHeader
        title="Applications"
        description="Pipeline"
        actions={<button type="button">Export</button>}
        back={{ href: '/jobs', label: 'Jobs' }}
      />,
    );
    expect(out.match(/<h1>/gu)).toHaveLength(1);
    expect(out).toContain('Applications');
    expect(out).toContain('href="/jobs"');
    expect(out).toContain('ap-page-header__actions');
  });
  it('Section labels itself by its h2', () => {
    const out = html(
      <Section id="s1" title="Queue">
        x
      </Section>,
    );
    expect(out).toContain('aria-labelledby="s1"');
    expect(out).toContain('<h2 id="s1">Queue</h2>');
  });
  it('Grid, Stack and Cluster use data attributes, never inline sizes', () => {
    const out = html(
      <>
        <Grid min="20rem" />
        <Stack gap="4" />
        <Cluster />
      </>,
    );
    expect(out).toContain('data-min="20rem"');
    expect(out).toContain('data-gap="4"');
    expect(out).not.toContain('style=');
  });
  it('NavDrawer renders a link to the fallback page before hydration', () => {
    const out = html(
      <NavDrawer fallbackHref="/menu" pathname="/">
        <nav />
      </NavDrawer>,
    );
    expect(out).toContain('href="/menu"');
    expect(out).not.toContain('<dialog');
  });
  it('AccountMenu is a collapsed disclosure with initials', () => {
    const out = html(
      <AccountMenu label="Avery Stone" secondary="a@example.com">
        <a href="/settings">Settings</a>
      </AccountMenu>,
    );
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain('hidden=""');
    expect(out).toContain('>AS<');
  });
  it('initialsOf handles names and emails', () => {
    expect(initialsOf('Avery Stone')).toBe('AS');
    expect(initialsOf('avery@example.com')).toBe('AE');
    expect(initialsOf('')).toBe('?');
  });
  it('ShellFrame keeps the skip link, the sidebar, the top bar and one main landmark', () => {
    const out = html(
      <ShellFrame sidebar={<i>side</i>} topbar={<i>top</i>}>
        body
      </ShellFrame>,
    );
    expect(out).toContain('href="#main"');
    expect(out.match(/<main/gu)).toHaveLength(1);
    expect(out).toContain('ap-topbar');
  });
  it('icons are decorative and carry no style attribute', () => {
    const out = html(<SpinnerIcon />);
    expect(out).toContain('aria-hidden="true"');
    expect(out).toContain('focusable="false"');
    expect(out).not.toContain('style=');
  });
});
