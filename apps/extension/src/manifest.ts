/**
 * The extension manifest, generated per build target from this one typed source (T-408 §3).
 *
 * Content scripts run in every frame whose own URL is an adapter host (T-726), so a form embedded
 * in another company's careers page is filled and that page gets no script and no host permission.
 * Permissions are exactly storage, sidePanel, activeTab and identity, and for sending (T-957) alarms
 * (once a minute) and tabGroups (the name of the tab's group). Host access is the adapter hosts, the API origin and the files origin (presigned resume downloads, §18); non-prod adds
 * loopback for the fixture server. There is no
 * externally_connectable, no web_accessible_resources and no custom CSP (the MV3 default allows no
 * remote code). manifest.test.ts pins all of this.
 */
import { ADAPTER_HOSTS } from '@autopilot/ats-adapters';
import { BUILD_TARGETS, LOOPBACK_HOSTS, isBlockedHost, type BuildTarget } from './hosts.js';
import { optionalStepOrigins, STEP_SYSTEMS_BUILT, stepScriptsFor } from './step-hosts.js';

export const PERMISSIONS = [
  'storage',
  'sidePanel',
  'activeTab',
  'identity',
  'alarms',
  'tabGroups',
] as const;

export interface ManifestInput {
  readonly target: BuildTarget;
  /** The API origin for this target, e.g. https://api.example.com. */
  readonly apiOrigin: string;
  /** The origin presigned resume downloads come from, e.g. https://files.example.com (T-408 §18). */
  readonly filesOrigin: string;
  /** Extension version, dotted integers. */
  readonly version: string;
}

export interface ContentScriptEntry {
  readonly matches: readonly string[];
  readonly js: readonly string[];
  readonly run_at: 'document_idle';
  /** Chrome matches `matches` against the frame's own URL, so this reaches only adapter-host frames. */
  readonly all_frames: true;
  /** about:blank, blob: and data: frames made by an adapter page never inherit the script. */
  readonly match_origin_as_fallback: false;
  readonly match_about_blank: false;
}

export interface ExtensionManifest {
  readonly manifest_version: 3;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly minimum_chrome_version: string;
  readonly permissions: readonly string[];
  readonly host_permissions: readonly string[];
  /** T-754 D13: the hosts of systems where the person sends, asked for on a press in the panel. */
  readonly optional_host_permissions?: readonly string[];
  readonly background: { readonly service_worker: string; readonly type: 'module' };
  readonly side_panel: { readonly default_path: string };
  readonly action: { readonly default_title: string };
  readonly content_scripts: readonly ContentScriptEntry[];
}

const isLoopback = (host: string) => (LOOPBACK_HOSTS as readonly string[]).includes(host);

/** Validates a build-time origin (API or files) for the target and returns its match pattern. */
export function originMatchPattern(origin: string, target: BuildTarget, what = 'origin'): string {
  const u = new URL(origin);
  if (u.origin !== origin.replace(/\/$/, '')) throw new Error(`${what} must be a bare origin`);
  if (isBlockedHost(u.hostname)) throw new Error(`${what} is a blocked host`);
  const loop = isLoopback(u.hostname);
  if (target === 'prod' && (loop || u.protocol !== 'https:')) {
    throw new Error(`prod ${what} must be https and not loopback`);
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loop)) {
    throw new Error(`${what} must be https (http only on loopback)`);
  }
  return `${u.protocol}//${u.hostname}/*`;
}

/** Validates the API origin for the target and returns its match pattern. */
export function apiMatchPattern(apiOrigin: string, target: BuildTarget): string {
  return originMatchPattern(apiOrigin, target, 'apiOrigin');
}

/**
 * T-754 D13: `scripting` only in a build that ships a step script (every non-prod build carries the
 * fixture's); production gets it with the first system of part 5. No content script is registered
 * for these systems: the step script is injected by file on the person's press.
 */
function stepPermissions(target: BuildTarget): { permissions: string[] } {
  const scripted = stepScriptsFor(target).length > 0;
  return { permissions: [...PERMISSIONS, ...(scripted ? ['scripting'] : [])] };
}

function optionalHosts(): { optional_host_permissions?: string[] } {
  const origins = optionalStepOrigins(STEP_SYSTEMS_BUILT);
  return origins.length === 0 ? {} : { optional_host_permissions: origins };
}

export function manifestFor(input: ManifestInput): ExtensionManifest {
  const { target } = input;
  if (!(BUILD_TARGETS as readonly string[]).includes(target)) throw new Error('unknown target');
  if (!/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(input.version)) throw new Error('bad version');
  const fixtures = target !== 'prod';
  const adapterPatterns = ADAPTER_HOSTS.flatMap((a) => a.hosts.map((h) => `https://${h}/*`));
  const hostPermissions = [
    ...adapterPatterns,
    apiMatchPattern(input.apiOrigin, target),
    originMatchPattern(input.filesOrigin, target, 'filesOrigin'),
    ...(fixtures ? LOOPBACK_HOSTS.map((h) => `http://${h}/*`) : []),
  ];
  return {
    manifest_version: 3,
    name: target === 'prod' ? 'Autopilot' : `Autopilot (${target})`,
    version: input.version,
    description:
      'Fills job applications you approved. You press Submit, unless you turned on automatic sending.',
    minimum_chrome_version: '116',
    ...stepPermissions(target),
    host_permissions: [...new Set(hostPermissions)],
    ...optionalHosts(),
    background: { service_worker: 'background.js', type: 'module' },
    side_panel: { default_path: 'sidepanel.html' },
    action: { default_title: 'Autopilot' },
    content_scripts: ADAPTER_HOSTS.map((a) => ({
      matches: [
        ...a.hosts.map((h) => `https://${h}/*`),
        ...(fixtures ? LOOPBACK_HOSTS.map((h) => `http://${h}/${a.ats}/*`) : []),
      ],
      js: [`content/${a.ats}.js`],
      run_at: 'document_idle' as const,
      all_frames: true as const,
      match_origin_as_fallback: false as const,
      match_about_blank: false as const,
    })),
  };
}
