import { z } from 'zod';

const AAGUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Splits a comma list of https URLs (the FIDO metadata servers). */
export function parseList(raw: string): readonly string[] {
  const list = raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
  for (const u of list)
    if (!/^https:\/\/[^\s/]+(\/\S*)?$/u.test(u))
      throw new Error(`FIDO_MDS_SERVERS has a bad entry: ${u}`);
  return list;
}

/** Splits a comma list of AAGUIDs; an empty list means no key can be enrolled (fail closed). */
export function parseAaguids(raw: string | undefined): readonly string[] {
  const list = (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s !== '');
  for (const a of list)
    if (!AAGUID.test(a)) throw new Error(`HARDWARE_KEY_AAGUIDS has a bad entry: ${a}`);
  return list;
}

export const ConfigSchema = z.object({
  ENV: z.enum(['dev', 'test', 'staging', 'prod']).default('dev'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(8081),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  /** The admin origin, e.g. https://admin.example.com. Must be https outside dev and test. */
  ADMIN_ORIGIN: z.url(),
  /** Company email domain staff sign in with, e.g. example.com. */
  STAFF_EMAIL_DOMAIN: z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/),
  /** The WorkOS organization that holds staff SSO connections; any other organization is refused. */
  WORKOS_STAFF_ORG_ID: z.string().min(1),
  WORKOS_CLIENT_ID: z.string().min(1),
  WORKOS_API_KEY: z.string().min(1),
  /** 32+ random bytes, base64. Seals the admin session cookie. */
  SESSION_SECRET: z.string().min(43),
  /** Comma list of reviewed FIDO2 security-key AAGUIDs. Empty: nobody can enrol. */
  HARDWARE_KEY_AAGUIDS: z.string().default(''),
  /** Comma list of FIDO MDS3 servers whose signed BLOB is the source of key metadata. */
  FIDO_MDS_SERVERS: z.string().default('https://mds3.fidoalliance.org/'),
  DATABASE_URL: z.string().min(1),
});
export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const config = ConfigSchema.parse(env);
  if (
    config.ENV !== 'dev' &&
    config.ENV !== 'test' &&
    !config.ADMIN_ORIGIN.startsWith('https://')
  ) {
    throw new Error('ADMIN_ORIGIN must be https outside dev and test');
  }
  parseAaguids(config.HARDWARE_KEY_AAGUIDS);
  if (parseList(config.FIDO_MDS_SERVERS).length === 0) throw new Error('FIDO_MDS_SERVERS is empty');
  return config;
}
