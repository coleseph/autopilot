import { beforeEach, describe, expect, it, vi } from 'vitest';

interface Made {
  options: Record<string, unknown>[];
  released: number;
  connect: () => Promise<{ release: () => void }>;
}
const made: Made = vi.hoisted((): Made => ({
  options: [],
  released: 0,
  connect: () => Promise.reject(new Error('not set')),
}));
vi.mock('pg', () => ({
  default: {
    Pool: class {
      constructor(options: Record<string, unknown>) {
        made.options.push(options);
      }
      on() {
        return this;
      }
      connect() {
        return made.connect();
      }
    },
  },
}));
const { openMailGateStore } = await import('./mail-gate.js');

const open = () =>
  openMailGateStore({
    host: 'db.internal',
    user: 'autopilot_mail_gate_login',
    region: 'us-east-1',
    sslCa: 'CA',
    timeoutMs: 1_500,
    connectMs: 8_000,
  });

beforeEach(() => {
  made.options = [];
  made.released = 0;
});

describe('T-1014: how the mail gate logs in', () => {
  it('logs in before the first message, and gives the one connection back', async () => {
    made.connect = () =>
      Promise.resolve({
        release: () => {
          made.released += 1;
        },
      });
    await open().ready();
    expect(made.released).toBe(1);
  });

  it('says so when it cannot log in', async () => {
    made.connect = () => Promise.reject(new Error('no route'));
    await expect(open().ready()).rejects.toThrow('no route');
  });

  it('gives the login more time than a question, checks the certificate and keeps one connection', () => {
    open();
    expect(made.options[0]).toMatchObject({
      connectionTimeoutMillis: 8_000,
      statement_timeout: 1_500,
      query_timeout: 1_500,
      ssl: { ca: 'CA', rejectUnauthorized: true },
      max: 1,
    });
  });
});
