/** T-939 runbook: the monthly check warns 30 days before the Apple distribution certificate expires. */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const SCRIPT = resolve(import.meta.dirname, 'mobile-cert-expiry.sh');
const dir = mkdtempSync(join(tmpdir(), 'cert-expiry-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A self-signed certificate valid for `days` days. */
function cert(days: number): string {
  const out = join(dir, `c${String(days)}.pem`);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      join(dir, 'k.pem'),
      '-out',
      out,
      '-days',
      String(days),
      '-subj',
      '/CN=Apple Distribution: Test',
    ],
    { stdio: 'ignore' },
  );
  return readFileSync(out, 'utf8');
}

const check = (input: string, days = '30') => {
  const r = spawnSync('bash', [SCRIPT, days], { input, encoding: 'utf8' });
  return { code: r.status, out: r.stdout };
};

describe('certificate expiry check (T-939 runbook)', () => {
  it('is quiet for a certificate with more than 30 days left', () => {
    const r = check(cert(200));
    expect(r.code).toBe(0);
    expect(r.out).toContain('CN=Apple Distribution: Test');
  });

  it('warns within 30 days, and for an expired-tomorrow certificate', () => {
    expect(check(cert(29)).code).toBe(10);
    expect(check(cert(1)).code).toBe(10);
  });

  it('runs monthly in a workflow that holds no secret and uses no environment', () => {
    const wf = readFileSync(
      resolve(import.meta.dirname, '../../.github/workflows/mobile-cert-expiry.yml'),
      'utf8',
    );
    expect(wf).toMatch(/^permissions: \{\}$/mu);
    expect(wf).toMatch(/cron: '\d+ \d+ 1 \* \*'/u);
    expect(wf).not.toMatch(/secrets\.|environment:/u);
    expect(wf).toContain('vars.MOBILE_IOS_DIST_CERT_PEM');
    expect(wf).toContain('bash tools/ci/mobile-cert-expiry.sh 30');
  });

  it('fails on no certificate, a non-certificate or a bad day count', () => {
    expect(check('').code).toBe(1);
    expect(check('-----BEGIN CERTIFICATE-----\nnope\n-----END CERTIFICATE-----\n').code).toBe(1);
    expect(check(cert(200), '0').code).toBe(1);
    expect(check(cert(200), 'x').code).toBe(1);
  });
});
