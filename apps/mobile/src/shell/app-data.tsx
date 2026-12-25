/**
 * The one data layer of the app (T-912 part 4, section 5 point 4). The root layout mounts it once,
 * so every screen reads through the same cache and the same step-up prompt, and no route makes its
 * own provider.
 *
 * - `session`: a real build with sign-in. The cache and prompt follow the T-910 session, and they
 *   are emptied whenever the session ends or the app lock engages (#666, #668).
 * - `fake`: the fake-API builds (T-908). The fake transport is swapped in here, at the root.
 * - `none`: a real build that cannot sign in yet. Every call is refused before it is sent.
 *
 * Default deny: until a session is signed in, screens behind `useSignedIn()` are not shown, and a
 * screen that renders anyway gets a transport that answers `signed_out` without a request.
 */
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { StyleSheet, View } from 'react-native';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import type { Session } from '../session/session';
import type { StepUp, StepUpView } from '../session/step-up/controller';
import { StepUpContext, StepUpProvider } from '../session/step-up/prompt';
import { ThisPhoneProvider, type ThisPhone } from '../settings/environment';
import { startSending, type SendingDeps } from '../telemetry/sender';
import { LockedScreen } from './locked-screen';
import { SessionBinding, useOptionalSession, useSession } from './session-binding';

/** The app lock as the data layer sees it (T-911 R10). */
export interface LockPort {
  readonly isLocked: () => boolean;
  readonly subscribe: (listener: (locked: boolean) => void) => () => void;
  /** Shows the system prompt; resolves whether the app is now unlocked. */
  readonly unlock: () => Promise<boolean>;
}

export type AppSource =
  | {
      readonly kind: 'session';
      readonly session: Session;
      readonly stepUp: StepUp;
      readonly lock?: LockPort;
      /** The app-lock setting, for the Security screen (T-931). */
      readonly appLock?: ThisPhone['appLock'];
    }
  | { readonly kind: 'fake'; readonly transport: Transport }
  | { readonly kind: 'none' };

const SignedInContext = createContext(false);

/** True when screens that show the person's data may render. */
export function useSignedIn(): boolean {
  return useContext(SignedInContext);
}

/** Refuses every call before anything is sent: no session, so nothing may reach the API. */
export function signedOutTransport(randomBytes: (n: number) => Uint8Array): Transport {
  return {
    kind: 'bearer',
    preflight: () => 'signed_out',
    options: () => Promise.reject(new Error('signed out')),
    randomBytes,
  };
}

const IDLE: StepUpView = { status: 'idle' };
const noop = (): void => undefined;

/**
 * A prompt that never opens. The fake API asks for no step-up, and a build with no session sends
 * nothing; a call that is refused anyway comes back as it was answered.
 */
export function directStepUp(): StepUp {
  return {
    view: () => IDLE,
    subscribe: () => noop,
    perform: (action) => action.run(),
    confirm: () => Promise.resolve(),
    dismiss: noop,
    screenChanged: noop,
    enrollUrl: () => '',
  };
}

interface Props {
  readonly source: AppSource;
  /** The current route, so a prompt opened on another route is cancelled when it changes. */
  readonly screen: string;
  readonly openLink: (url: string) => void;
  /** Tests pass their own cache; the app makes one for its lifetime. */
  readonly client?: QueryClient;
  readonly randomBytes: (n: number) => Uint8Array;
  /** Sends the health events (T-936), only while signed in and unlocked. */
  readonly telemetry?: Omit<SendingDeps, 'transport' | 'canSend'>;
  readonly children: ReactNode;
}

export function AppData({ source, client: given, children, ...rest }: Props) {
  const client = useMemo(() => given ?? new QueryClient(), [given]);
  if (source.kind === 'session')
    return (
      <SessionData {...rest} source={source} client={client}>
        {children}
      </SessionData>
    );
  return (
    <StaticData {...rest} source={source} client={client}>
      {children}
    </StaticData>
  );
}

/** Fake-API and not-yet-signable builds: a fixed transport and a prompt that never opens. */
function StaticData({
  source,
  client,
  randomBytes,
  children,
}: Omit<Props, 'source' | 'client'> & {
  readonly source: Exclude<AppSource, { kind: 'session' }>;
  readonly client: QueryClient;
}) {
  const transport = useMemo(
    () => (source.kind === 'fake' ? source.transport : signedOutTransport(randomBytes)),
    [source, randomBytes],
  );
  const stepUp = useMemo(directStepUp, []);
  const phone = useMemo(memoryPhone, []);
  return (
    <SignedInContext.Provider value={source.kind === 'fake'}>
      <DataProvider client={client} transport={transport}>
        <StepUpContext.Provider value={stepUp}>
          <ThisPhoneProvider phone={phone}>{children}</ThisPhoneProvider>
        </StepUpContext.Provider>
      </DataProvider>
    </SignedInContext.Provider>
  );
}

/** A phone with no pairing and an app-lock setting held in memory (fake-API and unsignable builds). */
function memoryPhone(): ThisPhone {
  let on = false;
  return {
    pairingId: () => null,
    signOut: () => Promise.resolve(),
    appLock: {
      enabled: () => Promise.resolve(on),
      set: (next) => {
        on = next;
        return Promise.resolve();
      },
    },
  };
}

const NEVER_LOCKED: LockPort = {
  isLocked: () => false,
  subscribe: () => noop,
  unlock: () => Promise.resolve(true),
};

function SessionData({
  source,
  client,
  screen,
  openLink,
  randomBytes,
  telemetry,
  children,
}: Omit<Props, 'source' | 'client'> & {
  readonly source: Extract<AppSource, { kind: 'session' }>;
  readonly client: QueryClient;
}) {
  const { session, stepUp } = source;
  const lock = source.lock ?? NEVER_LOCKED;
  const locked = useSyncExternalStore(lock.subscribe, lock.isLocked, lock.isLocked);
  // While locked, nothing may be fetched behind the lock screen: calls are refused before sending.
  const transport = useMemo(
    () => (locked ? signedOutTransport(randomBytes) : session.transport),
    [locked, randomBytes, session],
  );
  // Sign-out, an expired or revoked session, and the app lock all end with nothing left to show:
  // the cache is empty and a prompt left open never resumes (#666, #668).
  const end = useMemo(
    () => () => {
      client.clear();
      stepUp.dismiss();
    },
    [client, stepUp],
  );
  useEffect(
    () =>
      lock.subscribe((now) => {
        if (now) end();
      }),
    [lock, end],
  );
  useHealthSending(telemetry, session, lock, locked);
  return (
    <SessionBinding session={session} client={client} onSessionEnd={end}>
      {/* While locked, the app under the cover is hidden from VoiceOver and TalkBack too. */}
      <View
        style={styles.fill}
        accessibilityElementsHidden={locked}
        importantForAccessibility={locked ? 'no-hide-descendants' : 'auto'}
      >
        <SignedInGate>
          <DataProvider client={client} transport={transport}>
            <StepUpProvider stepUp={stepUp} screen={screen} openLink={openLink}>
              <SessionPhone session={session} appLock={source.appLock}>
                {children}
              </SessionPhone>
            </StepUpProvider>
          </DataProvider>
        </SignedInGate>
      </View>
      {locked ? <LockedScreen onUnlock={() => lock.unlock()} /> : null}
    </SessionBinding>
  );
}

/** Health events go out only while the session is signed in and the app is unlocked (T-936). */
function useHealthSending(
  telemetry: Props['telemetry'],
  session: Session,
  lock: LockPort,
  locked: boolean,
): void {
  const isSignedIn = (): boolean => session.view().state === 'signed_in';
  const signedIn = useSyncExternalStore((l) => session.subscribe(l), isSignedIn, isSignedIn);
  useEffect(() => {
    if (telemetry === undefined || !signedIn || locked) return;
    return startSending({
      ...telemetry,
      transport: session.transport,
      canSend: () => session.view().state === 'signed_in' && !lock.isLocked(),
    });
  }, [telemetry, signedIn, locked, session, lock]);
}

/** This phone's pairing and sign-out for the settings screens; sign-out also empties the cache. */
function SessionPhone({
  session,
  appLock,
  children,
}: {
  readonly session: Session;
  readonly appLock: ThisPhone['appLock'] | undefined;
  readonly children: ReactNode;
}) {
  const { signOut } = useSession();
  const phone = useMemo<ThisPhone>(
    () => ({
      pairingId: () => session.pairingId(),
      signOut,
      appLock: appLock ?? memoryPhone().appLock,
    }),
    [session, signOut, appLock],
  );
  return <ThisPhoneProvider phone={phone}>{children}</ThisPhoneProvider>;
}

function SignedInGate({ children }: { readonly children: ReactNode }) {
  const signedIn = useOptionalSession()?.view.state === 'signed_in';
  return <SignedInContext.Provider value={signedIn}>{children}</SignedInContext.Provider>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
