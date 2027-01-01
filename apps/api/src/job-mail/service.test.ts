import { describe, expect, it, vi } from 'vitest';
import { groupOf, toItem } from './service';

describe('the groups of employers’ replies (T-1015)', () => {
  it('puts interviews, assessments, recruiters and unsorted mail where the person looks first', () => {
    for (const category of [
      'interview_scheduling',
      'assessment_action',
      'recruiter_outreach',
      null,
    ])
      expect(groupOf({ category, state: 'waiting' })).toBe('needs_you');
  });

  it('keeps rejections together and quiet, and anything held in front', () => {
    expect(groupOf({ category: 'rejection', state: 'sorted' })).toBe('rejections');
    expect(groupOf({ category: 'rejection', state: 'held' })).toBe('needs_you');
  });

  it('keeps sign-in mail apart, held or not, so that it is never listed as something to open', () => {
    expect(groupOf({ category: 'verification_code', state: 'waiting' })).toBe('sign_in');
    expect(groupOf({ category: 'verification_code', state: 'held' })).toBe('sign_in');
  });

  it('puts acknowledgements and the rest in the middle', () => {
    expect(groupOf({ category: 'auto_ack', state: 'sorted' })).toBe('other');
    expect(groupOf({ category: 'other', state: 'sorted' })).toBe('other');
  });

  it('turns dates into text and carries no field beyond the contract', () => {
    const item = toItem({
      id: '11111111-1111-4111-8111-111111111111',
      category: 'rejection',
      senderDomain: 'acme.com',
      receivedAt: new Date('2027-01-04T10:00:00Z'),
      state: 'sorted',
      heldReason: null,
      way: 'forwarding',
      applicationId: null,
      toldAt: null,
      readable: false,
    });
    expect(item.receivedAt).toBe('2027-01-04T10:00:00.000Z');
    expect(item.toldAt).toBeNull();
  });
});

describe('opening a readable copy (T-1015)', () => {
  const USER = '0190a0b0-0000-7000-8000-000000000001';
  const MSG = '0190a0b0-0000-7000-8000-000000000003';
  const found = {
    wrapped: new Uint8Array([1]),
    object: 'obj',
    receivedAt: new Date('2027-01-04T10:00:00Z'),
    readableUntil: new Date('2027-01-11T10:00:00Z'),
  };
  const body = {
    v: 1,
    fromName: 'Acme\u202E',
    fromAddress: 'jobs@acme.example',
    subject: 'Hi\u0000',
    text: 'Line one\nLine\u200b two \u2066hidden\u2069',
  };

  async function setup(
    o: { row?: typeof found | null; budget?: () => Promise<void>; object?: Uint8Array | null } = {},
  ) {
    vi.resetModules();
    const audits: unknown[] = [];
    vi.doMock('@autopilot/db', () => ({
      findMailCopy: () => Promise.resolve(o.row === undefined ? found : o.row),
      listJobMail: () => Promise.resolve([]),
    }));
    vi.doMock('@autopilot/observability', () => ({
      writeAudit: (_tx: unknown, e: unknown) => {
        audits.push(e);
        return Promise.resolve();
      },
    }));
    vi.doMock('@autopilot/inbox', () => ({
      correctJobMail: () => Promise.resolve({ kind: 'not_found' }),
    }));
    const { createJobMailService } = await import('./service');
    const opened: unknown[] = [];
    const svc = createJobMailService({
      db: { withUserTx: (_u, fn) => fn({}) },
      budget: { take: o.budget ?? (() => Promise.resolve()) },
      copies: {
        store: {
          get: () => Promise.resolve(o.object === undefined ? new Uint8Array([9]) : o.object),
        },
        keys: {
          open: (u, m, w) => {
            opened.push([u, m, w]);
            return Promise.resolve({ decryptString: () => JSON.stringify(body) } as never);
          },
        },
      },
    });
    return { svc, audits, opened };
  }

  it('shows plain text without control or direction characters, and audits the opening without its text', async () => {
    const { svc, audits, opened } = await setup();
    const out = await svc.open(USER, MSG);
    expect(out).toMatchObject({
      fromName: 'Acme',
      subject: 'Hi',
      text: 'Line one\nLine two hidden',
    });
    expect(out.readableUntil).toBe('2027-01-11T10:00:00.000Z');
    expect(opened).toEqual([[USER, MSG, found.wrapped]]);
    expect(audits).toEqual([
      {
        userId: USER,
        actor: `user:${USER}`,
        action: 'job_mail.open',
        target: { type: 'email_event', id: MSG },
      },
    ]);
    expect(JSON.stringify(audits)).not.toContain('Line one');
  });

  it('a message with no copy, or past its 7 days, is not found, and no key is opened', async () => {
    const { svc, opened } = await setup({ row: null });
    await expect(svc.open(USER, MSG)).rejects.toMatchObject({ code: 'not_found' });
    expect(opened).toEqual([]);
  });

  it('an object that is gone is not found', async () => {
    const { svc } = await setup({ object: null });
    await expect(svc.open(USER, MSG)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('a spent budget refuses before anything is read', async () => {
    const { svc, audits, opened } = await setup({
      budget: () => Promise.reject(new Error('rate_limited')),
    });
    await expect(svc.open(USER, MSG)).rejects.toThrow('rate_limited');
    expect([audits, opened]).toEqual([[], []]);
  });
});

describe('choosing the reply address (T-1017)', () => {
  const PLANTED = 'planted-address-key-'.repeat(3);

  async function build(outcome: unknown) {
    vi.resetModules();
    const audits: unknown[] = [];
    vi.doMock('@autopilot/db', () => ({
      readReplyAddressChoice: () => Promise.resolve(null),
      readForwardingState: () => Promise.resolve({ rejectionMail: 'forward', pausedFor: null }),
      jobsAddressesOf: () =>
        Promise.resolve({ accountEmail: 'a@b.c', legalName: '', jobsAddresses: ['a+jobs@b.c'] }),
      listJobMail: () => Promise.resolve([]),
    }));
    vi.doMock('@autopilot/inbox', () => ({
      correctJobMail: () => Promise.resolve({ kind: 'not_found' }),
      generateMailFiltersXml: (c: { plusAddress: string }) => `<feed>${c.plusAddress}</feed>`,
      readReplyAddresses: () =>
        Promise.resolve({ choice: null, applicationAddress: null, forwardingAddress: null }),
      chooseReplyAddress: (_tx: unknown, keys: { address: Uint8Array }) => {
        // The key reaches the inbox code as bytes and nowhere else.
        expect(Buffer.from(keys.address).toString()).toBe(PLANTED);
        return Promise.resolve(outcome);
      },
    }));
    vi.doMock('@autopilot/observability', () => ({
      currentOrigin: () => ({}),
      writeAudit: (_tx: unknown, e: unknown) => {
        audits.push(e);
        return Promise.resolve();
      },
    }));
    const { createJobMailService } = await import('./service');
    const svc = createJobMailService({
      db: { withUserTx: (_u, fn) => fn({}) },
      budget: { take: () => Promise.resolve() },
      addresses: {
        domain: 'replies.example.test',
        key: Buffer.from(PLANTED),
        keyring: { get: () => Promise.resolve({} as never) },
      },
    });
    return { svc, audits };
  }

  it('an answer and the audit event carry neither the key nor a hash', async () => {
    const { svc, audits } = await build({
      kind: 'chosen',
      state: {
        choice: 'application',
        applicationAddress: 'jane.doe.x1@replies.example.test',
        forwardingAddress: null,
      },
    });
    const out = await svc.addressChoose('u1', 'application');
    expect(out).toMatchObject({ available: true, choice: 'application' });
    expect(JSON.stringify([out, audits])).not.toContain(PLANTED);
    expect(audits).toEqual([
      expect.objectContaining({ action: 'job_mail.address_choose', reason: 'user_request' }),
    ]);
    expect(JSON.stringify(audits)).not.toContain('@');
  });

  it('says when a new address cannot be made yet, and audits nothing', async () => {
    const { svc, audits } = await build({ kind: 'wait', nextAt: new Date('2027-01-08T00:00:00Z') });
    const out = await svc.addressChoose('u1', 'forwarding');
    expect(out.waitUntil).toBe('2027-01-08T00:00:00.000Z');
    expect(audits).toEqual([]);
  });

  it('is closed without the key and the domain', async () => {
    vi.resetModules();
    vi.doMock('@autopilot/db', () => ({}));
    vi.doMock('@autopilot/inbox', () => ({}));
    vi.doMock('@autopilot/observability', () => ({}));
    const { createJobMailService } = await import('./service');
    const svc = createJobMailService({
      db: { withUserTx: (_u, fn) => fn({}) },
      budget: { take: () => Promise.resolve() },
    });
    expect(await svc.addressGet('u1')).toMatchObject({ available: false, choice: null });
    await expect(svc.addressChoose('u1', 'application')).rejects.toThrow('Not found');
  });

  it('T-1017: the filter file is made for the person’s +jobs address', async () => {
    const { svc } = await build({ kind: 'wait', nextAt: new Date() });
    expect(await svc.filters('u1')).toEqual({
      fileName: 'mailFilters.xml',
      xml: '<feed>a+jobs@b.c</feed>',
    });
  });
});

describe('sending held mail on (T-1016 section 6)', () => {
  async function build(release: () => Promise<number>) {
    vi.resetModules();
    const audits: { action: string; reason: string }[] = [];
    vi.doMock('@autopilot/db', () => ({
      releaseMail: release,
      setRejectionMail: () => Promise.resolve(),
      resumeForwarding: () => Promise.resolve(),
    }));
    vi.doMock('@autopilot/inbox', () => ({}));
    vi.doMock('@autopilot/observability', () => ({
      currentOrigin: () => ({}),
      writeAudit: (_tx: unknown, e: { action: string; reason: string }) => {
        audits.push(e);
        return Promise.resolve();
      },
    }));
    const { createJobMailService } = await import('./service');
    const db = { withUserTx: (_u: string, fn: (t: unknown) => unknown) => Promise.resolve(fn({})) };
    return { svc: createJobMailService({ db } as never), audits };
  }

  it('counts what was released and audits it without a sender or a count', async () => {
    const { svc, audits } = await build(() => Promise.resolve(2));
    expect(await svc.release('u1', ['a', 'b'])).toEqual({ released: 2 });
    expect(audits).toEqual([
      {
        userId: 'u1',
        actor: 'user:u1',
        action: 'job_mail.release',
        target: { type: 'user', id: 'u1' },
        reason: 'user_request',
      },
    ]);
  });
  it('audits nothing when nothing was released', async () => {
    const { svc, audits } = await build(() => Promise.resolve(0));
    expect(await svc.release('u1', ['a'])).toEqual({ released: 0 });
    expect(audits).toEqual([]);
  });
  it('the 200 a day stop becomes a rate_limited answer', async () => {
    const { svc } = await build(() =>
      Promise.reject(Object.assign(new Error('failed'), { cause: { message: 'release_limit' } })),
    );
    await expect(svc.release('u1', ['a'])).rejects.toMatchObject({ code: 'rate_limited' });
  });
  it('the rejection choice and a restart are audited', async () => {
    const { svc, audits } = await build(() => Promise.resolve(0));
    expect(await svc.rejections('u1', 'summary')).toEqual({ mode: 'summary' });
    expect(await svc.resume('u1')).toEqual({ resumed: true });
    expect(audits.map((a) => a.action)).toEqual(['job_mail.rejection_choice', 'job_mail.resume']);
  });
});
