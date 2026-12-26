import { ApiError, type RouteContract } from '@autopilot/contracts';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { AuthedApi } from './api.js';
import { OUTCOME_WINDOW_MS, createFillController, toBase64, type FillDeps } from './fill.js';
import { fakeArea } from './test-helpers.js';
import { NotPairedError } from './tokens.js';

const APP = '0190a0b0-0000-7000-8000-000000000001';
const URL_A = 'https://boards.greenhouse.io/acme/jobs/123';
const PLAN = {
  version: 1,
  ats: 'greenhouse',
  ops: [
    {
      signature: 'gh:email',
      label: 'Email',
      sensitivity: 'S2',
      source: 'account',
      factIds: [],
      kind: 'type',
      value: 'secret@example.test',
    },
  ],
  needsYou: [],
  skipped: [],
  complete: true,
};

const FILES = 'https://files.autopilot.example';
const FILE_ID = '0190a0b0-0000-7000-8000-0000000000f1';
const OTHER_FILE = '0190a0b0-0000-7000-8000-0000000000f2';
const BYTES = new Uint8Array([37, 80, 68, 70, 45, 49, 46, 55]); // %PDF-1.7
const PLAN_WITH_FILE = {
  ...PLAN,
  ops: [
    ...PLAN.ops,
    {
      signature: 'gh:resume',
      label: 'Resume',
      sensitivity: 'S2',
      source: 'account',
      factIds: [],
      kind: 'attach',
      file: { fileId: FILE_ID, name: 'cv.pdf', mimeType: 'application/pdf', size: BYTES.length },
    },
  ],
};

type Call = { id: string; args: unknown };

function setup(over: Partial<FillDeps> = {}, reply: (id: string) => unknown = () => ({})) {
  const calls: Call[] = [];
  const api: AuthedApi = {
    call: ((contract: RouteContract, args: unknown) => {
      calls.push({ id: contract.id, args });
      const r = reply(contract.id);
      return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
    }) as AuthedApi['call'],
  };
  const session = fakeArea();
  const local = fakeArea();
  let clock = 1_000_000;
  const sendToTab = vi.fn<FillDeps['sendToTab']>(() => Promise.resolve({ title: 'Engineer' }));
  const opened: string[] = [];
  const notices: unknown[] = [];
  const fill = createFillController({
    api,
    session,
    local,
    sendToTab,
    target: 'dev',
    now: () => clock,
    fetch: vi.fn<typeof fetch>(() => Promise.reject(new Error('no fetch'))),
    filesOrigin: FILES,
    appOrigin: 'https://app.autopilot.test',
    openTab: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
    notifyPanel: (m) => {
      notices.push(m);
      return Promise.resolve();
    },
    ...over,
  });
  return {
    fill,
    calls,
    opened,
    notices,
    session,
    local,
    sendToTab,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const fillSession = (id: string) =>
  id === 'extension.fill_session'
    ? {
        applicationId: APP,
        ats: 'greenhouse',
        lane: 'one_tap',
        state: 'awaiting_review',
        plan: PLAN,
      }
    : { state: 'submitted', changed: true };

const msg = (m: object) => m as Parameters<ReturnType<typeof setup>['fill']['onContent']>[0]['msg'];
const content = (m: object, url = URL_A) => ({ msg: msg(m), tabId: 7, url });

describe('background fill controller (T-408 part 3b)', () => {
  it('asks the API with the sender URL and hands back the plan without storing it', async () => {
    const t = setup({}, fillSession);
    const r = await t.fill.onContent(content({ type: 'plan.request' }));
    expect(r).toMatchObject({ type: 'plan', applicationId: APP });
    expect(t.calls).toEqual([{ id: 'extension.fill_session', args: { body: { url: URL_A } } }]);
    // S2: storage holds ids and the posting URL only, never a plan value.
    const stored = JSON.stringify([...t.session.data.values(), ...t.local.data.values()]);
    expect(stored).not.toContain('secret@example.test');
    expect(stored).toContain(APP);
  });

  it('maps API errors to closed codes', async () => {
    for (const [err, code] of [
      [new NotPairedError(), 'not_paired'],
      [
        new ApiError(404, { error: { code: 'not_found', message: 'x', traceId: 't' } }),
        'no_application',
      ],
      [new ApiError(409, { error: { code: 'conflict', message: 'x', traceId: 't' } }), 'not_ready'],
      [new Error('boom'), 'failed'],
    ] as const) {
      const t = setup({}, () => err);
      expect(await t.fill.onContent(content({ type: 'plan.request' }))).toEqual({ error: code });
    }
  });

  it('T-708: an unapproved draft tells the panel and opens only its own review page', async () => {
    const unapproved = (details: unknown[]) =>
      new ApiError(409, {
        error: { code: 'conflict', message: 'x', traceId: 't', details },
      } as never);
    const t = setup({}, () =>
      unapproved([
        { path: 'state', code: 'awaiting_review' },
        { path: 'applicationId', code: APP },
      ]),
    );
    // Nothing to open before a refusal.
    expect(await t.fill.openReview(7)).toEqual({ error: 'not_ready' });
    expect(await t.fill.onContent(content({ type: 'plan.request' }))).toEqual({
      error: 'not_ready',
      state: 'awaiting_review',
    });
    // The panel hears ids and enums only: no application id.
    expect(t.notices).toEqual([{ type: 'fill.notice', tabId: 7, notice: 'awaiting_review' }]);
    expect(await t.fill.openReview(8)).toEqual({ error: 'not_ready' });
    expect(await t.fill.openReview(7)).toEqual({ ok: true });
    expect(t.opened).toEqual([`https://app.autopilot.test/review/${APP}`]);

    // A malformed id or another state never records a review target.
    for (const details of [
      [
        { path: 'state', code: 'awaiting_review' },
        { path: 'applicationId', code: '../admin' },
      ],
      [
        { path: 'state', code: 'submitted' },
        { path: 'applicationId', code: APP },
      ],
      [{ path: 'state', code: '<b>x</b>' }],
    ]) {
      const u = setup({}, () => unapproved(details));
      const r = await u.fill.onContent(content({ type: 'plan.request' }));
      expect(r).toMatchObject({ error: 'not_ready' });
      expect(u.notices).toEqual([]);
      expect(await u.fill.openReview(7)).toEqual({ error: 'not_ready' });
    }
  });

  it('T-708: once approved, a new plan clears the review target', async () => {
    let approved = false;
    const t = setup({}, (id) =>
      approved
        ? fillSession(id)
        : new ApiError(409, {
            error: {
              code: 'conflict',
              message: 'x',
              traceId: 't',
              details: [
                { path: 'state', code: 'awaiting_review' },
                { path: 'applicationId', code: APP },
              ],
            },
          }),
    );
    await t.fill.onContent(content({ type: 'plan.request' }));
    approved = true;
    expect(await t.fill.onContent(content({ type: 'plan.request' }))).toMatchObject({
      type: 'plan',
    });
    expect(await t.fill.openReview(7)).toEqual({ error: 'not_ready' });
  });

  it('refuses a plan that fails the wire schema', async () => {
    const t = setup({}, (id) => ({ ...(fillSession(id) as object), plan: { version: 2 } }));
    expect(await t.fill.onContent(content({ type: 'plan.request' }))).toEqual({ error: 'failed' });
  });

  it('posts submitted once, only after a seen submit inside the window', async () => {
    const t = setup({}, fillSession);
    // No seen submit: nothing is posted.
    expect(
      await t.fill.onContent(content({ type: 'outcome.detected', outcome: 'confirmation' })),
    ).toEqual({ posted: false });
    await t.fill.onContent(content({ type: 'plan.request' }));
    await t.fill.onContent(
      content({
        type: 'fill.result',
        summary: { filled: 3, needsYou: 1, skipped: 0, issues: 0, challenge: false },
      }),
    );
    await t.fill.onContent(content({ type: 'submit.observed' }));
    expect(
      await t.fill.onContent(content({ type: 'outcome.detected', outcome: 'confirmation' })),
    ).toEqual({ posted: true });
    expect(t.calls.at(-1)).toEqual({
      id: 'applications.outcome',
      args: {
        params: { applicationId: APP },
        body: { outcome: 'submitted', filled: 3, needsYou: 1, issues: 0 },
      },
    });
    // The same submit does not report twice.
    expect(
      await t.fill.onContent(content({ type: 'outcome.detected', outcome: 'confirmation' })),
    ).toEqual({ posted: false });
  });

  it('keeps both a fill result and a submit that arrive together (T-814: journey step 6 flake)', async () => {
    const t = setup({}, fillSession);
    await t.fill.onContent(content({ type: 'plan.request' }));
    // The user may press Submit while the fill result is still on its way: neither may be lost.
    await Promise.all([
      t.fill.onContent(
        content({
          type: 'fill.result',
          summary: { filled: 3, needsYou: 1, skipped: 0, issues: 0, challenge: false },
        }),
      ),
      t.fill.onContent(content({ type: 'submit.observed' })),
    ]);
    expect(
      await t.fill.onContent(content({ type: 'outcome.detected', outcome: 'confirmation' })),
    ).toEqual({ posted: true });
    expect(t.calls.at(-1)?.args).toEqual({
      params: { applicationId: APP },
      body: { outcome: 'submitted', filled: 3, needsYou: 1, issues: 0 },
    });
  });

  it('a submit seen more than 10 minutes ago reports nothing', async () => {
    const t = setup({}, fillSession);
    await t.fill.onContent(content({ type: 'plan.request' }));
    await t.fill.onContent(content({ type: 'submit.observed' }));
    t.tick(OUTCOME_WINDOW_MS + 1);
    expect(
      await t.fill.onContent(content({ type: 'outcome.detected', outcome: 'confirmation' })),
    ).toEqual({ posted: false });
    expect(t.calls.map((c) => c.id)).toEqual(['extension.fill_session']);
  });

  it('an outcome from another host in the same tab is ignored', async () => {
    const t = setup({}, fillSession);
    await t.fill.onContent(content({ type: 'plan.request' }));
    await t.fill.onContent(content({ type: 'submit.observed' }));
    expect(
      await t.fill.onContent(
        content(
          { type: 'outcome.detected', outcome: 'confirmation' },
          'https://jobs.ashbyhq.com/other/0b6c0d9e-1f6a-4a52-9a77-6c3f0f0f0f0f',
        ),
      ),
    ).toEqual({ posted: false });
    expect(t.calls.map((c) => c.id)).toEqual(['extension.fill_session']);
  });

  it('a submit before any plan is not recorded', async () => {
    const t = setup({}, fillSession);
    expect(await t.fill.onContent(content({ type: 'submit.observed' }))).toEqual({ ok: false });
  });

  it('page.ready auto-fills only when the user turned it on', async () => {
    const t = setup();
    expect(await t.fill.onContent(content({ type: 'page.ready', ats: 'greenhouse' }))).toEqual({
      fill: false,
    });
    await t.fill.setPrefs({ autoFillOnOpen: true });
    expect(await t.fill.onContent(content({ type: 'page.ready', ats: 'greenhouse' }))).toEqual({
      fill: true,
    });
  });

  it('saves the job from the stored sender URL with a capped page title', async () => {
    const t = setup({}, () => ({ id: APP, created: true }));
    expect(await t.fill.saveJob(7)).toEqual({ saved: false, error: 'no_application' });
    await t.fill.onContent(content({ type: 'page.ready', ats: 'greenhouse' }));
    t.sendToTab.mockResolvedValueOnce({ title: `  ${'T'.repeat(400)} ` });
    expect(await t.fill.saveJob(7)).toEqual({ saved: true });
    expect(t.calls.at(-1)).toEqual({
      id: 'jobs.save',
      args: { body: { url: URL_A, title: 'T'.repeat(300) } },
    });
    // A hostile reply shape falls back to a fixed title.
    t.sendToTab.mockResolvedValueOnce({ title: 1, extra: true });
    await t.fill.saveJob(7);
    expect(t.calls.at(-1)).toMatchObject({ args: { body: { title: 'Saved job' } } });
  });

  it('panel fill asks the tab to start; a missing content script is not an error thrown', async () => {
    const t = setup();
    expect(await t.fill.fill(7)).toEqual({ ok: true });
    expect(t.sendToTab).toHaveBeenCalledWith(7, { type: 'fill.start' });
    t.sendToTab.mockRejectedValueOnce(new Error('no receiver'));
    expect(await t.fill.fill(7)).toEqual({ ok: false });
  });

  describe('the tailored resume, served inline (T-704 §8)', () => {
    const inlinePlan = {
      ...PLAN_WITH_FILE,
      ops: PLAN_WITH_FILE.ops.map((op) =>
        'file' in op ? { ...op, file: { ...op.file, name: 'resume.pdf', delivery: 'inline' } } : op,
      ),
    };
    const sha = createHash('sha256').update(BYTES).digest('hex');
    const withInline =
      (over: Partial<{ sha256: string; size: number; contentBase64: string }> = {}) =>
      (id: string) =>
        id === 'extension.fill_session'
          ? { ...(fillSession(id) as object), plan: inlinePlan }
          : id === 'applications.resumeArtifact'
            ? {
                name: 'resume.pdf',
                mimeType: 'application/pdf',
                sha256: sha,
                size: BYTES.length,
                contentBase64: Buffer.from(BYTES).toString('base64'),
                ...over,
              }
            : {};

    it('asks the API for the bytes during a fill session, never a URL, and stores none', async () => {
      const noFetch = vi.fn<typeof globalThis.fetch>();
      const t = setup({ fetch: noFetch }, withInline());
      // No plan yet: no fill session, so nothing is asked.
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'not_allowed',
      });
      expect(t.calls).toEqual([]);
      await t.fill.onContent(content({ type: 'plan.request' }));
      const r = await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }));
      expect(r).toEqual({ type: 'file', base64: btoa('%PDF-1.7') });
      expect(t.calls.at(-1)).toEqual({
        id: 'applications.resumeArtifact',
        args: { params: { applicationId: APP }, body: { fileId: FILE_ID } },
      });
      expect(noFetch).not.toHaveBeenCalled();
      expect(JSON.stringify([...t.session.data.values(), ...t.local.data.values()])).not.toContain(
        btoa('%PDF-1.7'),
      );
    });

    it.each([
      ['a different sha256', { sha256: 'b'.repeat(64) }],
      ['a different size', { size: BYTES.length + 1 }],
      ['base64 past the 2 MiB cap', { contentBase64: 'A'.repeat(2_796_204) }],
      ['bytes that are not base64', { contentBase64: '***' }],
    ])('refuses %s', async (_what, over) => {
      const t = setup({}, withInline(over));
      await t.fill.onContent(content({ type: 'plan.request' }));
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'failed',
      });
    });

    it('a stale approval or a changed resume is not_ready, and nothing is attached', async () => {
      const t = setup({}, (id) =>
        id === 'applications.resumeArtifact'
          ? new ApiError(409, {
              error: {
                code: 'conflict',
                message: 'x',
                traceId: 't',
                details: [{ path: 'file', code: 'changed' }],
              },
            })
          : withInline()(id),
      );
      await t.fill.onContent(content({ type: 'plan.request' }));
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'not_ready',
      });
    });
  });

  describe('resume files (§18)', () => {
    it('toBase64 matches the platform encoder across chunk boundaries', () => {
      const big = new Uint8Array(100_000).map((_, i) => (i * 7) % 256);
      expect(toBase64(big)).toBe(Buffer.from(big).toString('base64'));
    });

    const withFile =
      (url = `${FILES}/u/resume/${FILE_ID}?sig=x`, size = BYTES.length) =>
      (id: string) =>
        id === 'extension.fill_session'
          ? { ...(fillSession(id) as object), plan: PLAN_WITH_FILE }
          : id === 'applications.file'
            ? { url, expiresInSeconds: 300, name: 'cv.pdf', mimeType: 'application/pdf', size }
            : {};
    const okFetch = () =>
      vi.fn<typeof fetch>(() =>
        Promise.resolve(
          new Response(BYTES, { headers: { 'content-length': String(BYTES.length) } }),
        ),
      );

    it('fetches only a file the current plan attaches, without cookies or redirects', async () => {
      const fetch = okFetch();
      const t = setup({ fetch }, withFile());
      await t.fill.onContent(content({ type: 'plan.request' }));
      const r = await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }));
      expect(r).toEqual({ type: 'file', base64: btoa('%PDF-1.7') });
      expect(t.calls.at(-1)).toEqual({
        id: 'applications.file',
        args: { params: { applicationId: APP }, body: { fileId: FILE_ID } },
      });
      expect(fetch).toHaveBeenCalledWith(
        `${FILES}/u/resume/${FILE_ID}?sig=x`,
        expect.objectContaining({ credentials: 'omit', redirect: 'error', cache: 'no-store' }),
      );
      // Only ids reach storage, never the bytes.
      expect(JSON.stringify([...t.session.data.values()])).not.toContain(btoa('%PDF-1.7'));
    });

    it('refuses a file id the plan does not attach, before any API call', async () => {
      const t = setup({ fetch: okFetch() }, withFile());
      await t.fill.onContent(content({ type: 'plan.request' }));
      const r = await t.fill.onContent(content({ type: 'file.request', fileId: OTHER_FILE }));
      expect(r).toEqual({ error: 'not_allowed' });
      expect(t.calls.map((c) => c.id)).toEqual(['extension.fill_session']);
    });

    it('refuses without a plan, and on another host in the same tab', async () => {
      const t = setup({ fetch: okFetch() }, withFile());
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'not_allowed',
      });
      await t.fill.onContent(content({ type: 'plan.request' }));
      const r = await t.fill.onContent(
        content({ type: 'file.request', fileId: FILE_ID }, 'https://jobs.lever.co/acme/1'),
      );
      expect(r).toEqual({ error: 'not_allowed' });
    });

    it('a new plan without the file revokes it', async () => {
      let plan: object = PLAN_WITH_FILE;
      const t = setup({ fetch: okFetch() }, (id) =>
        id === 'extension.fill_session' ? { ...(fillSession(id) as object), plan } : {},
      );
      await t.fill.onContent(content({ type: 'plan.request' }));
      plan = PLAN;
      await t.fill.onContent(content({ type: 'plan.request' }));
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'not_allowed',
      });
    });

    it.each([
      ['another origin', `https://evil.example/${FILE_ID}`],
      ['the API origin', `https://api.autopilot.example/${FILE_ID}`],
      ['http on the files host', `http://files.autopilot.example/${FILE_ID}`],
    ])('refuses a download URL on %s', async (_what, url) => {
      const fetch = okFetch();
      const t = setup({ fetch }, withFile(url));
      await t.fill.onContent(content({ type: 'plan.request' }));
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'failed',
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    it('refuses bytes that differ from the reported size or exceed 10 MiB', async () => {
      const t = setup({ fetch: okFetch() }, withFile(undefined, BYTES.length + 1));
      await t.fill.onContent(content({ type: 'plan.request' }));
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'failed',
      });
      const big = vi.fn<typeof fetch>(() =>
        Promise.resolve(
          new Response(BYTES, { headers: { 'content-length': String(11 * 1024 * 1024) } }),
        ),
      );
      const u = setup({ fetch: big }, withFile());
      await u.fill.onContent(content({ type: 'plan.request' }));
      expect(await u.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'failed',
      });
    });

    it('maps API refusals to closed codes', async () => {
      const t = setup({ fetch: okFetch() }, (id) =>
        id === 'applications.file'
          ? new ApiError(404, { error: { code: 'not_found', message: 'x', traceId: 't' } })
          : { ...(fillSession(id) as object), plan: PLAN_WITH_FILE },
      );
      await t.fill.onContent(content({ type: 'plan.request' }));
      expect(await t.fill.onContent(content({ type: 'file.request', fileId: FILE_ID }))).toEqual({
        error: 'no_application',
      });
    });
  });
});
