/**
 * T-510 CO-25: the subkeys of AUTH_COUNTER_KEY are pinned apart from each other and from the raw
 * key, and nothing in the API outside config and compose reads the raw key.
 */
import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { deriveCounterSubkeys, deriveSubkey, SUBKEY_INFO } from './subkeys.js';

const RAW = 'counter-'.padEnd(32, 'x');
const SRC = fileURLToPath(new URL('..', import.meta.url));
/** The only files that may name the raw key: where it is read from the environment and split. */
const ALLOWED = new Set(['config.ts', 'compose.ts', 'auth/subkeys.ts', 'auth/subkeys.test.ts']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.(int\.)?test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('T-510 CO-25 counter subkeys', () => {
  it('T-510: test for CO-25 derives a distinct HKDF subkey per use, none equal to the raw key', () => {
    const k = deriveCounterSubkeys(RAW);
    const all = [k.device, k.lockout, k.auditIp].map((b) => b.toString('hex'));
    expect(new Set(all).size).toBe(3);
    for (const b of [k.device, k.lockout, k.auditIp]) {
      expect(b).toHaveLength(32);
      expect(b.equals(Buffer.from(RAW))).toBe(false);
    }
    // A hash under a subkey never equals the same hash under the raw key.
    const raw = createHmac('sha256', RAW).update('203.0.113.0/24').digest();
    const sub = createHmac('sha256', k.auditIp).update('203.0.113.0/24').digest();
    expect(sub.equals(raw)).toBe(false);
  });

  it('pins the labels, so a rename cannot silently re-key stored hashes', () => {
    expect(SUBKEY_INFO).toEqual({
      device: 'autopilot/device/v1',
      lockout: 'autopilot/lockout/v1',
      auditIp: 'autopilot/audit-ip/v1',
      invite: 'autopilot/invite/v1',
    });
    expect(deriveSubkey(RAW, 'autopilot/device/v1').equals(deriveCounterSubkeys(RAW).device)).toBe(
      true,
    );
  });

  it('matches known-answer vectors, so the IKM encoding, salt and length cannot drift', () => {
    // RFC 5869 HKDF-SHA256, empty salt, 32 bytes, IKM the UTF-8 of the string below. Computed
    // independently (Python hmac, not node:crypto) when CO-25 landed. The device vector is the
    // pre-CO-25 deviceKey() output, so stored known_devices.device_hash values stay valid.
    const k = deriveCounterSubkeys('system-test-counter-key');
    expect(Buffer.from(k.device).toString('hex')).toBe(
      'fa5db5d2f12f8bd47070e7cc98d0363e4e60a2bd1a251f65635505ae24fa8517',
    );
    expect(Buffer.from(k.lockout).toString('hex')).toBe(
      'ca16b8bdc918cfdbc43dccebabd6b375f76d20b876e4cb5c86b346a1396005c5',
    );
    expect(Buffer.from(k.auditIp).toString('hex')).toBe(
      '471f51433068f5a8625c0f6a64e5875e78372680bcc5470e5f3813eed9afbb24',
    );
  });

  it('T-510: test for CO-25 reads AUTH_COUNTER_KEY raw only in config, compose and subkeys', () => {
    const offenders = sources(SRC)
      .map((path) => relative(SRC, path).split('\\').join('/'))
      .filter((rel) => !ALLOWED.has(rel))
      .filter((rel) => /AUTH_COUNTER_KEY|counterKey\b/.test(readFileSync(join(SRC, rel), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
