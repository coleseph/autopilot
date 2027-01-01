import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  readOpenMailSetup: vi.fn(),
  takeSetupCode: vi.fn(),
  startMailSetup: vi.fn(),
  listMailAddresses: vi.fn(),
  markTestSent: vi.fn(),
  enqueueOutbox: vi.fn(),
}));
const audit = vi.hoisted(() => vi.fn());
vi.mock('@autopilot/db', () => db);
vi.mock('@autopilot/observability', () => ({
  writeAudit: audit,
  currentOrigin: () => ({ carrier: {} }),
}));
vi.mock('@autopilot/inbox', () => ({
  readReplyAddresses: () => Promise.resolve({ forwardingAddress: 'f-abc@in.mail.example' }),
  newTestId: () => '0190a0b0-0000-7000-8000-00000000000a',
  testMarkOfId: (i: string) => i.replaceAll('-', ''),
  testMarkHash: (m: string) => `h:${m}`,
}));

import { createSetupActions } from './setup';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const SETUP = '0190a0b0-0000-7000-8000-000000000002';
const open = vi.fn(() => Promise.resolve('424242424'));
const actions = () =>
  createSetupActions({
    keys: { open },
    keyring: { get: () => Promise.resolve({} as never) },
    db: { withUserTx: (_u, fn) => fn({}) },
  });
const row = (over: Record<string, unknown> = {}) => ({
  id: SETUP,
  addressId: 'a',
  expiresAt: new Date('2027-01-01T12:30:00Z'),
  hasCode: true,
  shown: false,
  testSentAt: null,
  testSeenAt: null,
  ...over,
});

describe('showing Gmail’s confirmation code once (T-1017, ADR-0043)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is not there without a key', async () => {
    await expect(createSetupActions(undefined).setupShow(USER)).rejects.toThrow('Not found');
  });

  it('opens the code for its owner, after the audit, and only once it has come', async () => {
    db.readOpenMailSetup.mockResolvedValue(row());
    db.takeSetupCode.mockResolvedValue({ enc: new Uint8Array([1]), wrapped: new Uint8Array([2]) });
    expect(await actions().setupShow(USER)).toEqual({ code: '424242424' });
    expect(open).toHaveBeenCalledWith(USER, SETUP, expect.anything());
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'job_mail.setup_show' }),
    );
    expect(JSON.stringify(audit.mock.calls)).not.toContain('424242424');
  });

  it.each([
    ['no set-up', null, null],
    ['no code yet', row({ hasCode: false }), null],
    ['already shown', row({ shown: true, hasCode: false }), null],
    ['taken by another reader', row(), null],
  ])('shows nothing: %s', async (_n, found, taken) => {
    db.readOpenMailSetup.mockResolvedValue(found);
    db.takeSetupCode.mockResolvedValue(taken);
    await expect(actions().setupShow(USER)).rejects.toThrow('Not found');
    expect(open).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it('the status never carries the code', async () => {
    db.readOpenMailSetup.mockResolvedValue(row());
    const got = await actions().setupGet(USER);
    expect(got).toEqual({
      open: true,
      expiresAt: '2027-01-01T12:30:00.000Z',
      codeReady: true,
      shown: false,
      forwardingAddress: 'f-abc@in.mail.example',
      test: 'none',
    });
  });

  it('sends a test once a minute, queued with the mark, and says when it works or is missing', async () => {
    db.readOpenMailSetup.mockResolvedValue(row({ hasCode: false }));
    const sent = await actions().setupTest(USER);
    expect(sent.test).toBe('none');
    expect(db.markTestSent).toHaveBeenCalled();
    expect(db.enqueueOutbox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ topic: 'notify.mail_test' }),
    );
    db.readOpenMailSetup.mockResolvedValue(row({ testSentAt: new Date(Date.now() - 5_000) }));
    await expect(actions().setupTest(USER)).rejects.toThrow('Wait a minute');
    const ago = (ms: number) => new Date(Date.now() - ms);
    db.readOpenMailSetup.mockResolvedValue(row({ testSentAt: ago(120_000) }));
    expect((await actions().setupGet(USER)).test).toBe('sent');
    db.readOpenMailSetup.mockResolvedValue(
      row({ testSentAt: ago(120_000), testSeenAt: ago(60_000) }),
    );
    expect((await actions().setupGet(USER)).test).toBe('works');
    db.readOpenMailSetup.mockResolvedValue(row({ testSentAt: ago(11 * 60_000) }));
    expect((await actions().setupGet(USER)).test).toBe('missing');
  });

  it('starting needs an address of the person', async () => {
    db.listMailAddresses.mockResolvedValue([]);
    await expect(actions().setupStart(USER)).rejects.toThrow('Not found');
    db.listMailAddresses.mockResolvedValue([
      { id: 'a', way: 'forwarding', state: 'active', replaced: false },
    ]);
    db.readOpenMailSetup.mockResolvedValue(row({ hasCode: false }));
    const got = await actions().setupStart(USER);
    expect(db.startMailSetup).toHaveBeenCalledWith(expect.anything(), USER, 'a');
    expect(got.open).toBe(true);
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'job_mail.setup_start' }),
    );
  });
});
