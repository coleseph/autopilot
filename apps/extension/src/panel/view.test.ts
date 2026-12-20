import { describe, expect, it } from 'vitest';
import { MESSAGES, statusOfFill, statusOfPair, statusOfSave, viewOfState } from './view.js';

describe('side panel view (T-408 §4)', () => {
  it('shows connect when unpaired and the fill hint when paired', () => {
    expect(viewOfState({ paired: false, prefs: { autoFillOnOpen: false } })).toEqual({
      paired: false,
      pairing: 'never_paired',
      connectLabel: 'Connect',
      autoFillOnOpen: false,
      status: MESSAGES.unpaired,
    });
    expect(viewOfState({ paired: true, prefs: { autoFillOnOpen: true } })).toEqual({
      paired: true,
      pairing: 'paired',
      connectLabel: 'Connect',
      autoFillOnOpen: true,
      status: MESSAGES.ready,
    });
  });

  it('T-726: every not-paired state has one sentence and one primary button', () => {
    const prefs = { autoFillOnOpen: false };
    const v = (state: string, paired = false) => viewOfState({ paired, prefs, pairing: { state } });
    expect(v('never_paired')).toMatchObject({ status: MESSAGES.unpaired, connectLabel: 'Connect' });
    expect(v('session_ended')).toMatchObject({
      status: MESSAGES.sessionEnded,
      connectLabel: 'Reconnect',
    });
    expect(v('revoked')).toMatchObject({ status: MESSAGES.revoked, connectLabel: 'Reconnect' });
    // The tokens decide: a "paired" name without tokens, or a stale name with tokens, never mislead.
    expect(v('paired')).toMatchObject({ paired: false, pairing: 'never_paired' });
    expect(v('revoked', true)).toMatchObject({ paired: true, pairing: 'paired' });
  });

  it('a malformed or failed reply shows a fixed message and nothing from the reply', () => {
    for (const raw of [undefined, { error: 'rejected' }, { paired: 'yes' }, '<img onerror=x>']) {
      expect(viewOfState(raw)).toEqual({
        paired: false,
        pairing: 'never_paired',
        connectLabel: 'Connect',
        autoFillOnOpen: false,
        status: MESSAGES.failed,
      });
    }
    expect(statusOfSave({ saved: false, error: '<b>x</b>'.repeat(20) })).toBe(MESSAGES.saveFailed);
  });

  it('maps pairing, fill and save replies to fixed strings', () => {
    expect(statusOfPair({ ok: true })).toBe(MESSAGES.paired);
    expect(statusOfPair({ ok: false, reason: 'cancelled' })).toBe(MESSAGES.pairCancelled);
    expect(statusOfPair({ ok: false, reason: 'outdated' })).toBe(MESSAGES.outdated);
    expect(statusOfSave({ saved: false, error: 'outdated' })).toBe(MESSAGES.outdated);
    expect(statusOfPair({ ok: false, reason: 'state_mismatch' })).toBe(MESSAGES.pairFailed);
    expect(statusOfFill({ ok: true })).toBe(MESSAGES.fillStarted);
    expect(statusOfFill({ ok: false })).toBe(MESSAGES.fillFailed);
    expect(statusOfSave({ saved: true })).toBe(MESSAGES.saved);
    expect(statusOfSave({ saved: false, error: 'not_paired' })).toBe(MESSAGES.saveNotPaired);
    expect(statusOfSave({ saved: false, error: 'no_application' })).toBe(MESSAGES.saveNoPage);
  });

  it('every message is plain text', () => {
    for (const m of Object.values(MESSAGES)) expect(m).not.toMatch(/[<>&]/);
  });
});
