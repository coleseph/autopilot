/**
 * Pure helpers for the notification settings screen (T-717 part 4): the words for each kind, the
 * form to API body step, the time zone list, and the push button's state. Nothing here touches the
 * network or the browser, so all of it is unit tested.
 */
import {
  NOTIFICATION_KINDS,
  SetNotificationPrefsBody,
  isAccountKind,
  type NotificationKind,
  type SetNotificationPrefsInput,
} from '@autopilot/contracts';

export const KIND_TEXT: Readonly<Record<NotificationKind, { label: string; hint: string }>> = {
  needs_you: {
    label: 'Needs you',
    hint: 'An application is stuck and waits for your answer.',
  },
  interview: { label: 'Interviews', hint: 'An employer asked to talk or a time is set.' },
  status_change: { label: 'Application updates', hint: 'An application moved to a new stage.' },
  digest: { label: 'Daily digest', hint: 'One summary of the day, at the hour you pick.' },
  export_ready: { label: 'Data export ready', hint: 'Your export is ready to download.' },
  billing_blocked: { label: 'Billing problems', hint: 'A payment needs attention.' },
  ready_on_computer: {
    label: 'Ready on your computer',
    hint: 'Applications you approved wait for you to submit them in Chrome. At most once a day.',
  },
  new_sign_in: {
    label: 'New sign-ins',
    hint: 'Someone signed in from a browser this account has not used before. Always on.',
  },
};

export const FIELD = {
  quietEnabled: 'quietEnabled',
  quietStart: 'quietStart',
  quietEnd: 'quietEnd',
  digestHour: 'digestHour',
  timezone: 'timezone',
} as const;
export const channelField = (channel: 'email' | 'push', kind: NotificationKind): string =>
  `${channel}:${kind}`;

export type FormResult =
  | { readonly ok: true; readonly body: SetNotificationPrefsInput }
  | { readonly ok: false; readonly fieldErrors: Readonly<Record<string, string>> };

const text = (form: FormData, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** The settings form as the API body. A checkbox is on when its field is present. */
export function prefsBodyFromForm(form: FormData): FormResult {
  const body = {
    kinds: NOTIFICATION_KINDS.filter((k) => !isAccountKind(k)).map((kind) => ({
      kind,
      email: form.has(channelField('email', kind)),
      push: form.has(channelField('push', kind)),
    })),
    digestHour: Number(text(form, FIELD.digestHour)),
    quiet: {
      enabled: form.has(FIELD.quietEnabled),
      start: text(form, FIELD.quietStart),
      end: text(form, FIELD.quietEnd),
    },
    timezone: text(form, FIELD.timezone),
  };
  const parsed = SetNotificationPrefsBody.safeParse(body);
  if (parsed.success) return { ok: true, body: parsed.data };
  const fieldErrors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const head = String(issue.path[0] ?? '');
    const name =
      head === 'quiet'
        ? issue.path[1] === 'end'
          ? FIELD.quietEnd
          : FIELD.quietStart
        : head === 'digestHour'
          ? FIELD.digestHour
          : FIELD.timezone;
    fieldErrors[name] ??= MESSAGE[name] ?? 'Check this value.';
  }
  return { ok: false, fieldErrors };
}

const MESSAGE: Readonly<Record<string, string>> = {
  [FIELD.quietStart]: 'Pick a start time, like 22:00.',
  [FIELD.quietEnd]: 'Pick an end time, like 07:00.',
  [FIELD.digestHour]: 'Pick an hour from 0 to 23.',
  [FIELD.timezone]: 'Pick a time zone from the list.',
};

export const hourLabel = (h: number): string => `${String(h).padStart(2, '0')}:00`;

/** Zone names for the select: the browser's list, the saved one, and UTC, sorted. */
export function timezoneOptions(current: string): string[] {
  let zones: string[];
  try {
    zones = Intl.supportedValuesOf('timeZone');
  } catch {
    zones = [];
  }
  return [...new Set([...zones, 'UTC', current])].sort((a, b) => a.localeCompare(b));
}

export type PushState = 'unavailable' | 'install_first' | 'unsupported' | 'blocked' | 'off' | 'on';

/** What the push section shows, from what the deployment and the browser report. */
export function pushState(input: {
  readonly vapidKey: string | null;
  readonly supported: boolean;
  readonly permission: 'default' | 'granted' | 'denied';
  readonly subscribed: boolean;
  /** iPhone or iPad in Safari, outside an installed Home Screen app (T-731). */
  readonly needsHomeScreen?: boolean;
}): PushState {
  if (input.vapidKey === null) return 'unavailable';
  // iOS exposes no PushManager to a page that is not installed, so say how to get it instead of
  // offering a button that cannot work.
  if (input.needsHomeScreen === true) return 'install_first';
  if (!input.supported) return 'unsupported';
  if (input.permission === 'denied') return 'blocked';
  return input.subscribed && input.permission === 'granted' ? 'on' : 'off';
}

export const PUSH_TEXT: Readonly<Record<PushState, string>> = {
  unavailable: 'Push notifications are not available yet.',
  install_first:
    'To get push on iPhone or iPad, tap Share, then Add to Home Screen, and open Autopilot from the Home Screen. Then turn push on here.',
  unsupported: 'This browser cannot receive push notifications.',
  blocked: 'Notifications blocked in browser settings. Allow them for this site, then try again.',
  off: 'Push is off for this browser.',
  on: 'Push is on for this browser.',
};

/** The VAPID key as the bytes `pushManager.subscribe` wants. */
export function applicationServerKey(base64url: string): Uint8Array<ArrayBuffer> {
  const padded = base64url.replaceAll('-', '+').replaceAll('_', '/');
  const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * True on an iPhone or iPad that is not running the installed app: Safari offers web push only to
 * a site added to the Home Screen. iPadOS reports itself as a Mac, so touch points tell them apart.
 */
export function needsHomeScreen(env: {
  readonly userAgent: string;
  readonly platform: string;
  readonly maxTouchPoints: number;
  readonly standalone: boolean;
}): boolean {
  const ios =
    /iPhone|iPad|iPod/.test(env.userAgent) ||
    (env.platform === 'MacIntel' && env.maxTouchPoints > 1);
  return ios && !env.standalone;
}
