/**
 * The client-assertion keys (T-802), parsed without any crypto so the boot check can import them in
 * every runtime. `signerFor` in client-assertion.ts silently drops an entry that does not parse; this
 * module is what refuses to start a deployed web process with a bad one.
 */
export interface AssertionKey {
  readonly version: number;
  readonly key: Buffer;
}

/** `1:<base64 of 32 bytes>,2:...`; the first key signs. Malformed or short keys are dropped. */
export function parseAssertionKeys(raw: string | undefined): AssertionKey[] {
  if (raw === undefined || raw === '') return [];
  const keys: AssertionKey[] = [];
  for (const part of raw.split(',')) {
    const [v, b64, extra] = part.trim().split(':');
    const version = Number(v);
    const key = Buffer.from(b64 ?? '', 'base64');
    if (extra !== undefined || !Number.isInteger(version) || version < 0 || version > 9999)
      continue;
    if (key.length === 32) keys.push({ version, key });
  }
  return keys;
}

const ENTRY = /^\d{1,4}:[A-Za-z0-9+/]{43}=?(,\d{1,4}:[A-Za-z0-9+/]{43}=?)*$/u;
const DEPLOYED_ENVS: ReadonlySet<string> = new Set(['dev', 'staging', 'prod']);

/**
 * A deployed web process refuses to start without a usable key: without one every visitor would share
 * the web task's address in the API's rate and lockout buckets. Every comma-separated entry must parse,
 * so a typo cannot leave the list quietly empty or short.
 */
export function clientAssertionBootProblem(
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  if (!DEPLOYED_ENVS.has(env.AUTOPILOT_ENV ?? '')) return null;
  const raw = env.CLIENT_ASSERTION_KEYS ?? '';
  // The same shape the API's boot config accepts (no crypto and no Buffer, so it runs in every runtime).
  return ENTRY.test(raw)
    ? null
    : `CLIENT_ASSERTION_KEYS is required and must parse when AUTOPILOT_ENV=${env.AUTOPILOT_ENV ?? ''}`;
}
