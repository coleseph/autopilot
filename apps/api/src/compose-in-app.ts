/** What the API needs to send an application inside the app (T-969 part 4). */
import { SharedCopyKeyService, type KeyManagementService } from '@autopilot/crypto';
import { sharedWriter } from '@autopilot/sending';
import { createInAppSendService } from './applications/in-app.js';
import type { Ctx, Keys } from './compose-context.js';
import type { AppDeps } from './deps.js';
import type { ObjectStore } from './files/ports.js';
import { sharedCopyKms } from './routing/subject.js';

/** Undefined on AWS without the copies' own key: then no application is sent in the app. */
export const sharedCopyKeys = (kms: KeyManagementService, keyId: string | undefined) =>
  keyId === undefined ? undefined : new SharedCopyKeyService(sharedCopyKms(kms), keyId);

export /** T-969: a person's own Send. Files go to the same store as automatic sends, under `shared/` only. */
function inAppSend(
  data: Ctx['data'],
  { keyring, copyKeys }: Keys,
  store: ObjectStore,
): Pick<AppDeps, 'inAppSend'> {
  if (copyKeys === undefined) return {};
  const shared = sharedWriter((key, sealed) => store.put('clean', key, sealed));
  return { inAppSend: createInAppSendService({ data, keys: keyring, copyKeys, store: shared }) };
}
