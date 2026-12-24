/** T-803 (audit 2 F-28): the billing signals the nightly jobs raise are logged and counted, never dropped. */
import type { Logger } from '@autopilot/observability';
import { describe, expect, it } from 'vitest';
import { billingSignalHooks } from './signals.js';

function recorder() {
  const lines: { level: string; msg: string; fields: unknown }[] = [];
  const at =
    (level: string) =>
    (msg: string, fields?: unknown): void => {
      lines.push({ level, msg, fields });
    };
  const log = { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
  return { lines, logger: { ...log, child: () => ({ ...log }) } as unknown as Logger };
}

describe('billing signal hooks (T-803)', () => {
  it('logs a warning with the count for stale accounts, duplicate customers and expired usage', () => {
    const { lines, logger } = recorder();
    const hooks = billingSignalHooks(logger);
    hooks.onStale(3);
    hooks.onDuplicateCustomers(2);
    hooks.onExpired(5);
    expect(lines.map((l) => [l.level, l.msg])).toEqual([
      ['warn', 'billing.stale_accounts'],
      ['warn', 'billing.duplicate_customers'],
      ['warn', 'billing.usage_expired'],
    ]);
    expect(lines.map((l) => (l.fields as { count: number }).count)).toEqual([3, 2, 5]);
  });

  it('puts no user, customer or account id in what it logs', () => {
    const { lines, logger } = recorder();
    billingSignalHooks(logger).onStale(1);
    expect(Object.keys(lines[0]?.fields as object).sort()).toEqual(['count', 'event']);
  });
});
