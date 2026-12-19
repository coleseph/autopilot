/** What an agent step may produce: a draft for the user to approve, never an effect. */
import { z } from 'zod';
import { CHANNELS } from './types.js';

export const DraftSpec = z
  .object({
    kind: z.enum(['email', 'post', 'site_publish']),
    channel: z.enum(CHANNELS),
    recipientName: z.string().min(1).max(200).nullable(),
    recipientEmail: z.string().email().max(320).nullable(),
    subject: z.string().min(1).max(300).nullable(),
    body: z.string().min(1).max(20_000),
    /** Provenance: every draft cites the user facts it uses (T-401 validator runs before this). */
    factIds: z.array(z.string().uuid()).min(1).max(100),
  })
  .strict()
  .refine((d) => d.kind !== 'email' || d.recipientEmail !== null, {
    message: 'an email draft needs a recipient',
  });
export type DraftSpec = z.infer<typeof DraftSpec>;

/** The cooldown key for a draft: the lowercased recipient address, or the destination. */
export function draftTarget(d: DraftSpec): string | null {
  if (d.recipientEmail !== null) return d.recipientEmail.trim().toLowerCase();
  if (d.channel === 'linkedin_share') return 'linkedin:feed';
  return null;
}
