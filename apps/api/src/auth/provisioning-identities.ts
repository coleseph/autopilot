import type { UserKeyring } from '@autopilot/crypto';
import type { IdentityStore } from './services.js';

/** Creates the user's data key right after the users row, so every account has one (T-104). */
export function provisioningIdentities(inner: IdentityStore, keyring: UserKeyring): IdentityStore {
  return {
    ...inner,
    async createUser(input) {
      const id = await inner.createUser(input);
      await keyring.provision(id);
      return id;
    },
  };
}
