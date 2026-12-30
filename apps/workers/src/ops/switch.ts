/**
 * Operator CLI for the global incident kill switches (T-510 CO-8). Usage:
 *
 *   DATABASE_URL=<autopilot_ops_login connection> pnpm ops:switch on|off <switch> --staff <staff uuid>
 *
 *   DATABASE_URL=<autopilot_ops_login connection> pnpm ops:switch min-version <1.4.0|none> --staff <staff uuid>
 *
 *   DATABASE_URL=<autopilot_ops_login connection> pnpm ops:switch mobile-min-version <ios|android> <1.4.0|none> --staff <staff uuid>
 *
 * Runs one `ops_switch` system transaction: the switch row and its audit event commit together,
 * under the operator's `support:<uuid>` actor with reason `incident`. `status` prints every switch.
 * See docs/runbooks/incident-response.md.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { initTracing, withSystemTrace } from '@autopilot/observability';
import {
  anySwitchOn,
  createOpsDataAccess,
  getExtensionMinVersion,
  getMobileMinVersions,
  setMobileMinVersion,
  MOBILE_PLATFORMS,
  setExtensionMinVersion,
  GLOBAL_SWITCH_KEYS,
  isGlobalSwitchKey,
  setGlobalSwitch,
  type OpsDataAccess,
  type GlobalSwitchKey,
  type MobileMinVersions,
  type MobilePlatformKey,
} from '@autopilot/db';

export type SwitchCommand =
  | {
      readonly kind: 'set';
      readonly key: GlobalSwitchKey;
      readonly on: boolean;
      readonly staffId: string;
    }
  | {
      readonly kind: 'min-version';
      /** Dotted integers, or null to remove the minimum. */
      readonly version: string | null;
      readonly staffId: string;
    }
  | {
      readonly kind: 'mobile-min-version';
      readonly platform: MobilePlatformKey;
      /** Dotted integers, or null to remove that platform's minimum. */
      readonly version: string | null;
      readonly staffId: string;
    }
  | { readonly kind: 'status' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const VERSION = /^\d{1,5}(?:\.\d{1,5}){0,3}$/;
const USAGE = `usage: ops:switch on|off <${GLOBAL_SWITCH_KEYS.join('|')}> --staff <uuid> | ops:switch min-version <x.y.z|none> --staff <uuid> | ops:switch mobile-min-version <${MOBILE_PLATFORMS.join('|')}> <x.y.z|none> --staff <uuid> | ops:switch status`;

export function parseSwitchArgs(argv: readonly string[]): SwitchCommand {
  const [verb, key, flag, staffId] = argv;
  if (verb === 'status' && argv.length === 1) return { kind: 'status' };
  if (verb === 'min-version') {
    if (argv.length !== 4 || key === undefined) throw new Error(USAGE);
    if (key !== 'none' && !VERSION.test(key))
      throw new Error(`version must be x.y.z or none\n${USAGE}`);
    if (flag !== '--staff' || staffId === undefined || !UUID.test(staffId))
      throw new Error(`--staff must be a staff uuid\n${USAGE}`);
    return { kind: 'min-version', version: key === 'none' ? null : key, staffId };
  }
  if (verb === 'mobile-min-version') {
    const [, platform, version, mflag, mstaff] = argv;
    if (argv.length !== 5 || platform === undefined || version === undefined)
      throw new Error(USAGE);
    if (!(MOBILE_PLATFORMS as readonly string[]).includes(platform))
      throw new Error(`platform must be ios or android\n${USAGE}`);
    if (version !== 'none' && !VERSION.test(version))
      throw new Error(`version must be x.y.z or none\n${USAGE}`);
    if (mflag !== '--staff' || mstaff === undefined || !UUID.test(mstaff))
      throw new Error(`--staff must be a staff uuid\n${USAGE}`);
    return {
      kind: 'mobile-min-version',
      platform: platform as MobilePlatformKey,
      version: version === 'none' ? null : version,
      staffId: mstaff,
    };
  }
  if ((verb !== 'on' && verb !== 'off') || argv.length !== 4) throw new Error(USAGE);
  if (key === undefined || !isGlobalSwitchKey(key)) throw new Error(`unknown switch\n${USAGE}`);
  if (flag !== '--staff' || staffId === undefined || !UUID.test(staffId))
    throw new Error(`--staff must be a staff uuid\n${USAGE}`);
  return { kind: 'set', key, on: verb === 'on', staffId };
}

export interface SwitchState {
  readonly switches: Record<GlobalSwitchKey, boolean>;
  readonly extensionMinVersion: string | null;
  readonly mobileMinVersions: MobileMinVersions;
}

export async function runSwitchCommand(
  data: OpsDataAccess,
  cmd: SwitchCommand,
  trace: TraceOrigin,
): Promise<SwitchState> {
  return data.withOpsTx({ reason: 'incident kill switch', trace }, async (tx) => {
    if (cmd.kind === 'set')
      await setGlobalSwitch(tx, {
        key: cmd.key,
        on: cmd.on,
        actor: `support:${cmd.staffId}`,
        traceId: trace.traceId,
      });
    if (cmd.kind === 'min-version')
      await setExtensionMinVersion(tx, {
        version: cmd.version,
        actor: `support:${cmd.staffId}`,
        traceId: trace.traceId,
      });
    if (cmd.kind === 'mobile-min-version')
      await setMobileMinVersion(tx, {
        platform: cmd.platform,
        version: cmd.version,
        actor: `support:${cmd.staffId}`,
        traceId: trace.traceId,
      });
    const switches = {} as Record<GlobalSwitchKey, boolean>;
    for (const k of GLOBAL_SWITCH_KEYS) switches[k] = await anySwitchOn(tx, [k]);
    return {
      switches,
      extensionMinVersion: await getExtensionMinVersion(tx),
      mobileMinVersions: await getMobileMinVersions(tx),
    };
  });
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url === '') throw new Error('DATABASE_URL is required');
  const cmd = parseSwitchArgs(process.argv.slice(2));
  const tracing = initTracing({ service: 'ops' });
  const data = createOpsDataAccess({ connectionString: url, max: 1 });
  try {
    const state = await withSystemTrace('ops_script', (trace) =>
      runSwitchCommand(data, cmd, trace),
    );
    for (const [k, on] of Object.entries(state.switches))
      process.stdout.write(`${k}\t${on ? 'ON' : 'off'}\n`);
    process.stdout.write(`extension.min_version\t${state.extensionMinVersion ?? 'none'}\n`);
    for (const pf of MOBILE_PLATFORMS)
      process.stdout.write(`mobile.min_version.${pf}\t${state.mobileMinVersions[pf] ?? 'none'}\n`);
  } finally {
    await data.close();
    await tracing.shutdown().catch(() => undefined);
  }
}

if (process.argv[1]?.endsWith('ops/switch.ts') === true) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
