/** Embedded application forms in the fill controller (T-726 §2): per-frame verdicts and rechecks. */
import type { RouteContract } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { EmbedReport } from '../messages.js';
import type { AuthedApi } from './api.js';
import { createFillController, FILL_ALLOW_MS, type FillDeps } from './fill.js';
import { fakeArea } from './test-helpers.js';

const APP = '0190a0b0-0000-7000-8000-000000000001';
const FRAME_URL = 'https://job-boards.greenhouse.io/acme/jobs/123';
const PLAN = { version: 1, ats: 'greenhouse', ops: [], needsYou: [], skipped: [], complete: true };
const GOOD: EmbedReport = {
  depth: 1,
  topOrigin: 'https://careers.acme.com',
  width: 800,
  height: 900,
  visible: true,
};

function setup(probe: () => unknown = () => GOOD) {
  const bodies: unknown[] = [];
  const api: AuthedApi = {
    call: ((_c: RouteContract, args: { body?: unknown }) => {
      bodies.push(args.body);
      return Promise.resolve({ applicationId: APP, ats: 'greenhouse', plan: PLAN });
    }) as AuthedApi['call'],
  };
  let clock = 1_000_000;
  const sendToTab = vi.fn<FillDeps['sendToTab']>((_t, msg) =>
    (msg as { type: string }).type === 'embed.probe'
      ? Promise.resolve(probe())
      : Promise.resolve({ ok: true }),
  );
  const fill = createFillController({
    api,
    session: fakeArea(),
    local: fakeArea(),
    sendToTab,
    target: 'prod',
    now: () => clock,
    fetch: vi.fn<typeof fetch>(() => Promise.reject(new Error('no fetch'))),
    filesOrigin: 'https://files.example',
    appOrigin: 'https://app.example',
    openTab: () => Promise.resolve(),
    notifyPanel: () => Promise.resolve(),
  });
  return {
    fill,
    bodies,
    sendToTab,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

const ready = (embed: EmbedReport | undefined, documentId = 'd1', frameId = 3) =>
  ({
    msg: { type: 'page.ready', ats: 'greenhouse', ...(embed === undefined ? {} : { embed }) },
    tabId: 7,
    frameId,
    documentId,
    url: FRAME_URL,
  }) as const;
const plan = (documentId = 'd1', frameId = 3) =>
  ({
    msg: { type: 'plan.request' },
    tabId: 7,
    frameId,
    documentId,
    url: FRAME_URL,
  }) as const;

describe('embedded frames (T-726 §2)', () => {
  it('never auto-fills an embedded form: page.ready answers fill:false', async () => {
    const t = setup();
    expect(await t.fill.onContent(ready(GOOD))).toEqual({ fill: false });
  });

  it('refuses every message from a frame whose embedder is refused', async () => {
    const t = setup();
    await t.fill.onContent(ready({ ...GOOD, depth: 2 }));
    expect(await t.fill.onContent(plan())).toEqual({ error: 'embed_refused' });
    expect(await t.fill.onContent({ ...plan(), msg: { type: 'submit.observed' } })).toEqual({
      error: 'embed_refused',
    });
    expect(t.bodies).toEqual([]);
  });

  it.each([
    ['hidden origin (referrerpolicy no-referrer)', { ...GOOD, topOrigin: 'null' }],
    ['missing origin', { ...GOOD, topOrigin: null }],
    ['AB-09 embedder', { ...GOOD, topOrigin: 'https://www.linkedin.com' }],
    ['1-pixel frame', { ...GOOD, width: 1, height: 1 }],
  ])('page.ready from a %s is refused, and fill reports why', async (_n, embed) => {
    const t = setup();
    await t.fill.onContent(ready(embed));
    expect(await t.fill.onContent(plan())).toEqual({ error: 'embed_refused' });
    const reply = await t.fill.fill(7);
    expect(reply.ok).toBe(false);
    expect(t.sendToTab).not.toHaveBeenCalled();
  });

  it('a plan request needs the user to press Fill first, then is bound to the document', async () => {
    const t = setup();
    await t.fill.onContent(ready(GOOD));
    expect(await t.fill.onContent(plan())).toEqual({ error: 'embed_refused' }); // no explicit start
    expect(await t.fill.fill(7)).toEqual({ ok: true });
    // The probe and the fill.start both go to that frame and that document only.
    expect(t.sendToTab).toHaveBeenNthCalledWith(
      1,
      7,
      { type: 'embed.probe' },
      { frameId: 3, documentId: 'd1' },
    );
    expect(t.sendToTab).toHaveBeenNthCalledWith(
      2,
      7,
      { type: 'fill.start' },
      { frameId: 3, documentId: 'd1' },
    );
    expect(await t.fill.onContent(plan('other-doc'))).toEqual({ error: 'embed_refused' });
    expect(await t.fill.onContent(plan())).toMatchObject({ type: 'plan' });
    // The embedder host rides along as display data; the URL is still the frame's own.
    expect(t.bodies).toEqual([{ url: FRAME_URL, embeddedIn: { host: 'careers.acme.com' } }]);
  });

  it('the permission to ask for a plan expires', async () => {
    const t = setup();
    await t.fill.onContent(ready(GOOD));
    await t.fill.fill(7);
    t.tick(FILL_ALLOW_MS + 1);
    expect(await t.fill.onContent(plan())).toEqual({ error: 'embed_refused' });
  });

  it('rechecks at fill.start: a frame resized or re-parented since page.ready is refused', async () => {
    const small = setup(() => ({ ...GOOD, width: 100, height: 100 }));
    await small.fill.onContent(ready(GOOD));
    expect(await small.fill.fill(7)).toEqual({ ok: false, reason: 'frame_too_small' });
    expect(small.sendToTab).toHaveBeenCalledTimes(1); // the probe only, never fill.start
    expect(await small.fill.onContent(plan())).toEqual({ error: 'embed_refused' });

    const moved = setup(() => ({ ...GOOD, topOrigin: 'https://www.indeed.com' }));
    await moved.fill.onContent(ready(GOOD));
    expect(await moved.fill.fill(7)).toEqual({ ok: false, reason: 'blocked_embedder' });
  });

  it('refuses when visibility is false or unsupported, and allows a retry after scrolling', async () => {
    let report: unknown = { ...GOOD, visible: false };
    const t = setup(() => report);
    await t.fill.onContent(ready(GOOD));
    expect(await t.fill.fill(7)).toEqual({ ok: false, reason: 'not_visible' });
    const unsupported: EmbedReport = { ...GOOD };
    delete unsupported.visible;
    report = unsupported;
    expect(await t.fill.fill(7)).toEqual({ ok: false, reason: 'not_visible' });
    report = GOOD;
    expect(await t.fill.fill(7)).toEqual({ ok: true });
  });

  it('a malformed or failed probe fills nothing', async () => {
    const bad = setup(() => ({ depth: 'x' }));
    await bad.fill.onContent(ready(GOOD));
    expect(await bad.fill.fill(7)).toEqual({ ok: false, reason: 'failed' });
    expect(bad.sendToTab).toHaveBeenCalledTimes(1);
  });

  it('a new document in the frame is judged again', async () => {
    const t = setup();
    await t.fill.onContent(ready(GOOD, 'd1'));
    await t.fill.fill(7);
    await t.fill.onContent(ready({ ...GOOD, depth: 2 }, 'd2'));
    expect(await t.fill.onContent(plan('d2'))).toEqual({ error: 'embed_refused' });
  });

  it('two eligible forms are listed for the user to pick, never filled together', async () => {
    const t = setup();
    await t.fill.onContent(ready(GOOD, 'd1', 3));
    await t.fill.onContent(ready(GOOD, 'd2', 5));
    const reply = await t.fill.fill(7);
    expect(reply).toMatchObject({ ok: false });
    expect('choose' in reply ? reply.choose.map((c) => c.frameId) : []).toEqual([3, 5]);
    expect(t.sendToTab).not.toHaveBeenCalled();
    expect(await t.fill.fill(7, 5)).toEqual({ ok: true });
    expect(t.sendToTab).toHaveBeenLastCalledWith(
      7,
      { type: 'fill.start' },
      { frameId: 5, documentId: 'd2' },
    );
  });

  it('frame records do not mix with the top frame or each other', async () => {
    const t = setup();
    await t.fill.onContent(ready(GOOD, 'd1', 3));
    await t.fill.onContent({ ...plan('d1', 3), msg: { type: 'submit.observed' } });
    // Frame 5 has no record of its own: nothing to report an outcome for.
    await t.fill.onContent(ready(GOOD, 'd2', 5));
    expect(
      await t.fill.onContent({
        ...plan('d2', 5),
        msg: { type: 'outcome.detected', outcome: 'confirmation' },
      }),
    ).toEqual({ posted: false });
  });
});
