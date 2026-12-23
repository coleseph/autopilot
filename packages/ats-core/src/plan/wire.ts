/**
 * Zod schema for a FillPlan crossing a process boundary (T-408): the API's fill-session response
 * and the extension's background → content-script message. The plan is S3 when any op is S3, so
 * the schema bounds every string and list; nothing that parses it may log or persist it.
 */
import { z } from 'zod';
import { ATS_KINDS } from '../form/schema.js';
import type { FillPlan } from './types.js';

const sig = z.string().min(1).max(200);
const label = z.string().max(500);
const val = z.string().max(10_000);

const FileHandleSchema = z.strictObject({
  fileId: z.string().min(1).max(128),
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(127),
  size: z
    .number()
    .int()
    .nonnegative()
    .max(10 * 1024 * 1024),
  delivery: z.literal('inline').optional(),
});

const opBase = {
  signature: sig,
  label,
  sensitivity: z.enum(['S1', 'S2', 'S3']),
  source: z.enum(['account', 'profile_override', 'user_answer', 'pack', 'derived', 'composed']),
  factIds: z.array(z.string().min(1).max(128)).max(50),
};

export const FillOpSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...opBase, kind: z.literal('type'), value: val }),
  z.strictObject({ ...opBase, kind: z.literal('choose'), option: val }),
  z.strictObject({ ...opBase, kind: z.literal('choose_many'), options: z.array(val).max(100) }),
  z.strictObject({ ...opBase, kind: z.literal('check'), checked: z.boolean() }),
  z.strictObject({ ...opBase, kind: z.literal('attach'), file: FileHandleSchema }),
]);

export const FillPlanSchema = z.strictObject({
  version: z.literal(1),
  ats: z.enum(ATS_KINDS),
  ops: z.array(FillOpSchema).max(300),
  needsYou: z
    .array(
      z.strictObject({
        signature: sig,
        label,
        required: z.boolean(),
        reason: z.string().min(1).max(64),
      }),
    )
    .max(300),
  skipped: z.array(z.strictObject({ signature: sig, reason: z.string().min(1).max(64) })).max(300),
  complete: z.boolean(),
});

/** A parsed wire plan is a FillPlan (checked at compile time). */
export function toFillPlan(wire: z.output<typeof FillPlanSchema>): FillPlan {
  return wire;
}
