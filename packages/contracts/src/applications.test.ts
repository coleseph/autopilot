/** T-107 S1 (TM-DB-06): outbox payloads are ids and enums only, by construction. */
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  DecimalIdSchema,
  OUTBOX_PAYLOADS,
  StripeEventIdSchema,
  TraceCarrierPayloadSchema,
} from './applications';

function kind(schema: z.ZodType): string {
  const def = (
    schema as unknown as { def: { type: string; innerType?: z.ZodType; format?: string } }
  ).def;
  if (def.type === 'optional' && def.innerType) return kind(def.innerType);
  if (schema === TraceCarrierPayloadSchema) return 'trace';
  if (schema === DecimalIdSchema) return 'number';
  if (schema === StripeEventIdSchema) return 'provider-id';
  if (def.type === 'string') return def.format === 'uuid' ? 'uuid' : 'free-string';
  return def.type; // enum, number, ...
}

describe('outbox payload schemas', () => {
  it.each(Object.entries(OUTBOX_PAYLOADS))(
    '%s carries only ids, enums, integers and the trace carrier',
    (_topic, schema) => {
      for (const [field, fieldSchema] of Object.entries(schema.shape)) {
        expect(['uuid', 'enum', 'number', 'provider-id', 'trace'], field).toContain(
          kind(fieldSchema as z.ZodType),
        );
      }
    },
  );

  it.each(Object.entries(OUTBOX_PAYLOADS))('%s rejects unknown fields', (_topic, schema) => {
    const ok = Object.fromEntries(Object.keys(schema.shape).map((k) => [k, undefined]));
    expect(schema.safeParse({ ...ok, note: 'free text' }).success).toBe(false);
  });
});
