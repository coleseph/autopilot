import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { registerNativePush, removeNativePush } from '@autopilot/app-client/notifications';
import { loadNeedsYou } from '@autopilot/app-client/needs-you';
import { keyOf, useData, useQuery } from '../data';
import { observeCall } from '../data/observed-call';
import { createSecureStore } from '../security/secure-store';
import { Button, Sheet, Text } from '../ui';
import { badgeCount } from './badge';
import { PUSH_COPY } from './copy';
import { createPushFlow, type PushFlow, type PushPort } from './push-flow';
import { pushStatus } from './push-status';
import { beforeSignOut } from './sign-out-hook';

/**
 * The push session (T-935 part 2). Mounted once under the data layer while someone is signed in:
 * it registers the token when permission is already granted, opens the right screen from a tap in
 * every app state, keeps the badge at the open needs-you count and, at the first helpful moment (a
 * needs-you item), offers our own sheet before the one system prompt. It never prompts at launch.
 */
export function PushRoot({
  port,
  apnsEnv,
  store: given,
}: {
  readonly port: PushPort;
  readonly apnsEnv: 'sandbox' | 'production';
  /** Where "the system prompt was shown" is kept; the secure flag store unless a test gives one. */
  readonly store?: PushStore;
}) {
  const { transport } = useData();
  const router = useRouter();
  const needs = useQuery(keyOf('needsYou.list'), loadNeedsYou);
  const [offer, setOffer] = useState(false);
  const dismissed = useRef(false);
  const store = useMemo(() => given ?? createSecureStore(), [given]);
  const flow = useRef<PushFlow | null>(null);
  flow.current ??= createFlow(port, apnsEnv, store, transport, (route) => {
    router.push(route);
  });

  usePushAttach(flow.current);
  usePushStatusBinding(flow.current);
  const open = needs.state.status === 'ready' ? needs.state.data.length : 0;
  usePushSync(flow.current, needs.state.status === 'ready', open, dismissed, setOffer);

  return (
    <AskSheet
      visible={offer}
      onAllow={() => {
        setOffer(false);
        void flow.current?.ask().catch(noop);
      }}
      onLater={() => {
        dismissed.current = true;
        setOffer(false);
      }}
    />
  );
}

/** Lets the Settings screen read the permission and open the system settings (T-935 part 3). */
function usePushStatusBinding(f: PushFlow | null): void {
  useEffect(() => {
    if (f === null) return undefined;
    pushStatus.bind({
      refresh: () =>
        f
          .sync(false)
          .then((plan) => {
            pushStatus.setPlan(plan, f.connected());
            return undefined;
          })
          .catch(noop),
      openSettings: () => f.showSettings().catch(noop),
    });
    return () => {
      pushStatus.bind(null);
    };
  }, [f]);
}

/** Starts tap handling and token rotation, and removes the token before sign-out ends the session. */
function usePushAttach(f: PushFlow | null): void {
  useEffect(() => {
    if (f === null) return undefined;
    let stop: (() => void) | undefined;
    let alive = true;
    void f
      .attach()
      .then((s) => {
        if (alive) stop = s;
        else s();
      })
      .catch(noop);
    const unhook = beforeSignOut(() => f.signOut());
    return () => {
      alive = false;
      stop?.();
      unhook();
    };
  }, [f]);
}

/** Reads the permission whenever the open count is known: registers, badges, or offers the sheet. */
function usePushSync(
  f: PushFlow | null,
  ready: boolean,
  open: number,
  dismissed: { readonly current: boolean },
  setOffer: (v: boolean) => void,
): void {
  useEffect(() => {
    if (f === null || !ready) return;
    void f
      .sync(open > 0)
      .then((plan) => {
        pushStatus.setPlan(plan, f.connected());
        if (plan.action === 'explain_then_ask' && !dismissed.current) setOffer(true);
        return f.badge(badgeCount(open));
      })
      .catch(noop);
  }, [f, ready, open, dismissed, setOffer]);
}

/** Push is a convenience: a failing native call is dropped, never shown, and never stops the app. */
const noop = (): void => undefined;

export type PushStore = Pick<ReturnType<typeof createSecureStore>, 'pushAsked' | 'markPushAsked'>;

function createFlow(
  port: PushPort,
  apnsEnv: 'sandbox' | 'production',
  store: PushStore,
  transport: ReturnType<typeof useData>['transport'],
  open: (route: string) => void,
): PushFlow {
  const call = observeCall(transport).call;
  return createPushFlow({
    port,
    apnsEnv,
    open,
    asked: {
      read: async () => ((await store.pushAsked()) ? 'asked' : 'never_asked'),
      mark: () => store.markPushAsked(),
    },
    register: async (body) => (await registerNativePush(call, body)).ok,
    remove: async () => (await removeNativePush(call)).ok,
  });
}

function AskSheet({
  visible,
  onAllow,
  onLater,
}: {
  readonly visible: boolean;
  readonly onAllow: () => void;
  readonly onLater: () => void;
}) {
  return (
    <Sheet visible={visible} title={PUSH_COPY.title} onClose={onLater} closeLabel={PUSH_COPY.later}>
      <Text>{PUSH_COPY.body}</Text>
      <Button onPress={onAllow}>{PUSH_COPY.allow}</Button>
    </Sheet>
  );
}
