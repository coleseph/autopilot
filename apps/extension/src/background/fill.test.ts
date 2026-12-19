import { ApiError, type RouteContract } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AuthedApi } from './api.js';
import { OUTCOME_WINDOW_MS, createFillController, type FillDeps } from './fill.js';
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
  const fill = createFillController({
    api,
    session,
    local,
    sendToTab,
    now: () => clock,
    ...over,
  });
  return {
    fill,
    calls,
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
});
