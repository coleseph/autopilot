/**
 * The real session for a build that can sign in (T-910 part 3b): the T-910 core over T-911's
 * Keychain/Keystore vault and Secure Enclave/StrongBox device key, the system browser, expo-crypto
 * and the first-run marker. Built once, at start, by `appSource()`. It lives in src/security because
 * only this folder may reach the device key and the secure store (T-911 R2).
 */
import Constants from 'expo-constants';
import { AppState, Platform } from 'react-native';
import { readAppVersion } from '../config/app-version';
import { runtimeConfig } from '../config/runtime';
import { markUpdateRequired } from '../data/update-required';
import { createAppLock, systemAuthenticate } from './app-lock';
import { createDeviceKey } from './device-key';
import { fileFirstRun } from './first-run';
import { createLog } from './log';
import { createSecureStore } from './secure-store';
import { expoBrowser } from '../session/adapters/browser';
import { expoCrypto } from '../session/adapters/crypto';
import type { Clock, SessionConfig, SessionPorts } from '../session/ports';
import { createSession } from '../session/session';
import { createStepUp } from '../session/step-up/controller';
import type { AppSource } from '../shell/app-data';

const clock: Clock = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    }),
  timeout: (ms, fire) => {
    const id = setTimeout(fire, ms);
    return () => {
      clearTimeout(id);
    };
  },
};

export function makeAppSession(): Extract<AppSource, { kind: 'session' }> {
  const runtime = runtimeConfig();
  const store = createSecureStore();
  const platform = Platform.OS === 'ios' ? 'ios' : 'android';
  // Sent on every call (T-914); a build with no usable version sends none.
  const appVersion = readAppVersion(Constants.expoConfig?.version);
  const config: SessionConfig = {
    apiOrigin: runtime.apiOrigin,
    webOrigin: runtime.webOrigin,
    // A plain name the pairing page suggests; the person can change it there.
    deviceLabel: platform === 'ios' ? 'iPhone' : 'Android phone',
    platform,
    ...(appVersion === undefined ? {} : { appVersion }),
    // Every variant checks what it receives with the contracts' schemas (T-904 D2): an old build in
    // the field meets a newer API.
    validateResponses: true,
  };
  const ports: SessionPorts = {
    vault: store.vault,
    deviceKey: createDeviceKey(),
    browser: expoBrowser(),
    crypto: expoCrypto(),
    firstRun: fileFirstRun(),
    clock,
    fetch: globalThis.fetch.bind(globalThis),
    // No sink yet: reason codes are dropped until a dev log viewer exists (T-911 R12).
    log: createLog(null),
    // The API answered 426: the root shows the update page, push included (T-914).
    onUpdateRequired: markUpdateRequired,
  };
  const session = createSession(ports, config);
  const stepUp = createStepUp({ ports, config, transport: session.transport });
  // The root's data layer empties the cache when the lock engages (its lock signal), so the lock
  // itself has nothing more to clear here.
  const lock = createAppLock({
    enabled: () => store.appLockEnabled(),
    authenticate: systemAuthenticate,
    clearCache: () => undefined,
    now: () => clock.now(),
  });
  AppState.addEventListener('change', (state) => {
    if (state === 'background') lock.onBackground();
    if (state === 'active') void lock.onForeground();
  });
  void lock.start();
  void session.start();
  return {
    kind: 'session',
    session,
    stepUp,
    lock,
    appLock: { enabled: () => store.appLockEnabled(), set: (on) => store.setAppLock(on) },
  };
}
