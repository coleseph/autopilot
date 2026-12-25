/**
 * Whether the phone can sign in yet (T-910 section 10). The session core and the browser, crypto
 * and first-run adapters are built; the Keychain/Keystore vault and the Secure Enclave/StrongBox
 * device key come with T-911. Until both exist this stays false, so no build shows a sign-in that
 * would keep a token anywhere but the vault.
 */
export const NATIVE_ADAPTERS_PENDING: readonly string[] = ['vault', 'deviceKey'];

export function isSessionReady(): boolean {
  return NATIVE_ADAPTERS_PENDING.length === 0;
}
