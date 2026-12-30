/**
 * Pure helpers for the notification settings screen (T-717 part 4). The words and the form step
 * live in `@autopilot/app-client/notifications` so the phone shows the same text (T-905); the
 * browser push state below is web only.
 */
export * from '@autopilot/app-client/notifications';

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
