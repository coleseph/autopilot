import { describe, expect, it } from 'vitest';
import { APPLICATION_STATES, TRANSITION_REASONS } from '@autopilot/contracts';
import {
  digestContent,
  employerUnverifiedContent,
  exportReadyContent,
  needsYouContent,
  newPhoneContent,
  readyOnComputerContent,
  statusContent,
  visibilityEndingContent,
  ACCOUNT_KINDS,
  NOTIFY_STATES,
  URGENT_KINDS,
  type NotificationContent,
} from './kinds.js';
import {
  decide,
  inQuietHours,
  localParts,
  quietEndsAt,
  resolvePrefs,
  DEFAULT_QUIET,
  type ResolvedPrefs,
} from './prefs.js';
import { assertAddress, assertBodyClean, assertHeaderSafe, UnsafeMessageError } from './safety.js';
import { guardedEmail, guardedPush, MemoryEmailSender, MemoryPushSender } from './senders.js';

const APP = '0b9f3f6e-6e0e-4a52-9c1e-2f6f3a1d9b11';
const defaults = (over: Partial<Parameters<typeof resolvePrefs>[0]> = {}): ResolvedPrefs =>
  resolvePrefs({ notificationPrefs: null, quietHours: null, timezone: null, ...over });

describe('quiet hours', () => {
  const quiet = { enabled: true, start: '22:00', end: '07:00' };
  it('wraps midnight in the user timezone', () => {
    // 03:00 UTC is 20:00 in Los Angeles (UTC-8 in winter) and 04:00 in Berlin... pick explicit cases.
    const at = new Date('2026-12-19T06:30:00Z'); // 22:30 in Los Angeles, 07:30 in Berlin
    expect(inQuietHours(at, quiet, 'America/Los_Angeles')).toBe(true);
    expect(inQuietHours(at, quiet, 'Europe/Berlin')).toBe(false);
  });
  it('is off when disabled or when start equals end', () => {
    const at = new Date('2026-12-19T23:00:00Z');
    expect(inQuietHours(at, { ...quiet, enabled: false }, 'UTC')).toBe(false);
    expect(inQuietHours(at, { enabled: true, start: '09:00', end: '09:00' }, 'UTC')).toBe(false);
  });
  it('finds the end of the window', () => {
    const end = quietEndsAt(new Date('2026-12-19T23:10:00Z'), quiet, 'UTC');
    expect(end.toISOString()).toBe('2026-12-20T07:00:00.000Z');
  });
  it('reads local date and hour', () => {
    expect(localParts(new Date('2026-12-19T06:30:00Z'), 'America/Los_Angeles')).toMatchObject({
      hour: 22,
      date: '2026-12-18',
    });
  });
});

describe('preferences', () => {
  it('falls back to defaults for corrupt stored values', () => {
    const p = defaults({
      notificationPrefs: { kinds: 'nope' },
      quietHours: { enabled: 'x' },
      timezone: 'Not/AZone',
    });
    expect(p.channels.needs_you).toEqual({ email: true, push: true });
    expect(p.channels.status_change).toEqual({ email: false, push: false });
    expect(p.quiet).toEqual(DEFAULT_QUIET);
    expect(p.timezone).toBe('UTC');
  });
  it('merges user choices over the defaults', () => {
    const p = defaults({ notificationPrefs: { kinds: { status_change: { email: true } } } });
    expect(p.channels.status_change).toEqual({ email: true, push: false });
  });
  it('sends urgent kinds during quiet hours and defers the rest', () => {
    const p = defaults({ timezone: 'UTC' });
    const night = new Date('2026-12-19T23:00:00Z');
    expect(decide('interview', p, night).action).toBe('send');
    const d = decide('needs_you', p, night);
    expect(d.action).toBe('defer');
    expect(d.action === 'defer' && d.until.toISOString()).toBe('2026-12-20T07:00:00.000Z');
    expect(decide('needs_you', p, new Date('2026-12-19T12:00:00Z')).action).toBe('send');
  });
  it('skips kinds with every channel off', () => {
    const p = defaults({
      notificationPrefs: { kinds: { needs_you: { email: false, push: false } } },
    });
    expect(decide('needs_you', p, new Date('2026-12-19T12:00:00Z')).action).toBe('skip');
  });
});

describe('content (T-005 S1: no S2/S3 in bodies)', () => {
  const all: NotificationContent[] = [
    ...TRANSITION_REASONS.map((r) => needsYouContent(APP, r)),
    ...APPLICATION_STATES.map((s) => statusContent(APP, s)),
    digestContent({ submitted: 3, interview_requested: 1 }),
    exportReadyContent(),
    employerUnverifiedContent(APP, 1),
    employerUnverifiedContent(APP, 3),
  ];
  it('every body passes the tripwire and links stay inside the app', () => {
    for (const c of all) {
      expect(() => assertBodyClean(`${c.title}\n${c.body}`)).not.toThrow();
      expect(c.link.startsWith('/')).toBe(true);
    }
  });
  it('export ready carries no download link and cannot be switched off (T-210, AB-15)', () => {
    const c = exportReadyContent();
    expect(c.link).toBe('/settings/privacy');
    expect(`${c.title} ${c.body}`).not.toMatch(/https?:|download\/|exports\//u);
    const optedOut = defaults({
      notificationPrefs: { kinds: { export_ready: { email: false } } },
    });
    // An unknown kind in stored prefs fails the strict schema and falls back to the defaults.
    expect(optedOut.channels.export_ready).toEqual({ email: true, push: false });
    const noEmail = defaults({
      notificationPrefs: { kinds: { needs_you: { email: false, push: false } } },
    });
    expect(noEmail.channels.export_ready).toEqual({ email: true, push: false });
    expect(decide('export_ready', noEmail, new Date('2026-12-19T12:00:00Z'))).toEqual({
      action: 'send',
      channels: ['email'],
    });
  });
  it('an employer that lost its check: one notice, not to be switched off, to the application or the list (T-969 AC 7)', () => {
    const one = employerUnverifiedContent(APP, 1);
    expect(one.link).toBe(`/applications/${APP}`);
    expect(one.body).toContain('cannot open the application you sent');
    const more = employerUnverifiedContent(APP, 3);
    expect(more.link).toBe('/applications');
    expect(more.body).toContain('the 3 applications');
    const quiet = defaults({ notificationPrefs: { kinds: {} } });
    expect(quiet.channels.employer_unverified.email).toBe(true);
    expect(ACCOUNT_KINDS.has('employer_unverified')).toBe(true);
  });
  it('maps interview states to the urgent interview kind', () => {
    expect(statusContent(APP, 'interview_requested').kind).toBe('interview');
    expect(statusContent(APP, 'submitted').kind).toBe('status_change');
    expect(NOTIFY_STATES.has('queued')).toBe(false);
  });
  it('says when an employer email made the move, and points to its undo (T-728 condition 2)', () => {
    const EVENT = '0190a0b0-0000-7000-8000-0000000000e1';
    for (const state of [
      'acknowledged',
      'assessment',
      'interview_requested',
      'rejected',
    ] as const) {
      const c = statusContent(APP, state, EVENT);
      expect(c.body).toContain('email from the employer');
      expect(c.body).toContain('undo');
      expect(c.link).toBe('/inbox');
      expect(c.body).not.toContain(EVENT);
      expect(state === 'interview_requested' || NOTIFY_STATES.has(state)).toBe(true);
    }
  });
});

describe('message safety', () => {
  it('rejects CR/LF and control characters in headers (ASVS V1.3.11)', () => {
    for (const bad of ['a\r\nBcc: x@y.z', 'a\nb', 'a\rb', 'a\u0000b', 'a\u2028b']) {
      expect(() => assertHeaderSafe('subject', bad)).toThrow(UnsafeMessageError);
    }
    expect(assertHeaderSafe('subject', 'An application needs you')).toBe(
      'An application needs you',
    );
  });
  it('rejects malformed or injected recipient addresses', () => {
    expect(() => assertAddress('a@b.test\r\nBcc: c@d.test')).toThrow(UnsafeMessageError);
    expect(() => assertAddress('a@b.test, c@d.test')).toThrow(UnsafeMessageError);
    expect(() => assertAddress('not-an-address')).toThrow(UnsafeMessageError);
    expect(assertAddress('a.b+jobs@example.test')).toBe('a.b+jobs@example.test');
  });
  it('trips on addresses, long numbers and S3 field names in a body', () => {
    expect(() => assertBodyClean('contact me at a@b.test')).toThrow(UnsafeMessageError);
    expect(() => assertBodyClean('id 123456789012')).toThrow(UnsafeMessageError);
    expect(() => assertBodyClean('Your SSN is on file')).toThrow(UnsafeMessageError);
  });
  it('guarded senders stop a bad message before the transport', async () => {
    const mail = new MemoryEmailSender();
    const push = new MemoryPushSender();
    await expect(
      guardedEmail(mail).send({
        to: 'a@b.test',
        subject: 'x\r\ny',
        text: 'ok',
        link: '/today',
        idempotencyKey: 'k',
      }),
    ).rejects.toBeInstanceOf(UnsafeMessageError);
    await expect(
      guardedEmail(mail).send({
        to: 'a@b.test',
        subject: 's',
        text: 'ok',
        link: 'https://evil.example/x',
        idempotencyKey: 'k',
      }),
    ).rejects.toBeInstanceOf(UnsafeMessageError);
    await expect(
      guardedPush(push).send(
        { provider: 'webpush', endpoint: 'https://push.test/x', p256dh: 'p', authSecret: 'a' },
        { title: 't', body: 'a@b.test', link: '/x', idempotencyKey: 'k' },
      ),
    ).rejects.toBeInstanceOf(UnsafeMessageError);
    expect(mail.sent).toHaveLength(0);
    expect(push.sent).toHaveLength(0);
  });
  it('a link whose id is a long digit run is not mistaken for a leaked identifier', async () => {
    const mail = new MemoryEmailSender();
    await guardedEmail(mail).send({
      to: 'a@b.test',
      subject: 's',
      text: 'ok',
      link: '/applications/12345678-1234-4123-8123-123456789012',
      idempotencyKey: 'k',
    });
    expect(mail.sent).toHaveLength(1);
  });
});

describe('a phone was connected (T-901 part 3)', () => {
  it('says only that it was a phone, links to Security settings, and is urgent', () => {
    const c = newPhoneContent();
    expect(c).toMatchObject({ kind: 'new_sign_in', link: '/settings/security' });
    expect(c.body).toMatch(/^A phone was connected to your Autopilot account\./);
    expect(c.body).toContain('remove that phone');
    expect(URGENT_KINDS.has(c.kind)).toBe(true);
  });
});

describe('ready on your computer (T-732 §6)', () => {
  it('carries a count only, links to the app, and is not urgent or an account kind', () => {
    expect(readyOnComputerContent(1).body).toMatch(/^1 application is ready/);
    const c = readyOnComputerContent(3);
    expect(c).toMatchObject({ kind: 'ready_on_computer', link: '/applications' });
    expect(c.body).toMatch(/^3 applications are ready/);
    expect(URGENT_KINDS.has('ready_on_computer')).toBe(false);
    expect(ACCOUNT_KINDS.has('ready_on_computer')).toBe(false);
  });

  it('defaults to push on and email off, and keeps a saved choice', () => {
    expect(
      resolvePrefs({ notificationPrefs: null, quietHours: null, timezone: null }).channels
        .ready_on_computer,
    ).toEqual({
      email: false,
      push: true,
    });
    const saved = resolvePrefs({
      notificationPrefs: { kinds: { ready_on_computer: { push: false } } },
      quietHours: null,
      timezone: null,
    });
    expect(saved.channels.ready_on_computer).toEqual({ email: false, push: false });
  });
});

describe('visibility ending notice (T-975 D5)', () => {
  it('T-975: says how many days are left and names no fact of the card or company', () => {
    const week = visibilityEndingContent(1);
    const day = visibilityEndingContent(2);
    expect(week.title).toBe('Employers can find you for 7 more days');
    expect(day.title).toBe('Employers can find you for 1 more day');
    for (const c of [week, day]) {
      expect(c.kind).toBe('visibility_ending');
      expect(c.link).toBe('/settings');
      expect(c.body).toContain('Nothing renews by itself');
      expect(ACCOUNT_KINDS.has(c.kind)).toBe(true);
    }
  });

  it('T-975: the notice at the end says it ended, links settings to turn it on again and promises nothing', () => {
    const ended = visibilityEndingContent(3);
    expect(ended.title).toBe('Employers can no longer find you');
    expect(ended.link).toBe('/settings');
    expect(ended.body).not.toContain('Renew it');
    expect(ACCOUNT_KINDS.has(ended.kind)).toBe(true);
  });
});
