/** T-510: evidence tests for the ASVS browser-side output and URL requirements (T-110). */
import { InterviewItem } from '@autopilot/contracts';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.next') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.(ts|tsx)$/.test(name) && !name.includes('.test.')) out.push(p);
  }
  return out;
}

const WEB = fileURLToPath(new URL('..', import.meta.url));
const UI = fileURLToPath(new URL('../../../../packages/ui/src', import.meta.url));

describe('output encoding (ASVS V1.2, V3.2)', () => {
  it('T-510: test for ASVS V3.2.2 and V1.2.1 text reaches the page through React, never a raw HTML sink', () => {
    const files = [...sources(WEB), ...sources(UI)];
    expect(files.length).toBeGreaterThan(20);
    const SINKS =
      /dangerouslySetInnerHTML|\.innerHTML\b|\.outerHTML\b|insertAdjacentHTML|document\.write|\beval\(|new Function\(/;
    const offenders = files.filter((f) => SINKS.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('T-510: test for ASVS V1.2.2 an untrusted link must be https before the page renders it', () => {
    const base = {
      id: '018f0000-0000-7000-8000-000000000001',
      applicationId: null,
      provider: null,
      senderVerified: true,
      replyBy: null,
      scheduledAt: null,
      thankYouSentAt: null,
      status: 'to_schedule',
      createdAt: '2026-12-19T10:00:00.000Z',
      timeZone: null,
    };
    const ok = InterviewItem.safeParse({ ...base, schedulingUrl: 'https://calendly.com/x/30min' });
    expect(ok.success).toBe(true);
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'http://calendly.com/x',
      'ftp://x.test/a',
      '//evil.test/x',
    ])
      expect(InterviewItem.safeParse({ ...base, schedulingUrl: bad }).success).toBe(false);
  });
});
