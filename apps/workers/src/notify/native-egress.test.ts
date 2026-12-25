import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NOTIFY_EGRESS_HOSTS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { APNS_HOSTS } from './apns.js';
import { FCM_HOST } from './fcm.js';

/**
 * T-934 egress pin: the native senders reach exactly the hosts in NOTIFY_EGRESS_HOSTS, on 443. Any
 * hostname literal in their sources must be one of them, so a new destination fails here and has
 * to be named in the contract (and reviewed) first.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const SOURCES = [
  'apns.ts',
  'fcm.ts',
  'native-transport.ts',
  'native-boot.ts',
  'native-payload.ts',
  'google-federation.ts',
];
const HOSTNAME =
  /['"`](?:https?:\/\/)?((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|apple|google))[/'"`:]/gi;

/** The only scope names the federation code uses; exact strings, so a real host can never hide inside one. */
const OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/firebase.messaging',
  'https://www.googleapis.com/auth/cloud-platform',
];

describe('native push egress (T-934)', () => {
  it('every hostname in the native sender sources is a pinned notify egress host', () => {
    const found = new Set<string>();
    for (const file of SOURCES) {
      const src = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const line of src.split('\n')) {
        if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue;
        // OAuth scope names look like URLs but are identifiers, never a request destination.
        const code = OAUTH_SCOPES.reduce((l, scope) => l.split(scope).join(''), line);
        for (const m of code.matchAll(HOSTNAME))
          if (m[1] !== undefined) found.add(m[1].toLowerCase());
      }
    }
    expect([...found].filter((h) => !NOTIFY_EGRESS_HOSTS.includes(h))).toEqual([]);
    expect(found.size).toBeGreaterThan(0);
  });

  it('the senders use the pinned constants, and the contract holds nothing more', () => {
    expect(Object.values(APNS_HOSTS).sort()).toEqual([
      'api.push.apple.com',
      'api.sandbox.push.apple.com',
    ]);
    expect(FCM_HOST).toBe('fcm.googleapis.com');
    for (const h of [...Object.values(APNS_HOSTS), FCM_HOST])
      expect(NOTIFY_EGRESS_HOSTS).toContain(h);
    // Web push services are not in this list: they come from the endpoint allow-list, not a host here.
    expect([...NOTIFY_EGRESS_HOSTS].sort()).toEqual([
      'api.push.apple.com',
      'api.sandbox.push.apple.com',
      'fcm.googleapis.com',
      'iamcredentials.googleapis.com',
      'sts.googleapis.com',
    ]);
  });

  it('no native sender source builds a URL on a plain-http scheme or a custom port', () => {
    for (const file of SOURCES) {
      const src = readFileSync(join(dir, file), 'utf8');
      expect(src, file).not.toMatch(/http:\/\//);
      expect(src, file).not.toMatch(/https?:\/\/[a-z0-9.-]+:\d+/i);
    }
  });
});
