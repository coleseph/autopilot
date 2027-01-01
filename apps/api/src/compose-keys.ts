/** Keys that dev and test may go without, each with a stand-in that boot names (T-701). */
import { randomBytes } from 'node:crypto';
import type { ContactKey } from '@autopilot/agents';
import type { FingerprintKey } from './abuse/email-reuse.js';
import { CompositionError, type Ctx } from './compose-context.js';
import { isLocal } from './config.js';

export function localOnly(ctx: Ctx, what: string, tag: string): void {
  if (!isLocal(ctx.cfg.ENV)) throw new CompositionError(`${what} is for dev and test only`);
  ctx.fallbacks.push(tag);
}

/** T-604: suppression must work wherever outreach does. */
export function buildContactKeys(ctx: Ctx): readonly ContactKey[] {
  if (ctx.cfg.CONTACT_KEYS !== undefined) return ctx.cfg.CONTACT_KEYS;
  localOnly(ctx, 'an ephemeral contact key', 'ephemeral-contact-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

/** CO-24: K_email_fp. Dev and test without it use a per-process key; the signal is still raised. */
export function buildEmailFingerprintKeys(ctx: Ctx): readonly FingerprintKey[] {
  if (ctx.cfg.EMAIL_FINGERPRINT_KEYS !== undefined) return ctx.cfg.EMAIL_FINGERPRINT_KEYS;
  localOnly(ctx, 'an ephemeral email fingerprint key', 'ephemeral-email-fingerprint-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}

/** T-717: unsubscribe links must work wherever email is sent. Dev and test get a per-process key. */
export function buildNotifyKeys(ctx: Ctx) {
  if (ctx.cfg.NOTIFY_KEYS !== undefined) return ctx.cfg.NOTIFY_KEYS;
  localOnly(ctx, 'an ephemeral notify key', 'ephemeral-notify-key');
  return [{ version: 1, key: new Uint8Array(randomBytes(32)) }];
}
