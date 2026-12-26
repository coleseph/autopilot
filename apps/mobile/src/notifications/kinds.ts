import { routeFor } from '../links';

/**
 * What a push payload may carry (T-934 D2): a kind and a notification id, nothing else. The phone
 * builds everything it shows from this table, so no payload ever holds text.
 */
export const PUSH_KINDS = [
  'needs_you',
  'interview',
  'status_change',
  'digest',
  'ready_on_computer',
  'export_ready',
  'billing_blocked',
  'new_sign_in',
] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

export function isPushKind(v: unknown): v is PushKind {
  return typeof v === 'string' && (PUSH_KINDS as readonly string[]).includes(v);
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
export const KIND_INFO: Readonly<Record<PushKind, KindInfo>> = {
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
};

/** The screen a tap opens. An unknown kind or a missing payload opens Today. */
export function routeForPush(data: unknown): string {
  const kind =
    typeof data === 'object' && data !== null ? (data as { kind?: unknown }).kind : undefined;
  return isPushKind(kind) ? routeFor(KIND_INFO[kind].web, null) : '/today';
}
