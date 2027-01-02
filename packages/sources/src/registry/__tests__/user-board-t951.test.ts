/** T-951 AC 3 and 4: a page a user adds is refused when it is private or forbidden, and joins the crawl only with a job. */
import { describe, expect, it } from 'vitest';
import { fakeTransport, tableResolver, UA } from '../../core/__tests__/fakes.js';
import { createDiscoveryRuntime } from '../../core/runtime.js';
import { discoveryConnectors } from '../../aggregators/registry.js';
import type { BoardInput, RegistryStore } from '../types.js';
import { addUserBoard, type BoardJobCheck } from '../user-board.js';

class MemoryStore implements RegistryStore {
  readonly boards: BoardInput[] = [];
  upsertBoards(inputs: readonly BoardInput[]) {
    this.boards.push(...inputs);
    return Promise.resolve({ created: inputs.length, existing: 0 });
  }
  countAddedBy() {
    return Promise.resolve(0);
  }
  addUserBoard(input: { ats: string; slug: string; url?: string | undefined }) {
    this.boards.push({ company: input.slug, discoveredVia: 'directory', ...input } as BoardInput);
    return Promise.resolve({ created: true, confirmed: false });
  }
}

const LD = '<script type="application/ld+json">{"@type":"JobPosting","title":"x"}</script>';

function runtime() {
  const transport = fakeTransport((req) =>
    req.url.pathname === '/robots.txt'
      ? { status: 404, body: '' }
      : { status: 200, headers: { 'content-type': 'text/html' }, body: `<html>${LD}</html>` },
  );
  const rt = createDiscoveryRuntime({
    userAgent: UA,
    transport,
    resolve: tableResolver({
      'internal.example': ['10.0.0.5'],
      'metadata.example': ['169.254.169.254'],
      'loop.example': ['127.0.0.1'],
      'mixed.example': ['93.184.216.34', '192.168.1.9'],
    }),
    hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
  });
  return { rt, transport };
}

const input = (url: string) => ({ userId: 'u1', url });

describe('a page a user adds is refused when it is private or forbidden (T-951)', () => {
  it('T-951 AC 3: private and loopback addresses, by name or by number, are refused and never requested', async () => {
    const { rt, transport } = runtime();
    const store = new MemoryStore();
    for (const url of [
      'https://internal.example/jobs',
      'https://metadata.example/latest',
      'https://loop.example/careers',
      'https://mixed.example/careers',
      'https://127.0.0.1/careers',
      'https://10.1.2.3/careers',
      'https://[::1]/careers',
      'https://169.254.169.254/latest/meta-data',
      'http://acme.example/careers',
    ]) {
      const r = await addUserBoard({ ...rt, store }, input(url));
      expect(r.status).toBe('rejected');
    }
    expect(store.boards).toEqual([]);
    // Nothing was fetched from a refused address: the only requests the stack made are robots.txt
    // for hosts that resolved to a public address (none here).
    expect(transport.requests.filter((r) => r.url.pathname !== '/robots.txt')).toEqual([]);
  });

  it('T-951 AC 3: LinkedIn, Indeed and Glassdoor are refused without a request', async () => {
    const { rt, transport } = runtime();
    const store = new MemoryStore();
    for (const url of [
      'https://www.linkedin.com/company/acme/jobs',
      'https://www.indeed.com/cmp/Acme/jobs',
      'https://www.glassdoor.com/Jobs/acme-jobs.htm',
    ]) {
      expect(await addUserBoard({ ...rt, store }, input(url))).toEqual({
        status: 'rejected',
        reason: 'aggregator',
      });
    }
    expect(transport.requests).toEqual([]);
    expect(store.boards).toEqual([]);
  });

  it('T-951 AC 4: a board with no jobs is reported and is not stored; one with a job joins', async () => {
    const { rt } = runtime();
    const store = new MemoryStore();
    const none = await addUserBoard(
      { ...rt, store, hasJobs: () => Promise.resolve('none') },
      input('https://boards.greenhouse.io/empty-co'),
    );
    expect(none).toEqual({ status: 'rejected', reason: 'no_jobs' });
    const down = await addUserBoard(
      { ...rt, store, hasJobs: () => Promise.resolve('unreachable') },
      input('https://boards.greenhouse.io/down-co'),
    );
    expect(down).toEqual({ status: 'rejected', reason: 'unreachable' });
    expect(store.boards).toEqual([]);
    const ok = await addUserBoard(
      { ...rt, store, hasJobs: () => Promise.resolve('jobs') },
      input('https://boards.greenhouse.io/busy-co'),
    );
    expect(ok).toMatchObject({ status: 'added', ats: 'greenhouse', slug: 'busy-co' });
    expect(store.boards.map((b) => b.slug)).toEqual(['busy-co']);
  });
});

describe('a board an operator retired is not added again (T-828 D7)', () => {
  it('T-828 D7: the request is refused with the closed code the page already has', async () => {
    const { rt } = runtime();
    const store = new MemoryStore();
    store.addUserBoard = () => Promise.resolve({ created: false, confirmed: false, retired: true });
    const r = await addUserBoard({ ...rt, store }, input('https://boards.greenhouse.io/gone-co'));
    expect(r).toEqual({ status: 'rejected', reason: 'unsupported' });
  });
});

describe('what a user adds cannot lead the crawler to a forbidden site or to nothing (T-951)', () => {
  it('T-951 AC 3: a page that redirects to LinkedIn, Indeed or Glassdoor is refused and never followed', async () => {
    for (const target of [
      'https://www.linkedin.com/company/acme/jobs',
      'https://www.indeed.com/cmp/Acme/jobs',
      'https://www.glassdoor.com/Jobs/acme-jobs.htm',
    ]) {
      const transport = fakeTransport((req) =>
        req.url.pathname === '/robots.txt'
          ? { status: 404, body: '' }
          : { status: 302, headers: { location: target }, body: '' },
      );
      const rt = createDiscoveryRuntime({
        userAgent: UA,
        transport,
        resolve: tableResolver({}),
        hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
      });
      const store = new MemoryStore();
      expect(await addUserBoard({ ...rt, store }, input('https://acme.example/careers'))).toEqual({
        status: 'rejected',
        reason: 'aggregator',
      });
      expect(store.boards).toEqual([]);
      expect(transport.requests.map((r) => r.url.hostname)).not.toContain(new URL(target).hostname);
    }
  });

  it('T-951 AC 4: a page with only JobPosting markup is refused while no reader can read it', async () => {
    const { rt } = runtime();
    const store = new MemoryStore();
    const registry = discoveryConnectors();
    const hasJobs: BoardJobCheck = (board) =>
      Promise.resolve(registry.forAts(board.ats) === undefined ? 'unsupported' : 'jobs');
    expect(
      await addUserBoard({ ...rt, store, hasJobs }, input('https://acme.example/careers')),
    ).toEqual({ status: 'rejected', reason: 'unsupported' });
    expect(store.boards).toEqual([]);
  });
});
