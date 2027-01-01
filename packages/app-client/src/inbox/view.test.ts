import { describe, expect, it } from 'vitest';
import {
  activitySentence,
  asMode,
  canConnect,
  canDisconnect,
  canUndo,
  isGoogleConsentUrl,
  isInboxNotice,
  type GmailActivity,
} from './index.js';

const act: GmailActivity = {
  id: '0190f000-0000-7000-8000-0000000000e1',
  senderDomain: 'acme.com',
  category: 'rejection',
  actionTaken: 'archive',
  dryRun: false,
  createdAt: '2026-12-20T00:00:00Z',
  undoneAt: null,
  undoExpiresAt: '2026-12-21T00:00:00Z',
};
const now = new Date('2026-12-20T12:00:00Z');
const st = (status: 'not_connected' | 'active' | 'revoked' | 'disconnecting' | 'error') => ({
  offered: true,
  connected: status === 'active',
  status,
  mode: null,
  connectedAt: null,
  lastSyncAt: null,
});

describe('inbox view (T-723)', () => {
  it('offers undo only for a live, un-undone action inside its window', () => {
    expect(canUndo(act, now)).toBe(true);
    expect(canUndo({ ...act, dryRun: true }, now)).toBe(false);
    expect(canUndo({ ...act, undoneAt: '2026-12-20T01:00:00Z' }, now)).toBe(false);
    expect(canUndo({ ...act, undoExpiresAt: '2026-12-20T06:00:00Z' }, now)).toBe(false);
    expect(canUndo({ ...act, undoExpiresAt: null }, now)).toBe(false);
  });
  it('describes preview and live activity without a subject or body', () => {
    expect(activitySentence(act)).toBe('Sorted rejection from acme.com: archive');
    expect(activitySentence({ ...act, dryRun: true })).toContain('(preview)');
    expect(
      activitySentence({ ...act, senderDomain: null, category: null, actionTaken: null }),
    ).toBe('Sorted job-search mail from an unknown sender: no action');
  });
  it('only sends the browser to https accounts.google.com', () => {
    expect(isGoogleConsentUrl('https://accounts.google.com/o/oauth2/v2/auth?x=1')).toBe(true);
    expect(isGoogleConsentUrl('http://accounts.google.com/x')).toBe(false);
    expect(isGoogleConsentUrl('https://accounts.google.com.evil.com/x')).toBe(false);
    expect(isGoogleConsentUrl('https://evil.com/accounts.google.com')).toBe(false);
    expect(isGoogleConsentUrl('https://u@accounts.google.com/x')).toBe(false);
    expect(isGoogleConsentUrl('javascript:alert(1)')).toBe(false);
  });
  it('T-1018 AC 2: with Gmail off the web page and the phone screen offer no connection, in any state', () => {
    for (const s of ['not_connected', 'revoked', 'error', 'active', 'disconnecting'] as const)
      expect(canConnect({ ...st(s), offered: false })).toBe(false);
  });
  it('maps connection state to the buttons offered', () => {
    expect(canConnect(st('not_connected'))).toBe(true);
    expect(canConnect(st('active'))).toBe(false);
    expect(canConnect(st('disconnecting'))).toBe(false);
    expect(canDisconnect(st('active'))).toBe(true);
    expect(canDisconnect(st('not_connected'))).toBe(false);
  });
  it('validates mode and notices', () => {
    expect(asMode('active')).toBe('active');
    expect(asMode('delete_all')).toBeUndefined();
    expect(isInboxNotice('connected')).toBe(true);
    expect(isInboxNotice('toString')).toBe(false);
  });
});
