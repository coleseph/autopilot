/**
 * Whether the phone can sign in (T-910 section 10). The session core, the browser, crypto and
 * first-run adapters, and T-911's Keychain/Keystore vault and Secure Enclave/StrongBox device key
 * are all built and wired (T-910 part 3b, `security/native-session.ts`). A native adapter that is not
 * ready goes back on this list, which hides the sign-in button in every build.
 */
export const NATIVE_ADAPTERS_PENDING: readonly string[] = [];

export function isSessionReady(): boolean {
  return NATIVE_ADAPTERS_PENDING.length === 0;
}
