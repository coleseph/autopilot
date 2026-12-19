/**
 * Outbound-message guards (T-509, T-005 S1). Header values reject CR/LF and other control
 * characters (ASVS V1.3.11, header injection); bodies are checked as a tripwire against
 * S2/S3 values even though content is built from ids and enums only.
 */
export class UnsafeMessageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeMessageError';
  }
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;

export function assertHeaderSafe(name: string, value: string): string {
  if (CONTROL.test(value))
    throw new UnsafeMessageError(`header ${name} contains control characters`);
  return value;
}

const ADDRESS = /^[^\s@<>(),;:\\"[\]]+@[^\s@<>(),;:\\"[\]]+\.[^\s@<>(),;:\\"[\]]+$/;
export function assertAddress(value: string): string {
  assertHeaderSafe('address', value);
  if (!ADDRESS.test(value)) throw new UnsafeMessageError('invalid recipient address');
  return value;
}

const TRIPWIRES: readonly [string, RegExp][] = [
  ['email address', /[^\s@]+@[^\s@]+\.[^\s@]+/],
  ['long digit run', /\d{9,}/],
  ['s3 field name', /\b(ssn|date of birth|dob|passport|ethnicity|disability|veteran|salary)\b/i],
];

/** Throws if a body looks like it carries an address, an identifier or a sensitive field name. */
export function assertBodyClean(body: string): string {
  for (const [what, re] of TRIPWIRES) {
    if (re.test(body)) throw new UnsafeMessageError(`body contains a ${what}`);
  }
  return body;
}
