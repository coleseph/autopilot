import { describe, expect, it, vi } from 'vitest';
import { mailGateStore } from './mail-gate.js';

const db = (rows: unknown[]) => ({ query: vi.fn(() => Promise.resolve({ rows })) });
const ROW = { way: 'forwarding', state: 'active', jobs_hashes: ['a'], mailbox_hash: 'b', setup_open: false };

describe('T-1014: what the mail gate asks the database', () => {
  it('finds an address by its hash alone', async () => {
    const one = db([ROW]);
    expect(await mailGateStore(one).find('hash')).toEqual({
      way: 'forwarding',
      state: 'active',
      jobsHashes: ['a'],
      mailboxHash: 'b',
      setupOpen: false,
    });
    expect(one.query).toHaveBeenCalledWith(expect.stringContaining('app_mail_gate($1)'), ['hash']);
    expect(await mailGateStore(db([])).find('hash')).toBeNull();
  });

  it('refuses a row it does not understand, so the gate judges without it', async () => {
    await expect(mailGateStore(db([{ ...ROW, state: 'new' }])).find('hash')).rejects.toThrow();
  });

  it('counts a drop', async () => {
    const one = db([]);
    await mailGateStore(one).countDrop('hash', true);
    expect(one.query).toHaveBeenCalledWith(expect.stringContaining('app_mail_gate_drop'), [
      'hash',
      true,
    ]);
  });
});
