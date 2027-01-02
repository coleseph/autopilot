/**
 * T-830 AC 4: Lever boards on the EU instance are read from api.eu.lever.co and budgeted apart from
 * api.lever.co. The EU address is the board's stored address; nothing is fetched here.
 */
import { describe, expect, it } from 'vitest';
import type { BoardRef } from '../../core/connector.js';
import { budgetFor, hostClass } from '../../core/crawl-policy.js';
import { hostKeyOf } from '../../core/lanes.js';
import { boardFromUrl } from '../../registry/boards.js';
import { boardSourceKey, sourceOf } from '../../registry/identity.js';
import { leverConnector, leverHosts } from '../lever.js';

const board = (url: string | null): BoardRef => ({
  id: '00000000-0000-4000-8000-000000000001',
  ats: 'lever',
  slug: 'acme',
  url,
  etag: null,
});

function client(urls: string[]) {
  return {
    fetch: (req: { url: string }) => {
      urls.push(req.url);
      return Promise.resolve({
        status: 200,
        url: req.url,
        notModified: false,
        headers: { 'content-type': 'application/json' },
        body: Buffer.from('[]'),
        redirects: [],
      });
    },
  };
}

describe('Lever EU (T-830 AC 4)', () => {
  it('T-830 AC 4: a board stored on an EU address is listed from the EU API host, others from the US one', async () => {
    const urls: string[] = [];
    await leverConnector.list(board('https://jobs.eu.lever.co/acme'), client(urls));
    await leverConnector.list(board('https://jobs.lever.co/acme'), client(urls));
    await leverConnector.list(board(null), client(urls));
    expect(urls).toEqual([
      'https://api.eu.lever.co/v0/postings/acme?mode=json',
      'https://api.lever.co/v0/postings/acme?mode=json',
      'https://api.lever.co/v0/postings/acme?mode=json',
    ]);
    expect(leverHosts(board('https://api.eu.lever.co.evil.example/x')).api).toBe('api.lever.co');
    expect(
      leverConnector.postingUrl?.(
        { externalId: 'p1', url: '', payload: {} },
        board('https://jobs.eu.lever.co/acme'),
      ),
    ).toBe('https://jobs.eu.lever.co/acme/p1');
  });

  it('T-830 AC 4: the EU host is its own host key and ats_api budget, not the US one', () => {
    const eu = hostKeyOf({ ats: 'lever', slug: 'acme', url: 'https://jobs.eu.lever.co/acme' });
    const us = hostKeyOf({ ats: 'lever', slug: 'acme', url: 'https://jobs.lever.co/acme' });
    expect(eu).toBe('api.eu.lever.co');
    expect(us).toBe('api.lever.co');
    expect(hostClass(eu)).toBe('ats_api');
    expect(budgetFor(eu)).toEqual(budgetFor(us));
    expect(
      hostKeyOf({ ats: 'lever', slug: 'acme', url: 'https://jobs.eu.lever.co.evil.example/' }),
    ).toBe('api.lever.co');
  });

  it('T-830 AC 4: the same slug on the EU instance is another source with an EU address', () => {
    const eu = sourceOf('https://jobs.eu.lever.co/Acme');
    expect(eu).toMatchObject({
      kind: 'ats',
      key: 'ats:lever:eu:acme',
      region: 'eu',
      url: 'https://jobs.eu.lever.co/acme',
    });
    expect(sourceOf('https://jobs.lever.co/Acme')?.key).toBe('ats:lever:acme');
    expect(boardFromUrl('https://jobs.eu.lever.co/acme/123')?.boardUrl).toBe(
      'https://jobs.eu.lever.co/acme',
    );
    expect(
      boardSourceKey({ ats: 'lever', slug: 'Acme', url: 'https://jobs.eu.lever.co/acme' }),
    ).toBe('ats:lever:eu:acme');
    expect(boardSourceKey({ ats: 'lever', slug: 'Acme', url: null })).toBe('ats:lever:acme');
  });
});
