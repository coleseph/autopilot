/** T-991: a phone hand-off sent here for a code carries on as one. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import LoginPage from './page';

const html = async (params: { reason?: string; flow?: string }) =>
  renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(params) }));

describe('sign-in page', () => {
  it('T-991 AC 1: keeps the phone hand-off on the sign-in link and the code form', async () => {
    const page = await html({ reason: 'invite', flow: 'mobile' });
    expect(page).toContain('href="/auth/login?flow=mobile"');
    expect(page).toContain('name="flow" value="mobile"');
  });

  it('adds nothing for any other value', async () => {
    const page = await html({ flow: 'evil' });
    expect(page).toContain('href="/auth/login"');
    expect(page).not.toContain('name="flow"');
  });
});
