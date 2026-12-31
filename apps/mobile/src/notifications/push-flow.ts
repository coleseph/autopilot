/**
 * The push flow with no native module in it (T-935 part 2): permission, token registration,
 * tap routing and sign-out cleanup, over a `PushPort` the real build backs with expo-notifications
 * and the tests back with a fake. A token is S2: it goes to the API and nowhere else, never into a
 * log, a trace or an error message.
 */
import { NativePushRegisterBody, type NativePushRegisterInput } from '@autopilot/contracts';
import { needsRegister } from './badge';
import { routeForPush } from './kinds';
import {
  planPermission,
  type AskState,
  type OsPermission,
  type PermissionPlan,
} from './permission';

export interface DeviceToken {
  readonly provider: 'apns' | 'fcm';
  readonly token: string;
}

/** What the flow needs from the operating system. */
export interface PushPort {
  permission(): Promise<OsPermission>;
  /** Shows the system prompt. The system shows it at most once. */
  request(): Promise<OsPermission>;
  deviceToken(): Promise<DeviceToken | null>;
  onTokenChange(listener: (token: DeviceToken) => void): () => void;
  /** Android channels (D6); a no-op on iOS. */
  setChannels(): Promise<void>;
  setBadge(count: number): Promise<void>;
  /** The payload data of the tap that started the app, if one did. */
  firstResponse(): Promise<unknown>;
  onResponse(listener: (data: unknown) => void): () => void;
  openSettings(): Promise<void>;
}

export interface AskStore {
  read(): Promise<AskState>;
  mark(): Promise<void>;
}

export interface PushFlowDeps {
  readonly port: PushPort;
  readonly asked: AskStore;
  /** PUT /v1/notifications/push/native. True when the server accepted it. */
  readonly register: (body: NativePushRegisterInput) => Promise<boolean>;
  /** DELETE /v1/notifications/push/native. */
  readonly remove: () => Promise<boolean>;
  /** Opens a phone route (the tap target). */
  readonly open: (route: string) => void;
  /** Sent with an iOS token: the build variant decides sandbox or production. */
  readonly apnsEnv: 'sandbox' | 'production';
}

export interface PushFlow {
  /** Reads the permission and, when granted, registers the token. Never prompts. */
  sync(helpful: boolean): Promise<PermissionPlan>;
  /** The person agreed on our own sheet: the system prompt, once. */
  ask(): Promise<OsPermission>;
  /** Starts tap handling and token rotation. Returns the function that stops them. */
  attach(): Promise<() => void>;
  badge(count: number): Promise<void>;
  /** Removes this phone's token. Best effort: sign-out never waits on it for long. */
  signOut(): Promise<void>;
  showSettings(): Promise<void>;
  /** True while the server holds this phone's current token (it took the last registration). */
  connected(): boolean;
}

/** The request body for a token, checked against the contract; null when it does not fit. */
function bodyFor(
  t: DeviceToken,
  apnsEnv: 'sandbox' | 'production',
): NativePushRegisterInput | null {
  const candidate = t.provider === 'apns' ? { ...t, apnsEnv } : t;
  const parsed = NativePushRegisterBody.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function createPushFlow(deps: PushFlowDeps): PushFlow {
  const { port } = deps;
  let lastSent: string | null = null;
  let granted = false;

  async function send(t: DeviceToken | null): Promise<void> {
    if (t === null || !needsRegister(lastSent, t.token)) return;
    const checked = bodyFor(t, deps.apnsEnv);
    if (checked === null) return;
    // Remembered only after the server took it, so a failed attempt is tried again next time.
    if (await deps.register(checked)) lastSent = t.token;
  }

  async function registerNow(): Promise<void> {
    granted = true;
    await port.setChannels();
    await send(await port.deviceToken());
  }

  return {
    async sync(helpful) {
      const plan = planPermission({
        os: await port.permission(),
        asked: await deps.asked.read(),
        helpful,
      });
      if (plan.action === 'register') await registerNow();
      else granted = false;
      return plan;
    },
    async ask() {
      // Marked first: if the app dies while the system prompt is up, it is never asked twice.
      await deps.asked.mark();
      const os = await port.request();
      if (os === 'granted') await registerNow();
      return os;
    },
    async attach() {
      const first = await port.firstResponse();
      if (first !== null && first !== undefined) deps.open(routeForPush(first));
      const stopTaps = port.onResponse((data) => {
        deps.open(routeForPush(data));
      });
      const stopTokens = port.onTokenChange((t) => {
        if (granted) void send(t).catch(() => undefined);
      });
      return () => {
        stopTaps();
        stopTokens();
      };
    },
    connected: () => lastSent !== null,
    async badge(count) {
      if (granted) await port.setBadge(count);
    },
    async signOut() {
      lastSent = null;
      const wasGranted = granted;
      granted = false;
      // Always asked, granted or not: a token registered earlier stays paired with the account
      // when the person has since turned notifications off, and the next person on this phone
      // must never receive it. The DELETE is idempotent.
      await deps.remove();
      if (wasGranted) await port.setBadge(0);
    },
    showSettings: () => port.openSettings(),
  };
}
