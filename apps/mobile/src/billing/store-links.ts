/**
 * What the phone asks its store (T-933 section 2): the storefront, the Android reporting token for a
 * link-out, and how a payment link is opened. The native module `StoreLinks` (a later part of T-933)
 * is the only code that talks to StoreKit or the Play Billing Library; until it is built in, or
 * wherever it is missing (Expo Go, jest), the storefront is `unknown`, which hides every link.
 */
import { createContext, useContext } from 'react';
import { Linking, Platform } from 'react-native';
import type { AppClient, Storefront } from '@autopilot/app-client/billing';

/** A store that does not answer in this long means "no links". */
export const STORE_TIMEOUT_MS = 3000;

export type LaunchResult = 'opened' | 'canceled' | 'failed';

export interface StoreLinks {
  readonly platform: AppClient;
  /** Never rejects: an error or a slow store is `unknown`. Read again on every use, never cached. */
  readonly storefront: () => Promise<Storefront>;
  /** A fresh one-use token for one Android link-out, or null (never cached, never logged). */
  readonly androidLinkToken: () => Promise<string | null>;
  /** Opens a Stripe URL in the system browser the way the platform's program requires. */
  readonly open: (url: string) => Promise<LaunchResult>;
}

/** Resolves to `fallback` when the promise rejects or takes longer than `ms`. */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => {
      resolve(fallback);
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** The phone's own store links. Without the native module the storefront is unknown. */
export const systemStoreLinks: StoreLinks = {
  platform: Platform.OS === 'ios' ? 'ios' : 'android',
  storefront: () => Promise.resolve('unknown'),
  androidLinkToken: () => Promise.resolve(null),
  open: async (url) => {
    try {
      await Linking.openURL(url);
      return 'opened';
    } catch {
      return 'failed';
    }
  },
};

export const StoreLinksContext = createContext<StoreLinks>(systemStoreLinks);
export const useStoreLinks = (): StoreLinks => useContext(StoreLinksContext);
