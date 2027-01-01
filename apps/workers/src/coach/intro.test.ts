/** T-846 part 2: the introduction builder with a scripted gateway (no database). */
import type { Gateway } from '@autopilot/llm-gateway';
import { describe, expect, it, vi } from 'vitest';
import { screenOwnWords } from '@autopilot/core';
import { draftIntro, targetWordsFor } from './intro.js';
import type { IntroInputs } from '@autopilot/db';

const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const ITEM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const inputs: IntroInputs = {
  roles: [
    {
      id: ITEM,
      title: 'Backend Engineer',
      employer: 'Acme',
      startDate: '2020-01-01',
      endDate: null,
      isCurrent: true,
      kind: 'role' as const,
    },
  ],
  facts: [
    { id: F1, itemId: ITEM, text: 'Built the payments retry queue at Acme', kind: 'role' as const },
    {
      id: F2,
      itemId: ITEM,
      text: 'Wrote the incident runbook for the on-call rotation',
      kind: 'role' as const,
    },
  ],
  voice: { styleFeatures: null, bannedPhrases: [] },
  posting: null,
};

const TEN = 'I built the payments retry queue at Acme and kept it';
/** Pieces of ten words each, so `n` pieces are `10 n` spoken words. */
const answer = (n: number) => Array.from({ length: n }, () => piece(TEN));

function gatewayOf(...outputs: unknown[]): { gateway: Gateway; run: ReturnType<typeof vi.fn> } {
  const run = vi.fn();
  for (const o of outputs) run.mockResolvedValueOnce({ output: o });
  return { gateway: { run }, run };
}

const piece = (text: string, factIds: string[] = [F1], own = false) => ({ text, factIds, own });

describe('targetWordsFor', () => {
  it('is 150 words a minute', () => {
    expect(targetWordsFor('intro_30')).toBe(75);
    expect(targetWordsFor('intro_90')).toBe(225);
  });
});

describe('screenOwnWords', () => {
  it('passes clean words and refuses all when one is not clean', () => {
    expect(screenOwnWords(['I want more ownership of what I build.'])).toEqual([
      'I want more ownership of what I build.',
    ]);
    expect(screenOwnWords(['Call me on 415-555-0199 about it'])).toBeNull();
  });
});

describe('draftIntro', () => {
  it('keeps a cited answer whose spoken length is within 15% of the target', async () => {
    const { gateway, run } = gatewayOf({ pieces: answer(7), declined: null });
    const out = await draftIntro(gateway, 'u', 'intro_30', inputs, []);
    expect(out.status).toBe('ready');
    if (out.status === 'refused') throw new Error('refused');
    expect(out.intro.seconds).toBeGreaterThanOrEqual(26);
    expect(out.intro.seconds).toBeLessThanOrEqual(34);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('retries once, with codes and direction only, when the answer runs long', async () => {
    const { gateway, run } = gatewayOf(
      { pieces: answer(12), declined: null },
      { pieces: answer(7), declined: null },
    );
    const out = await draftIntro(gateway, 'u', 'intro_30', inputs, []);
    expect(out.status).toBe('ready');
    const second = run.mock.calls[1]?.[2] as { retry: { direction: string } };
    expect(second.retry.direction).toBe('shorter');
    expect(JSON.stringify(second.retry)).not.toContain('payments');
  });

  it('returns off_length when the retry still misses, so the person can edit', async () => {
    const { gateway } = gatewayOf(
      { pieces: answer(12), declined: null },
      { pieces: answer(12), declined: null },
    );
    const out = await draftIntro(gateway, 'u', 'intro_30', inputs, []);
    expect(out.status).toBe('off_length');
  });

  it('never keeps a reason the person did not give for a gap', async () => {
    const { gateway } = gatewayOf(
      {
        pieces: [piece('I left because I was laid off and then I built the payments retry queue.')],
        declined: null,
      },
      { pieces: [piece('I was laid off.')], declined: null },
    );
    const out = await draftIntro(gateway, 'u', 'gap', inputs, ['I took a year out to travel.']);
    expect(out.status).toBe('refused');
  });

  it('keeps the person’s own words only when they are what was typed', async () => {
    const typed = 'I took a year out to care for a relative.';
    const good = await draftIntro(
      gatewayOf({
        pieces: [piece(typed, [], true), ...answer(6)],
        declined: null,
      }).gateway,
      'u',
      'gap',
      inputs,
      [typed],
    );
    if (good.status === 'refused') throw new Error('refused');
    expect(good.intro.pieces[0]?.own).toBe(true);
    const bad = await draftIntro(
      gatewayOf(
        { pieces: [piece('I took a year out for my health.', [], true)], declined: null },
        { pieces: [piece('I took a year out for my health.', [], true)], declined: null },
      ).gateway,
      'u',
      'gap',
      inputs,
      [typed],
    );
    expect(bad.status).toBe('refused');
  });

  it('asks for the person’s words before any model call when a reason kind has none', async () => {
    const { gateway, run } = gatewayOf();
    const out = await draftIntro(gateway, 'u', 'why_leaving', inputs, []);
    expect(out).toEqual({ status: 'refused', reason: 'needs_own_words' });
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses without facts and drops a claim naming a fact it does not cite', async () => {
    const none = await draftIntro(
      gatewayOf().gateway,
      'u',
      'intro_30',
      { ...inputs, facts: [] },
      [],
    );
    expect(none).toEqual({ status: 'refused', reason: 'no_facts' });
    const { gateway } = gatewayOf(
      { pieces: [piece('I led a team of 40 engineers at Acme.')], declined: null },
      { pieces: [piece('I led a team of 40 engineers at Acme.')], declined: null },
    );
    expect((await draftIntro(gateway, 'u', 'intro_30', inputs, [])).status).toBe('refused');
  });
});
