import { ApiError, type ReadyListView } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { AuthedApi } from './api.js';
import { ExtensionOutdatedError } from './api.js';
import { createReadyController } from './ready.js';
import { NotPairedError } from './tokens.js';

const A = '0190a0b0-0000-7000-8000-00000000b001';
const B = '0190a0b0-0000-7000-8000-00000000b002';
const C = '0190a0b0-0000-7000-8000-00000000b003';

const items: ReadyListView['items'] = [
  {
    applicationId: A,
    title: 'Backend Engineer',
    company: 'Acme',
    applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
    ats: 'greenhouse',
    approvedAt: '2026-12-23T10:00:00.000Z',
  },
  {
    applicationId: B,
    title: 'T'.repeat(500),
    company: 'Elsewhere',
    applyUrl: 'https://jobs.example.test/1',
    ats: null,
    approvedAt: '2026-12-23T11:00:00.000Z',
  },
  {
    applicationId: C,
    title: 'Loopback',
    company: 'Fixture',
    applyUrl: 'http://127.0.0.1:4010/greenhouse/acme/jobs/1',
    ats: 'greenhouse',
    approvedAt: '2026-12-23T12:00:00.000Z',
  },
];

const apiOf = (result: () => Promise<ReadyListView>): AuthedApi => ({
  call: (() => result()) as unknown as AuthedApi['call'],
});

function setup(target: 'prod' | 'test' = 'prod', result = () => Promise.resolve({ items })) {
  const opened: string[] = [];
  const ready = createReadyController({
    api: apiOf(result),
    target,
    openTab: (url) => {
      opened.push(url);
      return Promise.resolve();
    },
  });
  return { ready, opened };
}

describe('side panel ready list (T-732 part 3)', () => {
  it('hands the panel names and an openable flag, never a URL', async () => {
    const { ready } = setup();
    const reply = await ready.list();
    expect(reply).toEqual({
      items: [
        { applicationId: A, title: 'Backend Engineer', company: 'Acme', openable: true },
        { applicationId: B, title: 'T'.repeat(200), company: 'Elsewhere', openable: false },
        // A loopback fixture is never openable in a prod build.
        { applicationId: C, title: 'Loopback', company: 'Fixture', openable: false },
      ],
    });
    expect(JSON.stringify(reply)).not.toContain('http');
  });

  it('opens only a supported posting for this build, looked up by id', async () => {
    const { ready, opened } = setup();
    expect(await ready.open(A)).toEqual({ opened: true });
    expect(await ready.open(B)).toEqual({ opened: false, error: 'unsupported' });
    expect(await ready.open(C)).toEqual({ opened: false, error: 'unsupported' });
    expect(await ready.open('0190a0b0-0000-7000-8000-00000000ffff')).toEqual({
      opened: false,
      error: 'not_ready',
    });
    expect(opened).toEqual(['https://boards.greenhouse.io/acme/jobs/1']);
  });

  it('a test build may open the loopback fixture', async () => {
    const { ready, opened } = setup('test');
    expect(await ready.open(C)).toEqual({ opened: true });
    expect(opened).toEqual(['http://127.0.0.1:4010/greenhouse/acme/jobs/1']);
  });

  it.each([
    ['not_paired', new NotPairedError()],
    ['outdated', new ExtensionOutdatedError()],
    ['failed', new ApiError(500, { error: { code: 'internal', message: 'x', traceId: 't' } })],
  ] as const)('maps a failed read to %s and opens nothing', async (error, err) => {
    const { ready, opened } = setup('prod', () => Promise.reject(err));
    expect(await ready.list()).toEqual({ error });
    expect(await ready.open(A)).toEqual({ opened: false, error });
    expect(opened).toEqual([]);
  });
});
