/**
 * T-846 introduction service, unit level: the closed refusals and their fixed words, with the
 * database layer mocked. The real transactions are in intro-answers.int.test.ts.
 */
import { originIt } from '@autopilot/observability/testing';
import { beforeEach, describe, expect, it as vitestIt, vi } from 'vitest';

const it = originIt(vitestIt);

const db = vi.hoisted(() => ({
  createIntroRequest: vi.fn(),
  deleteIntroVersion: vi.fn(),
  dismissIntroRequest: vi.fn(),
  enqueueIntroAnswer: vi.fn(),
  introVersionOwned: vi.fn(),
  listIntroRequests: vi.fn(),
  listIntroVersions: vi.fn(),
  saveIntroEdit: vi.fn(),
  auditIntroAction: vi.fn(),
}));

vi.mock('@autopilot/db', () => {
  class IntroSaveError extends Error {
    constructor(readonly reason: string) {
      super(reason);
    }
  }
  return { ...db, IntroSaveError, INTRO_VERSIONS_PER_PROFILE: 20 };
});

import { AppError } from '@autopilot/contracts';
import { createIntroAnswersService, WORDS_REFUSED } from './service';

const { IntroSaveError } = (await import('@autopilot/db')) as unknown as {
  IntroSaveError: new (r: string) => Error;
};
const tx = {} as never;
const svc = createIntroAnswersService();
const U = 'u1';
const version = {
  id: 'v1',
  kind: 'intro_30',
  profileKey: 'default',
  pieces: [{ text: 'Mine.', own: true }],
  spokenText: 'Mine.',
  seconds: 1,
  edited: true,
  createdAt: '2027-01-01T00:00:00.000Z',
};
const request = {
  id: 'r1',
  kind: 'gap',
  profileKey: 'default',
  status: 'refused',
  refusal: 'needs_own_words',
  versionId: null,
  createdAt: '2027-01-01T00:00:00.000Z',
};

beforeEach(() => {
  vi.clearAllMocks();
});

const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'none';
  } catch (e) {
    return e instanceof AppError ? `${e.code}:${e.message}` : 'other';
  }
};

describe('introduction service', () => {
  it('lists versions and requests, and owns() asks the database', async () => {
    db.listIntroVersions.mockResolvedValue([version]);
    db.listIntroRequests.mockResolvedValue([request, { ...request, refusal: 'something_new' }]);
    db.introVersionOwned.mockResolvedValue(true);
    const view = await svc.list(tx, U);
    expect(view.versions[0]?.text).toBe('Mine.');
    expect(view.requests.map((r) => r.refusal)).toEqual(['needs_own_words', null]);
    expect(await svc.owns(tx, U, 'v1')).toBe(true);
  });

  it('refuses words the screen cuts with one fixed sentence, and stores nothing', async () => {
    const out = await code(
      svc.request(tx, U, {
        kind: 'gap',
        profileKey: 'default',
        ownWords: ['I was out of work because of my depression.'],
      }),
    );
    expect(out).toBe(`invalid_request:${WORDS_REFUSED}`);
    expect(db.createIntroRequest).not.toHaveBeenCalled();
  });

  it('says to wait when three drafts are already open, and queues one row otherwise', async () => {
    db.createIntroRequest.mockResolvedValueOnce(null);
    expect(
      await code(svc.request(tx, U, { kind: 'intro_30', profileKey: 'p', ownWords: [] })),
    ).toContain('rate_limited');
    db.createIntroRequest.mockResolvedValueOnce({ ...request, status: 'queued', refusal: null });
    const r = await svc.request(tx, U, {
      kind: 'intro_30',
      profileKey: 'p',
      jobId: 'j1',
      ownWords: ['I like building things.'],
    });
    expect(r.status).toBe('queued');
    expect(db.enqueueIntroAnswer).toHaveBeenCalledTimes(1);
    expect(db.auditIntroAction).toHaveBeenCalledWith(
      tx,
      U,
      'intro.requested',
      'intro_request',
      'r1',
      expect.any(String),
    );
  });

  it('edits into a new version, and maps every save refusal to a fixed error', async () => {
    db.saveIntroEdit.mockResolvedValueOnce(version);
    expect((await svc.edit(tx, U, 'v1', 'Mine.')).edited).toBe(true);
    db.saveIntroEdit.mockRejectedValueOnce(new IntroSaveError('full'));
    expect(await code(svc.edit(tx, U, 'v1', 'x'))).toContain(
      'conflict:A profile keeps 20 versions',
    );
    db.saveIntroEdit.mockRejectedValueOnce(new IntroSaveError('invalid'));
    expect(await code(svc.edit(tx, U, 'v1', 'x'))).toBe('invalid_request:That cannot be saved');
    db.saveIntroEdit.mockRejectedValueOnce(new Error('boom'));
    expect(await code(svc.edit(tx, U, 'v1', 'x'))).toBe('other');
    db.saveIntroEdit.mockResolvedValueOnce(null);
    expect(await code(svc.edit(tx, U, 'gone', 'x'))).toBe('not_found:Not found');
    db.saveIntroEdit.mockClear();
    expect(await code(svc.edit(tx, U, 'v1', 'I left because of my depression.'))).toBe(
      `invalid_request:${WORDS_REFUSED}`,
    );
    expect(db.saveIntroEdit).not.toHaveBeenCalled();
  });

  it('deletes with an audit row, and a missing version is not found', async () => {
    db.deleteIntroVersion.mockResolvedValueOnce(true);
    await svc.delete(tx, U, 'v1');
    expect(db.auditIntroAction).toHaveBeenCalledWith(
      tx,
      U,
      'intro.deleted',
      'intro_version',
      'v1',
      expect.any(String),
    );
    db.deleteIntroVersion.mockResolvedValueOnce(false);
    expect(await code(svc.delete(tx, U, 'gone'))).toBe('not_found:Not found');
  });

  it('dismisses a finished request and audits it, and says not found when there was none', async () => {
    db.dismissIntroRequest.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await svc.dismiss(tx, U, 'r1');
    expect(db.auditIntroAction).toHaveBeenCalledWith(
      expect.anything(),
      U,
      'intro.dismissed',
      'intro_request',
      'r1',
      expect.any(String),
    );
    expect(await code(svc.dismiss(tx, U, 'r1'))).toBe('not_found:Not found');
  });
});
