import { NOTIFICATION_KINDS, type NotificationKind } from '@autopilot/contracts';
import { routeFor } from '../links';

/**
 * What a push payload may carry (T-934 D2): a kind and a notification id, nothing else. The phone
 * builds everything it shows from the table below, keyed by the contract's own kinds, so a kind
 * the server gains is a type error here until it has text, a channel and a screen.
 */
export function isPushKind(v: unknown): v is NotificationKind {
  return typeof v === 'string' && (NOTIFICATION_KINDS as readonly string[]).includes(v);
}

interface KindInfo {
  /** Localization key stem: `notify.<kind>.title` and `.body`. */
  readonly title: string;
  readonly body: string;
  /** The web path a tap opens, resolved through the link table (T-915). */
  readonly web: string;
  /** Android channel; account notices share one quiet channel. */
  readonly channel: 'needs_you' | 'interview' | 'status' | 'digest' | 'computer' | 'account';
}

/** Lock-screen text never names a job, company or person. */
export const KIND_INFO: Readonly<Record<NotificationKind, KindInfo>> = {
  needs_you: {
    title: 'Something needs you',
    body: 'Open Autopilot to review it.',
    web: '/today',
    channel: 'needs_you',
  },
  interview: {
    title: 'Interview update',
    body: 'Open Autopilot to see it.',
    web: '/interviews',
    channel: 'interview',
  },
  status_change: {
    title: 'An application changed',
    body: 'Open Autopilot to see what changed.',
    web: '/applications',
    channel: 'status',
  },
  digest: {
    title: 'Your daily summary is ready',
    body: 'Open Autopilot to read it.',
    web: '/today',
    channel: 'digest',
  },
  ready_on_computer: {
    title: 'An application is ready',
    body: 'Finish it on your computer.',
    web: '/applications',
    channel: 'computer',
  },
  new_matches: {
    title: 'New jobs for your saved searches',
    body: 'Open Autopilot to look.',
    web: '/jobs',
    channel: 'status',
  },
  export_ready: {
    title: 'Your data export is ready',
    body: 'Open Autopilot to download it.',
    web: '/settings',
    channel: 'account',
  },
  billing_blocked: {
    title: 'Billing needs attention',
    body: 'Open Autopilot to fix it.',
    web: '/settings',
    channel: 'account',
  },
  new_sign_in: {
    title: 'New sign-in to your account',
    body: 'Open Autopilot to check it was you.',
    web: '/settings',
    channel: 'account',
  },
  event_reminder: {
    title: 'Your event starts soon',
    body: 'Open it for the schedule and your booked times.',
    web: '/events',
    channel: 'account',
  },
  visibility_ending: {
    title: 'Employers can find you for a few more days',
    body: 'Renew in settings to stay visible.',
    web: '/settings',
    channel: 'account',
  },
  employer_unverified: {
    title: 'News about an application you sent',
    body: 'Open Autopilot to read it. You do not have to do anything.',
    web: '/applications',
    channel: 'account',
  },
  send_route_paused: {
    title: 'Automatic sending is paused',
    body: 'Some applications need one click from you.',
    web: '/applications',
    channel: 'account',
  },
};

/** The screen a tap opens. An unknown kind or a missing payload opens Today. */
export function routeForPush(data: unknown): string {
  const kind =
    typeof data === 'object' && data !== null ? (data as { kind?: unknown }).kind : undefined;
  return isPushKind(kind) ? routeFor(KIND_INFO[kind].web, null) : '/today';
}
