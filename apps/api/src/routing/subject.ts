/**
 * CO-19 (TM-KEY-02): binds the KMS encryption context to the authenticated subject.
 *
 * IAM requires a user_id context on the data key but cannot tie its value to the caller's user,
 * so the API does. defineRoute runs every request that has a principal inside withSubject; while
 * it runs, every KMS call's context must name a user_id, and that user_id and every keyring
 * operation must be for that subject, or it throws SubjectMismatchError. Code outside a request (boot, sign-in provisioning
 * before a principal exists, background loops) has no subject and is unchanged.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  UserKeyring,
  type DataKey,
  type EncryptionContext,
  type KeyManagementService,
  type UserKey,
} from '@autopilot/crypto';

const subject = new AsyncLocalStorage<string>();

/** A key operation named a user other than the request's subject. Carries no user ids. */
export class SubjectMismatchError extends Error {
  constructor(readonly operation: string) {
    super(`key operation ${operation} is for a user other than the authenticated subject`);
    this.name = 'SubjectMismatchError';
  }
}

export function withSubject<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  return subject.run(userId, fn);
}

function assertSubject(userId: string | undefined, operation: string): void {
  const current = subject.getStore();
  if (current !== undefined && userId !== current) throw new SubjectMismatchError(operation);
}

/**
 * Inside a request every KMS context must name the subject. A context with no user_id is refused
 * too, so a future cipher keyed by something else cannot skip the binding unnoticed.
 */
function checkContext(context: EncryptionContext, operation: string): void {
  if (subject.getStore() === undefined) return;
  if (!Object.hasOwn(context, 'user_id')) throw new SubjectMismatchError(`${operation}.no_user_id`);
  assertSubject(context['user_id'], operation);
}

/** Wraps a KMS client so a request can only use encryption contexts for its own subject. */
export function subjectBoundKms(kms: KeyManagementService): KeyManagementService {
  return {
    async generateDataKey(keyId: string, context: EncryptionContext): Promise<DataKey> {
      checkContext(context, 'kms.generateDataKey');
      return await kms.generateDataKey(keyId, context);
    },
    async encrypt(keyId: string, plaintext: Uint8Array, context: EncryptionContext) {
      checkContext(context, 'kms.encrypt');
      return await kms.encrypt(keyId, plaintext, context);
    },
    async decrypt(keyId: string, blob: Uint8Array, context: EncryptionContext) {
      checkContext(context, 'kms.decrypt');
      return await kms.decrypt(keyId, blob, context);
    },
  };
}

/** A keyring whose cache cannot hand a request another user's DEK (the cache skips KMS). */
export class SubjectBoundKeyring extends UserKeyring {
  override get(userId: string): Promise<UserKey> {
    try {
      assertSubject(userId, 'keyring.get');
    } catch (err) {
      return Promise.reject(err as Error);
    }
    return super.get(userId);
  }

  override provision(userId: string): Promise<UserKey> {
    try {
      assertSubject(userId, 'keyring.provision');
    } catch (err) {
      return Promise.reject(err as Error);
    }
    return super.provision(userId);
  }

  override rewrap(userId: string, newWrappingKeyId: string): Promise<void> {
    try {
      assertSubject(userId, 'keyring.rewrap');
    } catch (err) {
      return Promise.reject(err as Error);
    }
    return super.rewrap(userId, newWrappingKeyId);
  }

  override shred(userId: string): Promise<void> {
    try {
      assertSubject(userId, 'keyring.shred');
    } catch (err) {
      return Promise.reject(err as Error);
    }
    return super.shred(userId);
  }
}
