/** T-926: the two static pages the phone's Gmail connect can land on. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import GmailRefusedPage from './gmail-refused/page.js';
import GmailReturnPage from './gmail-return/page.js';

describe('phone Gmail connect pages (T-926)', () => {
  it('the refusal page names no reason and points back to the app', () => {
    const html = renderToStaticMarkup(<GmailRefusedPage />);
    expect(html).toContain('This link was not started here');
    expect(html).toContain('Autopilot app');
    expect(html).not.toMatch(/code|state|cookie|ticket/i);
  });

  it('the return page offers one link back that keeps the return value and carries no code', async () => {
    const r = 'N'.repeat(43);
    const html = renderToStaticMarkup(
      await GmailReturnPage({ searchParams: Promise.resolve({ r }) }),
    );
    expect(html).toContain('Return to the app');
    expect(html.match(/<a /g)).toHaveLength(1);
    expect(html).toContain(`/m/gmail-return?r=${r}`);
    expect(html).not.toMatch(/[?&]code=/);
  });

  it('the return page offers no link when the return value is missing or malformed', async () => {
    for (const r of [undefined, 'done', 'x'.repeat(44)]) {
      const html = renderToStaticMarkup(
        await GmailReturnPage({ searchParams: Promise.resolve({ r }) }),
      );
      expect(html.match(/<a /g)).toBeNull();
    }
  });
});
