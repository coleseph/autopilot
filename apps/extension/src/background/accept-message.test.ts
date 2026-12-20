import { describe, expect, it } from 'vitest';
import { acceptMessage, type AcceptContext } from './accept.js';
import { EXT_ID, PANEL_URL, contentSender, panelSender } from './test-helpers.js';

const ctx: AcceptContext = { extensionId: EXT_ID, target: 'prod', panelUrl: PANEL_URL };
const devCtx: AcceptContext = { ...ctx, target: 'dev' };
const ready = { type: 'page.ready', ats: 'greenhouse' };
const embedReady = {
  type: 'page.ready',
  ats: 'greenhouse',
  embed: {
    depth: 1,
    topOrigin: 'https://careers.acme.com',
    width: 800,
    height: 900,
    visible: true,
  },
};
const LI = 'https://www.linkedin.com/jobs/view/1';

describe('acceptMessage (T-408 §5)', () => {
  describe('rejections', () => {
    it.each([
      [
        'another extension',
        contentSender({ id: 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz' }),
        ready,
        'foreign_sender',
      ],
      [
        'no sender id (web page)',
        contentSender({ id: undefined as unknown as string }),
        ready,
        'foreign_sender',
      ],
      [
        'oversized',
        contentSender(),
        { type: 'page.ready', ats: 'greenhouse', pad: 'x'.repeat(70_000) },
        'too_large',
      ],
      ['unserialisable', contentSender(), { type: 'plan.request', n: 10n }, 'too_large'],
      ['tab without id', contentSender({ tab: {} }), ready, 'no_tab'],
      ['tab without url', contentSender({ url: undefined as unknown as string }), ready, 'no_tab'],
      [
        'subframe without a document id',
        contentSender({ frameId: 3, documentId: undefined as unknown as string }),
        embedReady,
        'no_document',
      ],
      [
        'top frame without a document id',
        contentSender({ documentId: undefined as unknown as string }),
        ready,
        'no_document',
      ],
      [
        'frame id missing',
        contentSender({ frameId: undefined as unknown as number }),
        ready,
        'no_tab',
      ],
      [
        'subframe on a non-adapter host',
        contentSender({ frameId: 3, url: 'https://evil.example/embed' }),
        embedReady,
        'host_not_allowed',
      ],
      ['subframe on LinkedIn', contentSender({ frameId: 3, url: LI }), embedReady, 'blocked_site'],
      ['subframe page.ready without a report', contentSender({ frameId: 3 }), ready, 'invalid'],
      ['top frame page.ready with a report', contentSender(), embedReady, 'invalid'],
      ['LinkedIn', contentSender({ url: LI, tab: { id: 1, url: LI } }), ready, 'blocked_site'],
      [
        'Indeed',
        contentSender({ url: 'https://uk.indeed.com/viewjob?jk=1' }),
        ready,
        'blocked_site',
      ],
      [
        'Glassdoor',
        contentSender({ url: 'https://www.glassdoor.com/job-listing/x' }),
        ready,
        'blocked_site',
      ],
      [
        'unknown host',
        contentSender({ url: 'https://evil.example/acme/jobs/1' }),
        ready,
        'host_not_allowed',
      ],
      [
        'http adapter host',
        contentSender({ url: 'http://boards.greenhouse.io/acme/jobs/1' }),
        ready,
        'host_not_allowed',
      ],
      [
        'loopback in prod',
        contentSender({ url: 'http://127.0.0.1:4100/greenhouse/a/jobs/1' }),
        ready,
        'host_not_allowed',
      ],
      ['garbage url', contentSender({ url: '::::' }), ready, 'host_not_allowed'],
      ['unknown type', contentSender(), { type: 'submit.click' }, 'invalid'],
      ['extra key', contentSender(), { type: 'plan.request', applicationId: 'x' }, 'invalid'],
      ['page.ready wrong ats', contentSender(), { type: 'page.ready', ats: 'lever' }, 'invalid'],
      ['panel message from content', contentSender(), { type: 'pair.start' }, 'invalid'],
      ['bad summary', contentSender(), { type: 'fill.result', summary: { filled: -1 } }, 'invalid'],
      ['not an object', contentSender(), 'page.ready', 'invalid'],
      [
        'panel url mismatch',
        panelSender({ url: `chrome-extension://${EXT_ID}/other.html` }),
        { type: 'panel.state' },
        'unknown_page',
      ],
      [
        'panel without url',
        panelSender({ url: undefined as unknown as string }),
        { type: 'panel.state' },
        'unknown_page',
      ],
      ['content message from panel', panelSender(), { type: 'plan.request' }, 'invalid'],
      ['panel bad tabId', panelSender(), { type: 'panel.fill', tabId: -1 }, 'invalid'],
    ] as const)('%s -> %s', (_name, sender, raw, reason) => {
      expect(acceptMessage(ctx, sender, raw)).toEqual({ ok: false, reason });
    });
  });

  describe('accepts', () => {
    it.each([
      ready,
      { type: 'plan.request' },
      {
        type: 'fill.result',
        summary: { filled: 5, needsYou: 1, skipped: 0, issues: 0, challenge: false },
      },
      { type: 'submit.observed' },
      { type: 'outcome.detected', outcome: 'confirmation' },
    ])('content %j with url and tab from the sender', (raw) => {
      expect(acceptMessage(ctx, contentSender(), raw)).toEqual({
        ok: true,
        from: 'content',
        msg: raw,
        tabId: 7,
        frameId: 0,
        documentId: 'doc-1',
        url: 'https://boards.greenhouse.io/acme/jobs/123',
        ats: 'greenhouse',
      });
    });

    it.each([
      { type: 'panel.state' },
      { type: 'panel.fill', tabId: 3 },
      { type: 'panel.saveJob', tabId: 3 },
      { type: 'pair.start' },
      { type: 'pair.disconnect' },
    ])('panel %j', (raw) => {
      expect(acceptMessage(ctx, panelSender(), raw)).toEqual({ ok: true, from: 'panel', msg: raw });
    });

    it('a subframe on an adapter host, with its frame and document ids from the sender', () => {
      const s = contentSender({ frameId: 3, documentId: 'doc-9' });
      expect(acceptMessage(ctx, s, embedReady)).toMatchObject({
        ok: true,
        tabId: 7,
        frameId: 3,
        documentId: 'doc-9',
      });
      expect(acceptMessage(ctx, s, { type: 'plan.request' })).toMatchObject({ frameId: 3 });
    });

    it('a panel fill may name a frame', () => {
      const raw = { type: 'panel.fill', tabId: 3, frameId: 2 };
      expect(acceptMessage(ctx, panelSender(), raw)).toEqual({ ok: true, from: 'panel', msg: raw });
    });

    it('loopback fixtures only in non-prod builds', () => {
      const s = contentSender({ url: 'http://127.0.0.1:4100/greenhouse/acme/jobs/1' });
      expect(acceptMessage(devCtx, s, ready).ok).toBe(true);
      expect(acceptMessage(ctx, s, ready).ok).toBe(false);
    });
  });
});
