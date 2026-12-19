import { AUDIT_ACTIONS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { matchesPattern, metricFilterPattern, SECURITY_ALERTS } from './alert-rules.js';
import { createLogger } from './logger.js';
import { captureLogs } from './test-support.js';

describe('security alert rules (T-005 S1)', () => {
  const required = [
    'authz.denied',
    'rls.violation',
    'guard.never_llm.hit',
    'guard.real_employer.block',
    'llm.cap_ceiling',
  ];

  it('cover every required alert', () => {
    const events = SECURITY_ALERTS.map((r) => r.event);
    for (const e of required) expect(events).toContain(e);
  });

  it('only watch audit actions in the catalog (or the cap event)', () => {
    for (const r of SECURITY_ALERTS) {
      if (r.event !== 'llm.cap_ceiling')
        expect(AUDIT_ACTIONS as readonly string[]).toContain(r.event);
    }
  });

  it.each(SECURITY_ALERTS)(
    'staged failure: $id fires on the logger line and not on others',
    (rule) => {
      const log = captureLogs();
      const logger = createLogger({
        service: 'api',
        env: 'test',
        version: 'x',
        destination: log.stream,
      });
      logger.info('audit', { event: rule.event });
      logger.info('audit', { event: 'something.else' });
      const [hit, miss] = log.lines();
      const pattern = metricFilterPattern(rule.event);
      expect(matchesPattern(pattern, hit ?? {})).toBe(true);
      expect(matchesPattern(pattern, miss ?? {})).toBe(false);
    },
  );
});
