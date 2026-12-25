/**
 * T-930 AC 2: the phone app never sends a message itself. A draft is handed to the phone's own mail
 * app as a `mailto:` link or copied; there is no send path in the app. Two guards keep it so: no
 * source file names a sending channel or mail-composing API, and no dependency can compose or send
 * mail, SMS or read the phone's contacts.
 */
import type { PackageJson } from './mobile-deps.ts';

/** Words that mean a send path. The hand-over channels `mailto` and `copy` are not on the list. */
const SEND_TOKENS = [
  'gmail_send',
  'linkedin_share',
  'sendMail',
  'sendMessage(',
  'MailComposer',
  'composeAsync',
  'sendSMS',
] as const;

/** A dependency that could send mail or SMS, or read contacts, whatever its name says it is for. */
const FORBIDDEN_DEPENDENCY = /mail|sms|contacts/i;

export function checkSources(files: Readonly<Record<string, string>>): string[] {
  const out: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    for (const token of SEND_TOKENS) {
      if (text.includes(token)) out.push(`${path}: names "${token}", a way to send`);
    }
  }
  return out;
}

export function checkSendDependencies(
  pkg: PackageJson,
  allowlist: {
    readonly dependencies?: Record<string, string>;
    readonly devDependencies?: Record<string, string>;
  },
): string[] {
  const names = new Set([
    ...Object.keys(pkg.dependencies ?? {}),
    ...Object.keys(pkg.devDependencies ?? {}),
    ...Object.keys(allowlist.dependencies ?? {}),
    ...Object.keys(allowlist.devDependencies ?? {}),
  ]);
  return [...names]
    .filter((n) => FORBIDDEN_DEPENDENCY.test(n))
    .map((n) => `${n}: a dependency that could send mail or read contacts`);
}

/** The few fields of the Expo config that grant device permissions. */
export interface PermissionConfig {
  readonly ios?: { readonly infoPlist?: Readonly<Record<string, unknown>> };
  readonly android?: { readonly permissions?: readonly string[] };
  readonly plugins?: readonly unknown[];
}

const CONTACTS_PERMISSION = /contacts/i;

/** T-930 AC 3: neither manifest asks to read the phone's contacts, and no plugin is for contacts. */
export function checkNoContactsPermission(config: PermissionConfig): string[] {
  const out: string[] = [];
  for (const key of Object.keys(config.ios?.infoPlist ?? {})) {
    if (CONTACTS_PERMISSION.test(key)) out.push(`ios infoPlist: ${key}`);
  }
  for (const p of config.android?.permissions ?? []) {
    if (CONTACTS_PERMISSION.test(p)) out.push(`android permission: ${p}`);
  }
  for (const plugin of config.plugins ?? []) {
    const name: unknown = Array.isArray(plugin) ? (plugin as unknown[])[0] : plugin;
    if (typeof name === 'string' && CONTACTS_PERMISSION.test(name)) out.push(`plugin: ${name}`);
  }
  return out;
}
