/**
 * T-821 D7 on the recorded fixtures: for both connectors that have a detail call, the columns the
 * detail adds can be built from the detail answer alone, fetched by a ref of ids, and they are the
 * same values the old inline path (`fetchDetail` on the list entry, then `normalize`) produced.
 */
import { describe, expect, it } from 'vitest';
import { discoveryClient, type BoardRef, type SourceConnector } from '../../core/connector.js';
import { DetailRefSchema } from '../../core/detail.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import { tableResolver, UA } from '../../core/__tests__/fakes.js';
import { harTransport, loadHar } from '../../core/__tests__/har.js';
import { boardConnectors, greenhouseConnector, smartrecruitersConnector } from '../index.js';

const har = (name: string) => loadHar(new URL(`./fixtures/${name}.har.json`, import.meta.url));

function board(ats: string, slug: string): BoardRef {
  return { id: '00000000-0000-4000-8000-000000000001', ats, slug, url: null, etag: null };
}

function client(name: string) {
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport: harTransport(har(name)),
    resolve: tableResolver(),
    hostPolicy: { maxConcurrent: 2, minIntervalMs: 0 },
  });
  return discoveryClient(rt.fetcher, 'api', rt.robots);
}

/** Every listed posting of a board, with the old inline result next to the queued one. */
async function both(connector: SourceConnector, name: string, slug: string) {
  const c = client(name);
  const b = board(connector.ats, slug);
  const listed = await connector.list(b, c);
  const detail = connector.detail;
  if (detail === undefined || connector.fetchDetail === undefined) throw new Error('no detail');
  const out = [];
  for (const posting of listed.postings) {
    const ref = detail.ref(posting, b);
    // The ref survives the queue: plain JSON, and it parses again on the way out.
    const stored = DetailRefSchema.parse(JSON.parse(JSON.stringify(ref)));
    const full = await connector.fetchDetail(posting, c);
    out.push({
      posting,
      ref,
      queued: await detail.fetch(stored, c),
      inline: connector.normalize(full, b),
      inlineForm: connector.formDetail?.(full) ?? null,
      // The inline path returns the list posting itself on a 404.
      inlineGone: full === posting,
    });
  }
  return out;
}

describe('the detail call by ref (T-821 D7)', () => {
  it('only Greenhouse and SmartRecruiters have a detail, and each says what it adds', () => {
    const withDetail = boardConnectors()
      .sources()
      .map((s) => s.key)
      .filter((key) =>
        [greenhouseConnector, smartrecruitersConnector].some((c) => c.source.key === key),
      );
    expect(withDetail).toHaveLength(2);
    expect(greenhouseConnector.detail?.adds).toEqual(['pay', 'form']);
    expect(smartrecruitersConnector.detail?.adds).toEqual(['text']);
  });

  it('Greenhouse: pay and the form come from the detail answer alone, as the inline path read them', async () => {
    const rows = await both(greenhouseConnector, 'greenhouse', 'acme');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.some((r) => r.queued === 'gone')).toBe(true);
    for (const r of rows) {
      expect(r.ref).toEqual({ v: 1, slug: 'acme', id: r.posting.externalId });
      expect(r.queued === 'gone').toBe(r.inlineGone);
      if (r.queued === 'gone') continue;
      expect(Object.keys(r.queued).sort()).toEqual(['form', 'pay']);
      expect(r.queued.pay).toEqual({
        ...(r.inline.compMin === undefined ? {} : { min: r.inline.compMin }),
        ...(r.inline.compMax === undefined ? {} : { max: r.inline.compMax }),
        ...(r.inline.compCurrency === undefined ? {} : { currency: r.inline.compCurrency }),
      });
      expect(r.queued.form).toEqual(r.inlineForm);
    }
    const paid = rows.find((r) => r.queued !== 'gone' && r.queued.pay?.min !== undefined);
    expect(paid?.queued).toMatchObject({ pay: { min: 150000, max: 210000, currency: 'USD' } });
  });

  it('SmartRecruiters: the text comes from the detail answer alone, as the inline path read it', async () => {
    const rows = await both(smartrecruitersConnector, 'smartrecruiters', 'acme');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.some((r) => r.queued === 'gone')).toBe(true);
    for (const r of rows) {
      expect(r.ref).toEqual({ v: 1, slug: 'acme', id: r.posting.externalId });
      expect(r.queued === 'gone').toBe(r.inlineGone);
      if (r.queued === 'gone') continue;
      expect(Object.keys(r.queued)).toEqual(['text']);
      expect(r.queued.text?.description).toBe(r.inline.descriptionText);
    }
    expect(rows.some((r) => r.queued !== 'gone' && r.queued.text?.description !== undefined)).toBe(
      true,
    );
  });

  it('a ref is ids only: anything else, or a slug that could change the path, is refused', async () => {
    expect(() =>
      DetailRefSchema.parse({ v: 1, slug: 'acme', id: '1', url: 'https://x' }),
    ).toThrow();
    expect(() => DetailRefSchema.parse({ v: 2, slug: 'acme', id: '1' })).toThrow();
    const c = client('greenhouse');
    await expect(
      greenhouseConnector.detail?.fetch({ v: 1, slug: '../v1/other', id: '1' }, c),
    ).rejects.toThrow();
    await expect(
      smartrecruitersConnector.detail?.fetch({ v: 1, slug: 'a/b', id: '1' }, c),
    ).rejects.toThrow();
  });
});
