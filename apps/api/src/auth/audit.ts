/** Typed helpers over the AuditSink (T-103 section 8, ASVS V16.3.1). */
import type { AuditSink, AuthEvent } from './types.js';
import { DEVICE_BROWSER_NAMES, DEVICE_OS_NAMES } from '@autopilot/contracts';
import { deviceBrowser, deviceOs } from './devices.js';

/** Collects events for tests and local dev. */
export class MemoryAudit implements AuditSink {
  readonly events: AuthEvent[] = [];
  record(event: AuthEvent): Promise<void> {
    this.events.push(event);
    return Promise.resolve();
  }
}

const SECRET_SHAPES = [
  /@[^\s]+\.[a-z]{2,}/i, // email address
  /\beyJ[A-Za-z0-9_-]{10,}/, // JWT
  /\bap_rt_/, // refresh token
  /\b\d{6}\b/, // one-time code
];

/** True when an event field carries something that looks like an email, token or code. */
export function eventLeaksSecret(event: AuthEvent): boolean {
  const text = [event.subjectId, event.ip, event.userAgent, event.detail].filter(Boolean).join(' ');
  return SECRET_SHAPES.some((re) => re.test(text));
}

/** Coarse IP prefix: /24 for IPv4, /48 for IPv6 (S2). */
export function ipPrefix(ip: string): string {
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::/48`;
  const [a, b, c] = ip.split('.');
  return a && b && c ? `${a}.${b}.${c}.0/24` : 'unknown';
}

/** "Chrome on macOS" style label; never the raw user agent. */
export function deviceLabel(userAgent: string): string {
  return `${DEVICE_BROWSER_NAMES[deviceBrowser(userAgent)]} on ${DEVICE_OS_NAMES[deviceOs(userAgent)]}`;
}

export function userAgentFamily(userAgent: string): string {
  return deviceLabel(userAgent);
}
