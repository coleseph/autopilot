/**
 * T-968 D1 and review condition 2: `source: 'native'` goes with `ats: 'autopilot'`, and only with it.
 */
import { describe, expect, it } from 'vitest';
import { ATS_KINDS, FORM_SOURCES, FormSchemaSchema } from './schema.js';

const schema = (ats: string, source: string) => ({ version: 1, ats, source, fields: [] });

describe('FormSchemaSchema host and source pairing (T-968 condition 2)', () => {
  it('refuses both mismatched pairs', () => {
    expect(FormSchemaSchema.safeParse(schema('autopilot', 'dom')).success).toBe(false);
    expect(FormSchemaSchema.safeParse(schema('autopilot', 'api')).success).toBe(false);
    expect(FormSchemaSchema.safeParse(schema('greenhouse', 'native')).success).toBe(false);
    for (const ats of ATS_KINDS)
      expect(FormSchemaSchema.safeParse(schema(ats, 'native')).success).toBe(false);
  });

  it('accepts a native autopilot schema and every outside system read by api or dom', () => {
    expect(FormSchemaSchema.safeParse(schema('autopilot', 'native')).success).toBe(true);
    for (const ats of ATS_KINDS)
      for (const source of FORM_SOURCES.filter((s) => s !== 'native'))
        expect(FormSchemaSchema.safeParse(schema(ats, source)).success).toBe(true);
  });
});
