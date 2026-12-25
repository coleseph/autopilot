/**
 * The system browser auth session (T-910 section 2): ASWebAuthenticationSession on iOS, Custom
 * Tabs plus the App Link on Android. On iOS 17.4+ expo-web-browser hands an https return link to
 * `.https(host, path)`, so only our claimed link ends the session.
 */
import { openAuthSessionAsync } from 'expo-web-browser';
import type { Browser, BrowserResult } from '../ports';

export function expoBrowser(open: typeof openAuthSessionAsync = openAuthSessionAsync): Browser {
  return {
    async openAuthSession(
      url: string,
      returnUrl: string,
      options?: { readonly ephemeral?: boolean },
    ): Promise<BrowserResult> {
      const result =
        options?.ephemeral === true
          ? await open(url, returnUrl, { preferEphemeralSession: true })
          : await open(url, returnUrl);
      // Every other ending (cancel, dismiss, locked, opened) is a user who went back.
      if (result.type === 'success' && 'url' in result) return { type: 'success', url: result.url };
      return { type: 'cancel' };
    },
  };
}
