/**
 * The Settings API (packages/contracts notifications.ts) writes what this package reads. These
 * cases keep the two resolvers, the defaults and the kind list from drifting apart (T-717 part 4).
 */
import {
  NOTIFICATION_KINDS,
  resolveNotificationPrefs,
  SetNotificationPrefsBody,
  storedNotificationPrefs,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { KINDS } from './kinds.js';
import { resolvePrefs } from './prefs.js';

const saved = SetNotificationPrefsBody.parse({
  kinds: [
    { kind: 'needs_you', email: false, push: true },
    { kind: 'status_change', email: true, push: true },
    { kind: 'digest', email: false, push: false },
  ],
  digestHour: 17,
  quiet: { enabled: false, start: '23:30', end: '06:15' },
  timezone: 'Europe/Berlin',
});

const CASES: Record<
  string,
  { notificationPrefs: unknown; quietHours: unknown; timezone: string | null }
> = {
  nothing: { notificationPrefs: null, quietHours: null, timezone: null },
  corrupt: {
    notificationPrefs: { kinds: { needs_you: { sms: true } } },
    quietHours: 'x',
    timezone: 'Not/AZone',
  },
  saved: {
    notificationPrefs: storedNotificationPrefs(saved),
    quietHours: saved.quiet,
    timezone: saved.timezone,
  },
};

describe('settings API and delivery pipeline agree', () => {
  it('list the same kinds', () => {
    expect([...NOTIFICATION_KINDS]).toEqual([...KINDS]);
  });

  it.each(Object.keys(CASES))(
    'resolve %s to the same channels, hour, quiet hours and zone',
    (name) => {
      const raw = CASES[name];
      if (raw === undefined) throw new Error('case');
      const api = resolveNotificationPrefs(raw);
      const worker = resolvePrefs(raw);
      expect(api.digestHour).toBe(worker.digestHour);
      expect(api.quiet).toEqual(worker.quiet);
      expect(api.timezone).toBe(worker.timezone);
      for (const k of api.kinds) {
        expect({ email: k.email, push: k.push }).toEqual(worker.channels[k.kind]);
      }
    },
  );
});
