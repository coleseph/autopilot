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
  new_matches: {
    label: 'New jobs for your saved searches',
    hint: 'A count of new jobs that match a saved search. Each search chooses email, push or both.',
  },
  new_sign_in: {
    label: 'New sign-ins',
    hint: 'Someone signed in from a browser this account has not used before. Always on.',
  },
  event_reminder: {
    label: 'Event reminders',
    hint: 'An event you registered for starts in a week, a day or an hour. Cancel your registration to stop them. Always on.',
  },
  visibility_ending: {
    label: 'Visibility to employers ending',
    hint: 'Employers can find you for a few more days; renew it in settings. Always on.',
  },
  employer_unverified: {
    label: 'Employer no longer verified',
    hint: 'A company you applied to in Autopilot is no longer verified. Always on.',
  },
  send_route_paused: {
    label: 'Automatic sending paused',
    hint: 'We paused automatic sending on a job site and your queued applications need one click. Always on.',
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

/** What the form needs: a `FormData` fits, and so does the phone's own form state. */
interface Form {
  get(name: string): unknown;
  has(name: string): boolean;
}

const text = (form: Form, key: string): string => {
  const v = form.get(key);
  return typeof v === 'string' ? v.trim() : '';
};

/** The settings form as the API body. A checkbox is on when its field is present. */
export function prefsBodyFromForm(form: Form): FormResult {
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
