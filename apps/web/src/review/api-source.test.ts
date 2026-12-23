import { ApiError } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { outcomeOf } from './api-source.js';

const refusal = (code: string, details: { path: string; code: string; span?: unknown }[]) =>
  new ApiError(409, { error: { code, message: 'x', details } } as never);

describe('outcomeOf (T-708 error mapping)', () => {
  it('maps a refused edit to its lines and spans, without text', () => {
    const out = outcomeOf(
      refusal('invalid_request', [
        { path: 'sections[0].bullets[0]', code: 'invented_number', span: { start: 3, end: 5 } },
      ]),
    );
    expect(out).toEqual({
      ok: false,
      kind: 'edit_refused',
      issues: [
        { path: 'sections[0].bullets[0]', code: 'invented_number', span: { start: 3, end: 5 } },
      ],
    });
  });

  it('maps each 409 code the screen acts on', () => {
    expect(
      outcomeOf(refusal('conflict', [{ path: 'draftVersion', code: 'draft_changed' }])),
    ).toEqual({ ok: false, kind: 'draft_changed' });
    expect(
      outcomeOf(refusal('conflict', [{ path: 'coverLetter', code: 'cover_template_pending' }])),
    ).toEqual({ ok: false, kind: 'cover_template_pending' });
    expect(
      outcomeOf(
        refusal('conflict', [
          { path: 'item-1', code: 'needs_you_open' },
          { path: 'sig_2', code: 'needs_you_open' },
        ]),
      ),
    ).toEqual({ ok: false, kind: 'needs_you_open', items: ['item-1', 'sig_2'] });
    expect(outcomeOf(refusal('conflict', [{ path: 'state', code: 'approved' }]))).toEqual({
      ok: false,
      kind: 'state',
    });
  });

  it('treats anything else as unavailable', () => {
    expect(outcomeOf(new Error('boom'))).toEqual({ ok: false, kind: 'unavailable' });
    expect(outcomeOf(refusal('internal', []))).toEqual({ ok: false, kind: 'unavailable' });
  });
});
