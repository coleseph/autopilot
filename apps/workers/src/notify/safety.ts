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

const FORBIDDEN_IN_ADDRESS = /[\s<>(),;:\\"[\]]/;
/** Linear-time check (no backtracking): one `@`, non-empty local part, dotted domain, no specials. */
export function assertAddress(value: string): string {
  assertHeaderSafe('address', value);
  const at = value.indexOf('@');
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const ok =
    at > 0 &&
    value.length <= 254 &&
    !domain.includes('@') &&
    !FORBIDDEN_IN_ADDRESS.test(value) &&
    domain.includes('.') &&
    !domain.startsWith('.') &&
    !domain.endsWith('.') &&
    local.length > 0;
  if (!ok) throw new UnsafeMessageError('invalid recipient address');
  return value;
}

const TRIPWIRES: readonly [string, RegExp][] = [
  ['email address', /@/],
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

/**
 * Links are app-relative paths built from ids, so they are validated by shape. They are kept out
 * of the body tripwire because a UUID can legitimately contain a long digit run.
 */
export function assertAppLink(link: string): string {
  if (!/^\/[A-Za-z0-9/_-]*$/.test(link)) throw new UnsafeMessageError('link is not app-relative');
  return link;
}
