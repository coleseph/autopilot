/**
 * The gate Lambda's own part (T-1014 part 1): what it answers SES, what it does when something
 * fails, and what it writes to its log. The rules themselves: packages/inbox/src/job-mail.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  bounceLimitKey,
  jobMailHash,
  PROVEN_FORWARDERS,
  type AddressRecord,
} from '@autopilot/inbox/job-mail';
import { createGate, type GateDeps } from '../lambda/job-mail-gate/gate-handler.js';
import { gateMetric } from '../lambda/job-mail-gate/metric.js';

const DOMAIN = 'replies.example';
const KEY = Buffer.alloc(32, 3);
const JOBS = 'jane.planted+jobs@gmail.example';
const ANN = `ann.planted.k7m2q9xa@${DOMAIN}`;
const FWD = `f-planted@in.${DOMAIN}`;

const records: Record<string, AddressRecord> = {
  [jobMailHash(KEY, 'address', ANN)]: {
    way: 'application',
    state: 'active',
    jobsHashes: [],
    mailboxHash: null,
  },
  [jobMailHash(KEY, 'address', FWD)]: {
    way: 'forwarding',
    state: 'active',
    jobsHashes: [jobMailHash(KEY, 'mailbox', JOBS)],
    mailboxHash: jobMailHash(KEY, 'mailbox', 'jane.planted@gmail.example'),
  },
};

const event = (
  recipients: string[],
  to = 'x@y.example',
  over: { source?: string; spf?: string } = {},
) => ({
  Records: [
    {
      eventSource: 'aws:ses',
      ses: {
        mail: {
          source: over.source ?? 'planted-sender@acme.example',
          headersTruncated: false,
          headers: [
            { name: 'From', value: 'Planted Recruiter <planted-sender@acme.example>' },
            { name: 'To', value: to },
            { name: 'Subject', value: 'Planted subject: your interview' },
          ],
        },
        receipt: { recipients, spfVerdict: { status: over.spf ?? 'FAIL' } },
      },
    },
  ],
});

function gate(over: Partial<GateDeps> = {}) {
  const lines: Record<string, unknown>[] = [];
  const countDrop = vi.fn(() => Promise.resolve());
  const run = createGate({
    domain: DOMAIN,
    key: () => Promise.resolve(KEY),
    store: { find: (hash) => Promise.resolve(records[hash] ?? null), countDrop },
    log: (line) => {
      lines.push(line);
    },
    proven: new Set(['gmail.example']),
    budgetMs: 200,
    firstBudgetMs: over.budgetMs ?? 200,
    ...over,
  });
  return { run, lines, countDrop };
}
const GO = { disposition: 'CONTINUE' };
const STOP = { disposition: 'STOP_RULE' };

describe('T-1014: the gate answers SES', () => {
  it('stores mail to an application address and stops mail to an unknown one', async () => {
    const { run, lines } = gate();
    expect(await run(event([ANN]))).toEqual(GO);
    expect(await run(event([`nobody.aaaaaaaa@${DOMAIN}`]))).toEqual(STOP);
    expect(lines).toEqual([
      { gate: 'job_mail', way: 'application', reason: 'active' },
      { gate: 'job_mail', way: 'application', reason: 'unknown' },
    ]);
  });

  it('T-1014 AC 6: a copy that is not for the +jobs address is stopped before SES stores it', async () => {
    const { run, countDrop } = gate();
    expect(await run(event([FWD], JOBS))).toEqual(GO);
    expect(countDrop).not.toHaveBeenCalled();
    expect(await run(event([FWD], 'jane.planted@gmail.example'))).toEqual(STOP);
    expect(countDrop).toHaveBeenCalledWith(jobMailHash(KEY, 'address', FWD), false);
  });

  it('T-1014 AC 10: a drop counts as the own mailbox only when SPF passes for it', async () => {
    const { run, countDrop } = gate();
    const source = `jane.planted+caf_=f-planted=in.${DOMAIN}@gmail.example`;
    await run(event([FWD], 'x@y.example', { source, spf: 'PASS' }));
    await run(event([FWD], 'x@y.example', { source, spf: 'FAIL' }));
    await run(event([FWD], 'x@y.example', { source: 'junk@evil.example', spf: 'PASS' }));
    expect(countDrop.mock.calls.map((c) => (c as unknown[])[1])).toEqual([true, false, false]);
  });

  it('T-1014 AC 10: no provider counts before its form is recorded from real mailboxes', async () => {
    // Fill the table in docs/runbooks/inbound-mail.md section 5 before this list grows.
    expect([...PROVEN_FORWARDERS]).toEqual([]);
    const { run, countDrop } = gate({ proven: PROVEN_FORWARDERS });
    const source = `jane.planted+caf_=f-planted=in.${DOMAIN}@gmail.example`;
    await run(event([FWD], 'x@y.example', { source, spf: 'PASS' }));
    expect(countDrop).toHaveBeenCalledWith(jobMailHash(KEY, 'address', FWD), false);
  });

  it('lets a message through when one of several addresses passes, and ignores hosts not ours', async () => {
    const { run, lines } = gate();
    expect(await run(event([`nobody@${DOMAIN}`, ANN]))).toEqual(GO);
    expect(await run(event(['ann@elsewhere.example']))).toEqual(STOP);
    expect(lines).toHaveLength(2);
  });
});

describe('T-1014: the gate when something fails', () => {
  const broken: [string, Partial<GateDeps>][] = [
    [
      'the database refuses',
      {
        store: {
          find: () => Promise.reject(new Error(`planted ${ANN}`)),
          countDrop: () => Promise.resolve(),
        },
      },
    ],
    [
      'the database does not answer in time',
      {
        store: { find: () => new Promise(() => undefined), countDrop: () => Promise.resolve() },
        budgetMs: 20,
      },
    ],
    ['the key cannot be read', { key: () => Promise.reject(new Error('planted')) }],
  ];

  it.each(broken)('%s: way 1 is stored, way 2 is stopped', async (_name, over) => {
    const { run, lines } = gate(over);
    expect(await run(event([ANN]))).toEqual(GO);
    expect(await run(event([FWD], JOBS))).toEqual(STOP);
    expect(lines.map((l) => l['reason'])).toEqual(['no_record_kept', 'no_record_stopped']);
  });

  it('the first message of an instance may wait for the login, and only the first', async () => {
    vi.useFakeTimers();
    try {
      let login = (): void => undefined;
      const slow = {
        find: (hash: string) =>
          new Promise<AddressRecord | null>((resolve) => {
            login = () => {
              resolve(records[hash] ?? null);
            };
          }),
        countDrop: () => Promise.resolve(),
      };
      const { run, lines } = gate({ store: slow, budgetMs: 2000, firstBudgetMs: 12_000 });
      for (const answer of [GO, STOP]) {
        const pending = run(event([FWD], JOBS));
        await vi.advanceTimersByTimeAsync(6000);
        login();
        expect(await pending).toEqual(answer);
      }
      expect(lines.map((l) => l['reason'])).toEqual(['active', 'no_record_stopped']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a drop that cannot be counted is still a drop', async () => {
    const { run, lines } = gate({
      store: {
        find: (hash) => Promise.resolve(records[hash] ?? null),
        countDrop: () => Promise.reject(new Error('planted')),
      },
    });
    expect(await run(event([FWD]))).toEqual(STOP);
    expect(lines[0]).toMatchObject({ reason: 'not_addressed' });
  });

  it('never throws on an event it cannot read, and keeps what may be the only copy', async () => {
    const { run } = gate();
    const half = (recipient: string) => ({
      Records: [{ ses: { receipt: { recipients: [recipient] } } }],
    });
    expect(await run(half(ANN))).toEqual(GO);
    expect(await run(half(FWD))).toEqual(STOP);
    for (const nonsense of [undefined, null, 'x', {}, { Records: [] }, { Records: [{}] }])
      expect((await run(nonsense)).disposition).toMatch(/^(CONTINUE|STOP_RULE)$/u);
  });

  it('answers within its budget for a message with many of our addresses', async () => {
    const { run } = gate({
      store: { find: () => new Promise(() => undefined), countDrop: () => Promise.resolve() },
      budgetMs: 50,
    });
    const many = Array.from({ length: 400 }, (_, i) => `a${String(i)}@${DOMAIN}`);
    const started = performance.now();
    expect(await run(event(many))).toEqual(GO);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('T-1014: the gate writes no mail to its log', () => {
  it('whatever happens, only counts and enums: no header, address, sender or error text', async () => {
    const cases = [
      gate(),
      gate({ key: () => Promise.reject(new Error('planted secret text')) }),
      gate({
        store: {
          find: () => Promise.reject(new Error('planted row')),
          countDrop: () => Promise.resolve(),
        },
      }),
    ];
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    try {
      for (const { run, lines } of cases) {
        await run(event([ANN, FWD], JOBS));
        await run(event([FWD], 'x@y.example'));
        await run({ Records: [{ planted: ANN }] });
        const text = JSON.stringify(lines.map((l) => gateMetric(l, 1)));
        expect(text).not.toMatch(/planted|interview|gmail\.example|acme|@/iu);
        for (const line of lines)
          expect(Object.keys(line).sort()).toEqual(['gate', 'reason', 'way']);
      }
      for (const spy of consoles) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of consoles) spy.mockRestore();
    }
  });
});

describe('T-1016 section 8: one bounce for a closed address', () => {
  const CLOSED = `gone.planted.k7m2q9xa@${DOMAIN}`;
  const closed: AddressRecord = {
    way: 'application',
    state: 'closed',
    jobsHashes: [],
    mailboxHash: null,
  };
  const mail = (over: { dmarc?: string; source?: string; id?: string | null } = {}) => {
    const e = event([CLOSED], CLOSED, { source: over.source ?? 'bounces@mail.acme.example' });
    const ses = e.Records[0]?.ses as Record<string, any>;
    ses['receipt'].dmarcVerdict = { status: over.dmarc ?? 'PASS' };
    if (over.id !== null) ses['mail'].messageId = over.id ?? 'ses-1';
    return e;
  };
  const withStore = (bounce: GateDeps['bounce']) =>
    gate({
      store: {
        find: (hash) =>
          Promise.resolve(hash === jobMailHash(KEY, 'address', CLOSED) ? closed : null),
        countDrop: () => Promise.resolve(),
      },
      ...(bounce === undefined ? {} : { bounce }),
    });

  it('asks once, with SES’s id, our address and a hash of the sender, and stops the mail all the same', async () => {
    const bounce = vi.fn(() => Promise.resolve());
    const { run } = withStore(bounce);
    expect(await run(mail())).toEqual(STOP);
    expect(bounce).toHaveBeenCalledTimes(1);
    const [req] = bounce.mock.calls[0] as unknown as [Record<string, string>];
    expect(req).toEqual({
      sesId: 'ses-1',
      to: CLOSED,
      senderHash: jobMailHash(
        KEY,
        'bounce_sender',
        bounceLimitKey(CLOSED, 'bounces@mail.acme.example'),
      ),
    });
    expect(JSON.stringify(req)).not.toContain('acme');
  });

  it('asks for nothing without DMARC, without an id, or when the sender is not aligned', async () => {
    const bounce = vi.fn(() => Promise.resolve());
    const { run } = withStore(bounce);
    await run(mail({ dmarc: 'FAIL' }));
    await run(mail({ id: null }));
    await run(mail({ source: 'x@evil.example' }));
    expect(bounce).not.toHaveBeenCalled();
  });

  it('a queue that fails or hangs changes nothing, and is logged as a count only', async () => {
    const { run, lines } = withStore(() => Promise.reject(new Error('planted queue error')));
    expect(await run(mail())).toEqual(STOP);
    expect(JSON.stringify(lines)).not.toContain('planted');
    expect(lines.some((l) => l['reason'] === 'bounce_failed')).toBe(true);
    const hang = withStore(() => new Promise<void>(() => undefined));
    expect(await hang.run(mail())).toEqual(STOP);
  });
});
