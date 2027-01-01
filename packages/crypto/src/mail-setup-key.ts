/**
 * The key of one set-up's confirmation code (T-1017, docs/design/T-1013.md section 8, ADR-0043). Gmail's
 * confirmation is the one email code we may show, once, to the person who started the set-up. The sorter
 * may make a key and seal the code; it may never open one. The API opens it once, for that person. Each key
 * is generated under its own CMK (never the job mail key, never the copy key) with the context
 * `{ purpose: job_mail_setup, user_id, setup_id }`, and only its wrapped form is stored in `mail_setups`.
 * The ciphertext carries an algorithm id of its own (0x06), so no other key kind opens it.
 */
import { Alg, type AlgId } from './format.js';
import type { EncryptionContext, KeyManagementService } from './kms.js';
import { UserKey } from './user-key.js';

export const MAIL_SETUP_KEY_PURPOSE = 'job_mail_setup';

/** The KMS encryption context of one set-up's key; IAM requires all three entries. */
export function mailSetupKeyContext(userId: string, setupId: string): EncryptionContext {
  return { purpose: MAIL_SETUP_KEY_PURPOSE, user_id: userId, setup_id: setupId };
}

/** Where a sealed code is bound: the person and the set-up row, so that it opens for no other. */
export const mailSetupRef = (userId: string, setupId: string) =>
  ({ userId, table: 'mail_setups', column: 'enc_code', rowId: setupId }) as const;

export class MailSetupKey extends UserKey {
  constructor(
    userId: string,
    readonly setupId: string,
    dek: Uint8Array,
  ) {
    super(userId, 1, dek);
  }

  protected override get alg(): AlgId {
    return Alg.AES_256_GCM_MAIL_SETUP;
  }
}

/** The sorter's side: makes a key, cannot open one (its role has GenerateDataKey and no Decrypt). */
export class MailSetupWriter {
  constructor(
    private readonly kms: Pick<KeyManagementService, 'generateDataKey'>,
    /** The job-mail-setup CMK (alias/autopilot/<env>/job-mail-setup). */
    private readonly keyId: string,
  ) {}

  /** Seals a code for one set-up. Returns the ciphertext and the wrapped key, nothing else. */
  async seal(
    userId: string,
    setupId: string,
    code: string,
  ): Promise<{ readonly enc: Uint8Array; readonly wrapped: Uint8Array }> {
    const dk = await this.kms.generateDataKey(this.keyId, mailSetupKeyContext(userId, setupId));
    try {
      const key = new MailSetupKey(userId, setupId, dk.plaintext);
      return { enc: key.encrypt(mailSetupRef(userId, setupId), code), wrapped: dk.wrapped };
    } finally {
      dk.plaintext.fill(0);
    }
  }
}

/** The API's side: opens a stored code for its owner; KMS refuses any other user or set-up. */
export class MailSetupReader {
  constructor(
    private readonly kms: Pick<KeyManagementService, 'decrypt'>,
    private readonly keyId: string,
  ) {}

  async open(
    userId: string,
    setupId: string,
    sealed: { readonly enc: Uint8Array; readonly wrapped: Uint8Array },
  ): Promise<string> {
    const plain = await this.kms.decrypt(
      this.keyId,
      sealed.wrapped,
      mailSetupKeyContext(userId, setupId),
    );
    try {
      return new MailSetupKey(userId, setupId, plain).decryptString(
        mailSetupRef(userId, setupId),
        sealed.enc,
      );
    } finally {
      plain.fill(0);
    }
  }
}
