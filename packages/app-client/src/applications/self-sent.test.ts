import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { ID, setup } from '../testing/section-setup.js';
import {
  SELF_SENT_TEXT,
  canMarkSent,
  canUndoMarkSent,
  markSent,
  selfSentRefusalText,
  undoMarkSent,
} from './self-sent.js';
import { APPLICATION_STATES } from '@autopilot/contracts';

describe('I sent it myself through a Call (T-1021)', () => {
  it('T-1021 AC 1: is offered from the five states and never from a send under way', () => {
    const offered = APPLICATION_STATES.filter((state) => canMarkSent({ state }));
    expect([...offered].sort()).toEqual([
      'approved',
      'auto_ready',
      'awaiting_review',
      'manual_prep',
      'needs_you',
    ]);
    expect(canMarkSent({ state: 'submitting' })).toBe(false);
  });

  it('T-1021 AC 6: Undo shows only for a submitted application you last acted on', () => {
    const you = [{ at: 'a', label: 'Moved to submitted', actor: 'you' as const }];
    const sys = [{ at: 'a', label: 'Moved to submitted', actor: 'system' as const }];
    expect(canUndoMarkSent({ state: 'submitted', timeline: you })).toBe(true);
    expect(canUndoMarkSent({ state: 'submitted', timeline: sys })).toBe(false);
    expect(canUndoMarkSent({ state: 'approved', timeline: you })).toBe(false);
  });

  it('T-1021 AC 1: posts to the mark route and to the undo route', async () => {
    const { api, call } = setup();
    expect(await markSent(call, ID)).toEqual({ ok: true, value: { ok: true } });
    expect(await undoMarkSent(call, ID)).toEqual({ ok: true, value: { ok: true } });
    expect(api.seen).toEqual([
      `POST /v1/applications/${ID}/mark-sent`,
      `POST /v1/applications/${ID}/undo-submit`,
    ]);
  });

  it('T-1021 AC 4: a refusal comes back as words, a failure stays the failure', async () => {
    const refuse =
      (detail: string): Call =>
      async (fn) => ({
        ok: true,
        value: await fn({
          baseUrl: 'https://api.test',
          fetch: (() =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  error: {
                    code: 'conflict',
                    message: 'x',
                    traceId: 't',
                    details: [{ path: 'state', code: detail, message: 'x' }],
                  },
                }),
                { status: 409, headers: { 'content-type': 'application/json' } },
              ),
            )) as unknown as typeof fetch,
        }),
      });
    for (const [code, kind] of [
      ['workflow_waiting', 'workflow_waiting'],
      ['no_draft', 'no_draft'],
      ['submitting', 'state'],
    ] as const) {
      const out = await markSent(refuse(code), ID);
      expect(out).toEqual({ ok: true, value: { ok: false, kind } });
    }
    expect(selfSentRefusalText({ ok: false, kind: 'workflow_waiting' })).toBe(
      SELF_SENT_TEXT.waiting,
    );
    expect(selfSentRefusalText({ ok: true })).toBeNull();
  });
});
