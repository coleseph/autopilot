import { describe, expect, it } from 'vitest';
import {
  statusOfReview,
  MESSAGES,
  choicesOfFill,
  readyOf,
  sendingOf,
  statusOfFill,
  statusOfOpen,
  statusOfPair,
  statusOfSave,
  statusOfStop,
  viewOfState,
} from './view.js';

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

  it('CO-8: a build the API retired shows the update message, paired or not', () => {
    const prefs = { autoFillOnOpen: true };
    expect(viewOfState({ paired: true, prefs, outdated: true })).toMatchObject({
      paired: true,
      outdated: true,
      status: MESSAGES.outdated,
    });
    expect(viewOfState({ paired: false, prefs, outdated: true })).toMatchObject({
      paired: false,
      outdated: true,
      status: MESSAGES.outdated,
    });
    // Not outdated: no flag on the view at all.
    expect(viewOfState({ paired: true, prefs, outdated: false })).not.toHaveProperty('outdated');
  });

  it('a fill start refused as outdated says so', () => {
    expect(statusOfFill({ ok: false, reason: 'outdated' })).toBe(MESSAGES.outdated);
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

describe('embedded forms in the panel (T-726)', () => {
  it.each([
    ['nested_frame', MESSAGES.nestedFrame],
    ['hidden_embedder', MESSAGES.hiddenEmbedder],
    ['insecure_embedder', MESSAGES.insecureEmbedder],
    ['blocked_embedder', MESSAGES.blockedEmbedder],
    ['adapter_in_adapter', MESSAGES.adapterInAdapter],
    ['frame_too_small', MESSAGES.frameTooSmall],
    ['not_visible', MESSAGES.notVisible],
  ])('shows a fixed message for the refusal %s', (reason, text) => {
    expect(statusOfFill({ ok: false, reason })).toBe(text);
  });

  it('an unknown reason shows the generic message, never its own text', () => {
    expect(statusOfFill({ ok: false, reason: '<b>hi</b>' })).toBe(MESSAGES.fillFailed);
  });

  it('lists the forms to pick from when there is more than one', () => {
    const reply = {
      ok: false,
      choose: [
        { frameId: 0, ats: 'top' },
        { frameId: 3, ats: 'greenhouse', host: 'careers.acme.com' },
      ],
    };
    expect(statusOfFill(reply)).toBe(MESSAGES.chooseForm);
    expect(choicesOfFill(reply)).toEqual([
      { frameId: 0, label: 'The application page itself' },
      { frameId: 3, label: 'Greenhouse form on careers.acme.com' },
    ]);
    expect(choicesOfFill({ ok: true })).toEqual([]);
    expect(choicesOfFill({ ok: false, choose: [{ frameId: 3, ats: 'greenhouse' }] })).toEqual([]);
  });
});

describe('ready list in the panel (T-732 part 3)', () => {
  const ID = '0190a0b0-0000-7000-8000-00000000b001';
  it('joins title and company and keeps the openable flag', () => {
    expect(
      readyOf({
        items: [{ applicationId: ID, title: 'Engineer', company: 'Acme', openable: true }],
      }),
    ).toEqual([{ applicationId: ID, label: 'Engineer, Acme', openable: true }]);
  });

  it('shows nothing for a malformed or failed reply', () => {
    expect(readyOf({ error: 'not_paired' })).toEqual([]);
    expect(
      readyOf({ items: [{ applicationId: 'x', title: 'a', company: 'b', openable: true }] }),
    ).toEqual([]);
    expect(readyOf(undefined)).toEqual([]);
  });

  it('maps open replies to fixed messages', () => {
    expect(statusOfOpen({ opened: true })).toBe(MESSAGES.openedJob);
    expect(statusOfOpen({ opened: false, error: 'unsupported' })).toBe(MESSAGES.openFromWeb);
    expect(statusOfOpen({ opened: false, error: 'not_ready' })).toBe(MESSAGES.openNotReady);
    expect(statusOfOpen({ opened: false, error: 'outdated' })).toBe(MESSAGES.outdated);
    expect(statusOfOpen({ opened: false, error: '<script>' })).toBe(MESSAGES.openFailed);
    expect(statusOfOpen('nonsense')).toBe(MESSAGES.openFailed);
  });
});

describe('statusOfReview (T-708)', () => {
  it('says the review page opened only on a well-formed ok', () => {
    expect(statusOfReview({ ok: true })).toBe(MESSAGES.reviewOpened);
    expect(statusOfReview({ error: 'not_ready' })).toBe(MESSAGES.reviewFailed);
    expect(statusOfReview({ ok: true, url: 'https://x' })).toBe(MESSAGES.reviewFailed);
    expect(statusOfReview(undefined)).toBe(MESSAGES.reviewFailed);
  });
});

describe('side panel send approval line (T-955 part 3)', () => {
  it('shows the Stop button only while sending is automatic', () => {
    expect(sendingOf({ sending: 'on' })).toEqual({ text: MESSAGES.sendingOn, canStop: true });
    // T-957: and says so while this browser is sending one.
    const now = sendingOf({ sending: 'on', now: true });
    expect(now).toEqual({ text: MESSAGES.sendingNow, canStop: true });
    expect(sendingOf({ sending: 'paused' })).toEqual({
      text: MESSAGES.sendingPaused,
      canStop: false,
    });
    expect(sendingOf({ sending: 'off' })).toEqual({ text: MESSAGES.sendingOff, canStop: false });
    const last = sendingOf({ sending: 'off', now: true });
    expect(last).toEqual({ text: MESSAGES.sendingLast, canStop: false });
  });

  it('shows a fixed message for an error or a malformed reply, never its own text', () => {
    for (const raw of [
      { error: 'failed' },
      { sending: 'maybe' },
      null,
      'on',
      { sending: 'on', x: 1 }.x,
    ]) {
      expect(sendingOf(raw)).toEqual({ text: MESSAGES.sendingUnknown, canStop: false });
    }
  });

  it('says what stopping did, and that a send already under way will finish', () => {
    expect(statusOfStop({ stopped: true, alreadySending: 0 })).toBe(MESSAGES.stopped);
    expect(statusOfStop({ stopped: true, alreadySending: 1 })).toBe(MESSAGES.stoppedWithSending);
    expect(statusOfStop({ stopped: false, error: 'nothing_active' })).toBe(MESSAGES.sendingOff);
    expect(statusOfStop({ stopped: false, error: 'failed' })).toBe(MESSAGES.stopFailed);
    expect(statusOfStop({ stopped: false, error: 'not_paired' })).toBe(MESSAGES.stopFailed);
    expect(statusOfStop('nope')).toBe(MESSAGES.stopFailed);
    expect(statusOfStop(undefined)).toBe(MESSAGES.stopFailed);
  });
});
