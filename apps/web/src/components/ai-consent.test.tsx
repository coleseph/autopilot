import { AI_CONSENT_VERSION, currentDisclosure } from '@autopilot/contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../app/(app)/ai-consent-actions.js', () => ({ answerConsentAction: () => undefined }));

const { ConsentChoice, Disclosure } = await import('./ai-consent.js');
const { ConsentNotice } = await import('./consent-notice.js');
const { TurnOnAi } = await import('./turn-on-ai.js');

const view = {
  version: AI_CONSENT_VERSION,
  disclosure: currentDisclosure(),
  answer: null,
  answeredVersion: null,
  answeredAt: null,
};

describe('AI consent components (T-924)', () => {
  it('shows every provider and each of the four lists of the disclosure', () => {
    const html = renderToStaticMarkup(<Disclosure view={view} />);
    for (const p of view.disclosure.providers) expect(html).toContain(p.name);
    for (const h of ['Who receives it', 'What may be sent', 'What is never sent', 'What stops'])
      expect(html).toContain(h);
    expect(html).toContain(view.disclosure.retention.slice(0, 20));
  });

  it('offers Allow AI and Not now as equal buttons carrying the version and return path', () => {
    const html = renderToStaticMarkup(<ConsentChoice view={view} returnTo="/onboarding" />);
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((m) => m[0]);
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('value="granted"');
    expect(buttons[1]).toContain('value="declined"');
    expect(buttons[0]?.replace(/value="[a-z]+"/, '')).toBe(
      buttons[1]?.replace(/value="[a-z]+"/, ''),
    );
    expect(html).toContain(`name="version" value="${String(AI_CONSENT_VERSION)}"`);
    expect(html).toContain('name="returnTo" value="/onboarding"');
    expect(html).not.toContain('checked');
  });

  it('shows the result of the last action from a closed set and nothing for anything else', () => {
    expect(renderToStaticMarkup(<ConsentNotice code="granted" />)).toContain('AI is on');
    expect(renderToStaticMarkup(<ConsentNotice code="declined" />)).toContain('AI is off');
    expect(renderToStaticMarkup(<ConsentNotice code="withdrawn" />)).toContain('embeddings');
    expect(renderToStaticMarkup(<ConsentNotice code="invalid" />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<ConsentNotice code="failed" />)).toContain('role="alert"');
    expect(renderToStaticMarkup(<ConsentNotice code="<script>" />)).toBe('');
    expect(renderToStaticMarkup(<ConsentNotice code={undefined} />)).toBe('');
  });

  it('turns the missing AI into a prompt with a link to Settings, not an error', () => {
    const html = renderToStaticMarkup(<TurnOnAi what="Reading needs AI." />);
    expect(html).toContain('Turn on AI to use this.');
    expect(html).toContain('href="/settings/privacy"');
    expect(html).not.toContain('role="alert"');
  });
});
