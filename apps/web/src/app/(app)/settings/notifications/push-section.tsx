'use client';

/**
 * The push section of the notification settings (T-717 part 4, docs/design/T-717.md section 8).
 * "Turn on for this browser" asks for permission, registers the service worker, subscribes with the
 * deployment's VAPID key and hands the subscription to a server action; the browser never sees the
 * session cookies. Permission denied shows where to change it instead of retrying. What each state
 * says comes from `pushState` (unit tested); this file only reads the browser and wires clicks.
 */
import { Button, InlineStatus } from '@autopilot/ui';
import { useEffect, useState } from 'react';
import {
  PUSH_TEXT,
  applicationServerKey,
  needsHomeScreen,
  pushState,
  type PushState,
} from '../../../../lib/notifications-view.js';
import { subscribePushAction, unsubscribePushAction, type PushActionResult } from './actions.js';

const SW_URL = '/sw.js';
const FAILED: Readonly<Record<Exclude<PushActionResult, 'ok'>, string>> = {
  invalid: 'This browser gave a subscription we cannot use.',
  unavailable: 'Push is not available right now. Try again later.',
  signed_out: 'You have been signed out. Sign in again and retry.',
};

/** Safari on an iPhone or iPad outside the installed Home Screen app (T-731). */
const notInstalledOnIos = (): boolean =>
  needsHomeScreen({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone:
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as { standalone?: boolean }).standalone === true,
  });

const supported = (): boolean =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export function PushSection({ vapidKey }: { readonly vapidKey: string | null }) {
  // `null` until the browser has been asked (server and first client render agree).
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    const flag = { live: true };
    void (async () => {
      let subscribed = false;
      if (supported() && Notification.permission === 'granted') {
        const reg = await navigator.serviceWorker.getRegistration(SW_URL);
        const existing = await reg?.pushManager.getSubscription();
        subscribed = existing !== null && existing !== undefined;
      }
      if (!flag.live) return;
      setState(
        pushState({
          vapidKey,
          supported: supported(),
          permission: supported() ? Notification.permission : 'default',
          subscribed,
          needsHomeScreen: notInstalledOnIos(),
        }),
      );
    })();
    return () => {
      flag.live = false;
    };
  }, [vapidKey]);

  async function turnOn() {
    if (vapidKey === null) return;
    setBusy(true);
    setProblem('');
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'blocked' : 'off');
        return;
      }
      const reg = await navigator.serviceWorker.register(SW_URL, { scope: '/' });
      await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: applicationServerKey(vapidKey),
      });
      const json = sub.toJSON();
      const result = await subscribePushAction({
        endpoint: json.endpoint,
        keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth },
      });
      if (result === 'ok') setState('on');
      else {
        await sub.unsubscribe();
        setProblem(FAILED[result]);
      }
    } catch {
      setProblem('Could not turn on push in this browser. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function turnOff() {
    setBusy(true);
    setProblem('');
    try {
      const reg = await navigator.serviceWorker.getRegistration(SW_URL);
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await unsubscribePushAction(sub.endpoint);
        await sub.unsubscribe();
      }
      setState('off');
    } catch {
      setProblem('Could not turn off push in this browser. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="push-heading">
      <h2 id="push-heading">Push on this browser</h2>
      <p data-testid="push-state">{state === null ? 'Checking this browser…' : PUSH_TEXT[state]}</p>
      {state === 'off' ? (
        <Button type="button" onClick={() => void turnOn()} pending={busy}>
          Turn on for this browser
        </Button>
      ) : null}
      {state === 'on' ? (
        <Button type="button" variant="secondary" onClick={() => void turnOff()} pending={busy}>
          Turn off for this browser
        </Button>
      ) : null}
      <InlineStatus tone="danger">{problem}</InlineStatus>
    </section>
  );
}
