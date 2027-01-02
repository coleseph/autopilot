import { describe, expect, it } from 'vitest';
import {
  INTRO_KIND_LABEL,
  INTRO_NEEDS_WORDS,
  INTRO_TARGET_SECONDS,
  deleteIntroAnswer,
  dismissIntroRequest,
  editIntroAnswer,
  introRequestText,
  loadIntroAnswers,
  requestIntroAnswer,
  timerVerdict,
} from './index.js';
import { ID, setup } from '../testing/section-setup.js';

describe('Introduction answers through a Call (T-846)', () => {
  it('lists, requests, edits, deletes and dismisses', async () => {
    const { api, call } = setup();
    expect(await loadIntroAnswers(call)).toMatchObject({ ok: true });
    expect(
      await requestIntroAnswer(call, { kind: 'gap', profileKey: 'default', ownWords: ['x'] }),
    ).toMatchObject({ ok: true });
    expect(await editIntroAnswer(call, ID, 'My words.')).toMatchObject({ ok: true });
    expect(await deleteIntroAnswer(call, ID)).toEqual({ ok: true, value: true });
    expect(await dismissIntroRequest(call, ID)).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      'GET /v1/intro-answers',
      'POST /v1/intro-answers/requests',
      `POST /v1/intro-answers/${ID}/edit`,
      `DELETE /v1/intro-answers/${ID}`,
      `DELETE /v1/intro-answers/requests/${ID}`,
    ]);
  });
});

describe('words for the introduction screens', () => {
  const base = {
    id: ID,
    kind: 'gap' as const,
    profileKey: 'p',
    versionId: null,
    createdAt: '2027-01-01T00:00:00.000Z',
  };
  it('labels every kind and gives each a target', () => {
    for (const k of Object.keys(INTRO_KIND_LABEL))
      expect(INTRO_TARGET_SECONDS[k as keyof typeof INTRO_TARGET_SECONDS]).toBeGreaterThan(0);
    expect(INTRO_NEEDS_WORDS).toContain('gap');
    expect(INTRO_NEEDS_WORDS).not.toContain('intro_30');
  });
  it('says one fixed sentence per outcome, never naming the words', () => {
    const say = (status: 'queued' | 'ready' | 'off_length' | 'refused', refusal: string | null) =>
      introRequestText({ ...base, status, refusal } as never);
    expect(say('queued', null)).toContain('Writing');
    expect(say('ready', null)).toContain('ready');
    expect(say('off_length', null)).toContain('off the time');
    for (const r of [
      'needs_own_words',
      'words_not_clean',
      'no_facts',
      'over_budget',
      'save_full',
      'failed',
      null,
    ])
      expect(say('refused', r).length).toBeGreaterThan(10);
    expect(say('refused', 'words_not_clean')).not.toMatch(/health|depress|cut|remov/iu);
  });
  it('judges a spoken run within 15% as on time', () => {
    expect(timerVerdict(30, 30)).toBe('on_time');
    expect(timerVerdict(34, 30)).toBe('on_time');
    expect(timerVerdict(26, 30)).toBe('on_time');
    expect(timerVerdict(20, 30)).toBe('too_short');
    expect(timerVerdict(45, 30)).toBe('too_long');
  });
});
