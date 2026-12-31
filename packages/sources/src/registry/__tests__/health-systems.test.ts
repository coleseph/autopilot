/** T-829: every hiring system has a probe, and only a 404, a 410 or a missing company host counts as gone. */
import { describe, expect, it } from 'vitest';
import { isBoardNotFound } from '../../core/scheduler.js';
import { FetchPolicyError } from '../../core/net-policy.js';
import type { Fetcher } from '../../core/fetcher.js';
import { probeBoard, probeUrl } from '../health.js';

const answer =
  (status: number): Fetcher =>
  () =>
    Promise.resolve({ status, headers: {}, body: '', etag: undefined } as never);

describe('T-829 probes for every hiring system', () => {
  it('T-829 AC 1: all six connectors have a probe address, and a slug a connector would refuse has none', () => {
    for (const ats of ['greenhouse', 'lever', 'ashby', 'recruitee', 'smartrecruiters', 'workable'])
      expect(probeUrl(ats, 'acme'), ats).toMatch(/^https:\/\//);
    expect(probeUrl('recruitee', 'acme')).toBe('https://acme.recruitee.com/api/offers/');
    expect(probeUrl('workable', 'acme')).toBe(
      'https://apply.workable.com/api/v1/widget/accounts/acme',
    );
    expect(probeUrl('recruitee', 'a/b')).toBeUndefined();
    expect(probeUrl('workable', '../x')).toBeUndefined();
    expect(probeUrl('jsonld', 'example.com')).toBeUndefined();
  });

  it('T-829 AC 4: a 404 or 410 is gone; a refusal, 5xx, timeout or DNS failure is only an error', async () => {
    const board = { ats: 'workable', slug: 'acme' };
    expect(await probeBoard(answer(404), board)).toEqual({ kind: 'gone' });
    expect(await probeBoard(answer(410), board)).toEqual({ kind: 'gone' });
    for (const status of [403, 429, 500, 503])
      expect((await probeBoard(answer(status), board)).kind, String(status)).toBe('error');
    const dns: Fetcher = () => Promise.reject(new FetchPolicyError('dns_no_answer', 'no answer'));
    expect((await probeBoard(dns, board)).kind).toBe('error');
    const timeout: Fetcher = () => Promise.reject(new FetchPolicyError('timeout', 'slow'));
    expect((await probeBoard(timeout, { ats: 'recruitee', slug: 'acme' })).kind).toBe('error');
  });

  it('T-829 AC 2: a Recruitee company with no host is gone, as an unknown account is a 404 elsewhere', async () => {
    const dns: Fetcher = () => Promise.reject(new FetchPolicyError('dns_no_answer', 'no answer'));
    expect(await probeBoard(dns, { ats: 'recruitee', slug: 'acme' })).toEqual({ kind: 'gone' });
    const lookup: Fetcher = () =>
      Promise.reject(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    expect(await probeBoard(lookup, { ats: 'recruitee', slug: 'acme' })).toEqual({ kind: 'gone' });
    // A temporary DNS failure, or the same on another system, is never gone.
    const again: Fetcher = () =>
      Promise.reject(Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }));
    expect((await probeBoard(again, { ats: 'recruitee', slug: 'acme' })).kind).toBe('error');
    expect((await probeBoard(lookup, { ats: 'workable', slug: 'acme' })).kind).toBe('error');
  });

  it('T-829 AC 2: the crawl counts the same three stored errors as gone, and nothing else', () => {
    for (const e of [
      'ConnectorError:http_404',
      'ConnectorError:http_410',
      'ConnectorError:unknown_company',
    ])
      expect(isBoardNotFound(e), e).toBe(true);
    for (const e of [
      'ConnectorError:http_403',
      'ConnectorError:http_500',
      'FetchPolicyError:timeout',
      'FetchPolicyError:dns_no_answer',
      'ConnectorError:shape_changed',
      'Error',
    ])
      expect(isBoardNotFound(e), e).toBe(false);
  });
});
