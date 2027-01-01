/**
 * Per-message keys for the 7-day readable copy of employers' replies (T-1015 part 2, Security's
 * ruling of 2027-01-01, docs/design/T-1013.md section 5).
 *
 * The sorter may make a message's key and write the copy; it may never open one. The API opens the
 * key for the person's own session. Each key is generated under its own CMK (never the job mail key
 * that protects raw mail) with the context `{ purpose: job_mail_copy, user_id, message_id }`, and only
 * its wrapped form is stored in the person's `inbound_messages` row. The ciphertext carries an
 * algorithm id of its own (0x05), so no other key kind opens it and this key opens no other kind.
 */
import { Alg, type AlgId } from './format.js';
import type { EncryptionContext, KeyManagementService } from './kms.js';
import { UserKey } from './user-key.js';

export const MAIL_COPY_KEY_PURPOSE = 'job_mail_copy';

/** The KMS encryption context of one message's key; IAM requires all three entries. */
export function mailCopyKeyContext(userId: string, messageId: string): EncryptionContext {
  return { purpose: MAIL_COPY_KEY_PURPOSE, user_id: userId, message_id: messageId };
}

/** Where a sealed copy is bound: the person and the message row, so that it opens for no other. */
export const mailCopyRef = (userId: string, messageId: string) =>
  ({ userId, table: 'inbound_messages', column: 'copy', rowId: messageId }) as const;

export class MailCopyKey extends UserKey {
  constructor(
    userId: string,
    readonly messageId: string,
    dek: Uint8Array,
  ) {
    super(userId, 1, dek);
  }

  protected override get alg(): AlgId {
    return Alg.AES_256_GCM_MAIL_COPY;
  }
}

/** The sorter's side: makes a key, cannot open one (its role has GenerateDataKey and no Decrypt). */
export class MailCopyWriter {
  constructor(
    private readonly kms: Pick<KeyManagementService, 'generateDataKey'>,
    /** The job-mail-copy CMK (alias/autopilot/<env>/job-mail-copy). */
    private readonly keyId: string,
  ) {}

  async create(
    userId: string,
    messageId: string,
  ): Promise<{ readonly key: MailCopyKey; readonly wrapped: Uint8Array }> {
    const dk = await this.kms.generateDataKey(this.keyId, mailCopyKeyContext(userId, messageId));
    try {
      return { key: new MailCopyKey(userId, messageId, dk.plaintext), wrapped: dk.wrapped };
    } finally {
      dk.plaintext.fill(0);
    }
  }
}

/** The API's side: opens a stored key for its owner; KMS refuses any other user or message. */
export class MailCopyReader {
  constructor(
    private readonly kms: Pick<KeyManagementService, 'decrypt'>,
    private readonly keyId: string,
  ) {}

  async open(userId: string, messageId: string, wrapped: Uint8Array): Promise<MailCopyKey> {
    const plain = await this.kms.decrypt(
      this.keyId,
      wrapped,
      mailCopyKeyContext(userId, messageId),
    );
    try {
      return new MailCopyKey(userId, messageId, plain);
    } finally {
      plain.fill(0);
    }
  }
}
