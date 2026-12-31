/**
 * Field classification for route inputs (TM-LLM-02, TM-LLM-05).
 *
 * Every route input field names where its value comes from: a register column
 * (`table.column`) or a derived value with an explicit class. The gateway refuses S3 and
 * never_llm (N) sources at route registration, and the strict input schema refuses any field
 * that was not declared, so an S3 value cannot reach a prompt by adding a key at call time.
 */
import { LlmGatewayError } from './errors.js';
import { COLUMNS, type DataClass } from './register.generated.js';

export type FieldSource =
  | { readonly column: string }
  | {
      readonly derived: string;
      /** S2 is allowed for transient values that are never stored (e.g. a minimized email excerpt). */
      readonly cls: 'S0' | 'S1' | 'S2';
      readonly untrusted?: boolean;
    }
  /**
   * T-863: the few words of a visitor's message that may be read, never the message. The value must
   * come from `selectGuestWords` (guest-words.ts); `guestWordsField` makes the whole field.
   */
  | { readonly guestWords: string };

export interface ResolvedField {
  readonly cls: DataClass;
  readonly neverLlm: boolean;
  readonly untrusted: boolean;
}

export function resolveField(source: FieldSource): ResolvedField {
  // What a visitor says about themselves is S2, and it is a stranger's text.
  if ('guestWords' in source) return { cls: 'S2', neverLlm: false, untrusted: true };
  if ('derived' in source) {
    return { cls: source.cls, neverLlm: false, untrusted: source.untrusted === true };
  }
  const col = COLUMNS[source.column];
  if (col === undefined) {
    throw new LlmGatewayError('route_invalid', `unknown register column ${source.column}`);
  }
  return { cls: col.cls, neverLlm: col.flags.includes('N'), untrusted: col.flags.includes('U') };
}

/** Throws `never_llm_field` if the source is S3 or flagged N. */
export function assertLlmSafe(route: string, field: string, source: FieldSource): ResolvedField {
  const resolved = resolveField(source);
  if (resolved.cls === 'S3' || resolved.neverLlm) {
    const name = 'column' in source ? source.column : field;
    throw new LlmGatewayError(
      'never_llm_field',
      `route ${route} field ${field} reads ${name}, which may never be sent to a model`,
      route,
    );
  }
  return resolved;
}

/** Columns the gateway must always refuse; used by the generated guard test. */
export function neverLlmColumns(): string[] {
  return Object.entries(COLUMNS)
    .filter(([, c]) => c.cls === 'S3' || c.flags.includes('N'))
    .map(([k]) => k);
}
