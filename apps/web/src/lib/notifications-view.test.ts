import { describe, expect, it } from 'vitest';
import {
  FIELD,
  applicationServerKey,
  channelField,
  prefsBodyFromForm,
  PUSH_TEXT,
  needsHomeScreen,
  pushState,
  timezoneOptions,
} from './notifications-view.js';

function form(entries: Record<string, string | true>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v === true ? 'on' : v);
  return f;
}
const BASE = {
  [FIELD.digestHour]: '8',
  [FIELD.quietStart]: '22:00',
  [FIELD.quietEnd]: '07:00',
  [FIELD.timezone]: 'America/Chicago',
};

describe('prefsBodyFromForm', () => {
  it('turns checkboxes into flags for the editable kinds and leaves account kinds out', () => {
    const r = prefsBodyFromForm(
      form({
        ...BASE,
        [FIELD.quietEnabled]: true,
        [channelField('email', 'needs_you')]: true,
        [channelField('push', 'digest')]: true,
      }),
    );
    if (!r.ok) throw new Error('should parse');
    expect(r.body.kinds.map((k) => k.kind)).toEqual([
      'needs_you',
      'interview',
      'status_change',
      'digest',
      'ready_on_computer',
      'new_matches',
    ]);
    expect(r.body.kinds[0]).toEqual({ kind: 'needs_you', email: true, push: false });
    expect(r.body.kinds[3]).toEqual({ kind: 'digest', email: false, push: true });
    expect(r.body.quiet.enabled).toBe(true);
  });

  it('names the field that is wrong', () => {
    const bad = prefsBodyFromForm(form({ ...BASE, [FIELD.timezone]: 'Mars/Base' }));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.fieldErrors)).toEqual([FIELD.timezone]);
    const time = prefsBodyFromForm(form({ ...BASE, [FIELD.quietEnd]: '25:00' }));
    expect(time.ok).toBe(false);
    if (!time.ok) expect(Object.keys(time.fieldErrors)).toEqual([FIELD.quietEnd]);
    const hour = prefsBodyFromForm(form({ ...BASE, [FIELD.digestHour]: '' }));
    if (!hour.ok) expect(Object.keys(hour.fieldErrors)).toEqual([FIELD.digestHour]);
  });
});

describe('push state', () => {
  const on = { vapidKey: 'k', supported: true, permission: 'granted', subscribed: true } as const;
  it('covers every state', () => {
    expect(pushState({ ...on, vapidKey: null })).toBe('unavailable');
    expect(pushState({ ...on, supported: false })).toBe('unsupported');
    expect(pushState({ ...on, permission: 'denied' })).toBe('blocked');
    expect(pushState({ ...on, subscribed: false })).toBe('off');
    expect(pushState({ ...on, permission: 'default' })).toBe('off');
    expect(pushState(on)).toBe('on');
  });
  it('on an iPhone outside the Home Screen app it explains Add to Home Screen, not a button', () => {
    const ios = { ...on, supported: false, permission: 'default', subscribed: false } as const;
    expect(pushState({ ...ios, needsHomeScreen: true })).toBe('install_first');
    expect(PUSH_TEXT.install_first).toContain('Add to Home Screen');
    // Without a key there is nothing to set up, so that is still said first.
    expect(pushState({ ...ios, vapidKey: null, needsHomeScreen: true })).toBe('unavailable');
    // Installed (or any other browser) falls back to the ordinary states.
    expect(pushState({ ...ios, needsHomeScreen: false })).toBe('unsupported');
  });
});

describe('needsHomeScreen', () => {
  const SAFARI_IPHONE =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 Version/17.4 Mobile/15E148 Safari/604.1';
  const MAC =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15';
  const env = {
    userAgent: SAFARI_IPHONE,
    platform: 'iPhone',
    maxTouchPoints: 5,
    standalone: false,
  };
  it('is true for iPhone and iPad Safari that is not installed', () => {
    expect(needsHomeScreen(env)).toBe(true);
    // iPadOS reports a Mac with touch points.
    expect(
      needsHomeScreen({
        userAgent: MAC,
        platform: 'MacIntel',
        maxTouchPoints: 5,
        standalone: false,
      }),
    ).toBe(true);
  });
  it('is false once installed, on a Mac and on other platforms', () => {
    expect(needsHomeScreen({ ...env, standalone: true })).toBe(false);
    expect(
      needsHomeScreen({
        userAgent: MAC,
        platform: 'MacIntel',
        maxTouchPoints: 0,
        standalone: false,
      }),
    ).toBe(false);
    expect(
      needsHomeScreen({
        userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/124',
        platform: 'Linux armv8l',
        maxTouchPoints: 5,
        standalone: false,
      }),
    ).toBe(false);
  });
});

describe('helpers', () => {
  it('keeps the saved zone and UTC in the list', () => {
    const zones = timezoneOptions('Pacific/Chatham');
    expect(zones).toContain('UTC');
    expect(zones).toContain('Pacific/Chatham');
  });
  it('decodes a base64url key to bytes', () => {
    expect([...applicationServerKey('AQID')]).toEqual([1, 2, 3]);
    expect([...applicationServerKey('-_8')]).toEqual([251, 255]);
  });
});
