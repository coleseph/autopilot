import { describe, expect, it } from 'vitest';
import type { EmbedReport } from '../messages.js';
import { checkEmbed, MIN_FRAME_PX } from './embed.js';

const ok: EmbedReport = {
  depth: 1,
  topOrigin: 'https://careers.acme.com',
  width: 800,
  height: 900,
  visible: true,
};

describe('checkEmbed (T-726 §2.3)', () => {
  it('accepts a visible one-level embed on an https page and names the embedder', () => {
    expect(checkEmbed(ok, 'prod', true)).toEqual({ ok: true, embedderHost: 'careers.acme.com' });
  });

  it.each([2, 3, 10])('refuses a frame nested %i deep', (depth) => {
    expect(checkEmbed({ ...ok, depth }, 'prod', true)).toEqual({
      ok: false,
      reason: 'nested_frame',
    });
  });

  // referrerpolicy="no-referrer" makes Chrome list an empty or "null" ancestor origin.
  it.each([
    ['no ancestors', { depth: 0, topOrigin: null }],
    ['null origin', { depth: 1, topOrigin: null }],
    ['"null" string', { depth: 1, topOrigin: 'null' }],
    ['empty string', { depth: 1, topOrigin: '' }],
    ['unparseable', { depth: 1, topOrigin: '::::' }],
    ['opaque scheme', { depth: 1, topOrigin: 'data:text/html,x' }],
    ['with a path', { depth: 1, topOrigin: 'https://careers.acme.com/jobs' }],
  ] as const)('refuses a hidden embedder: %s', (_n, over) => {
    expect(checkEmbed({ ...ok, ...over }, 'dev', true)).toEqual({
      ok: false,
      reason: 'hidden_embedder',
    });
  });

  it.each([
    'https://www.linkedin.com',
    'https://uk.linkedin.com',
    'https://jobs.indeed.com',
    'https://de.indeed.com',
    'https://www.glassdoor.co.uk',
    'https://glassdoor.com',
  ])('refuses an AB-09 embedder %s', (topOrigin) => {
    expect(checkEmbed({ ...ok, topOrigin }, 'prod', true)).toEqual({
      ok: false,
      reason: 'blocked_embedder',
    });
  });

  it('refuses an adapter host as the embedder', () => {
    for (const topOrigin of ['https://boards.greenhouse.io', 'https://jobs.lever.co']) {
      expect(checkEmbed({ ...ok, topOrigin }, 'prod', true)).toEqual({
        ok: false,
        reason: 'adapter_in_adapter',
      });
    }
  });

  it('refuses http embedders, and loopback in prod, but allows fixture loopback outside prod', () => {
    expect(checkEmbed({ ...ok, topOrigin: 'http://careers.acme.com' }, 'dev', true)).toEqual({
      ok: false,
      reason: 'insecure_embedder',
    });
    const local = { ...ok, topOrigin: 'http://localhost:4100' };
    expect(checkEmbed(local, 'prod', true)).toEqual({ ok: false, reason: 'insecure_embedder' });
    expect(checkEmbed(local, 'dev', true)).toEqual({ ok: true, embedderHost: 'localhost' });
    expect(checkEmbed({ ...ok, topOrigin: 'https://localhost' }, 'prod', true)).toEqual({
      ok: false,
      reason: 'insecure_embedder',
    });
  });

  it('refuses a frame under the minimum size, accepts the minimum', () => {
    const small = MIN_FRAME_PX - 1;
    for (const over of [{ width: small }, { height: small }, { width: 1, height: 1 }]) {
      expect(checkEmbed({ ...ok, ...over }, 'prod', true)).toEqual({
        ok: false,
        reason: 'frame_too_small',
      });
    }
    expect(checkEmbed({ ...ok, width: MIN_FRAME_PX, height: MIN_FRAME_PX }, 'prod', true).ok).toBe(
      true,
    );
  });

  it('at fill.start, anything but a true visibility flag is refused', () => {
    expect(checkEmbed({ ...ok, visible: false }, 'prod', true)).toEqual({
      ok: false,
      reason: 'not_visible',
    });
    // Intersection Observer v2 unavailable: the flag is absent, which never means "allow".
    const unsupported: EmbedReport = { ...ok };
    delete unsupported.visible;
    expect(checkEmbed(unsupported, 'prod', true)).toEqual({ ok: false, reason: 'not_visible' });
  });

  it('at page.ready visibility is not required yet', () => {
    expect(checkEmbed({ ...ok, visible: false }, 'prod', false).ok).toBe(true);
  });
});
