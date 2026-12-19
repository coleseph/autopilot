/**
 * Operator CLI for the global incident kill switches (T-510 CO-8). Usage:
 *
 *   DATABASE_URL=<ops connection> pnpm ops:switch on|off <switch> --staff <staff uuid>
 *
 * Runs one `ops_switch` system transaction: the switch row and its audit event commit together,
 * under the operator's `support:<uuid>` actor with reason `incident`. `status` prints every switch.
 * See docs/runbooks/incident-response.md.
 */
import { randomUUID } from 'node:crypto';
import {
  anySwitchOn,
  createDataAccess,
  GLOBAL_SWITCH_KEYS,
  isGlobalSwitchKey,
  setGlobalSwitch,
  type DataAccess,
  type GlobalSwitchKey,
} from '@autopilot/db';

export type SwitchCommand =
  | {
      readonly kind: 'set';
      readonly key: GlobalSwitchKey;
      readonly on: boolean;
      readonly staffId: string;
    }
  | { readonly kind: 'status' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USAGE = `usage: ops:switch on|off <${GLOBAL_SWITCH_KEYS.join('|')}> --staff <uuid> | ops:switch status`;

export function parseSwitchArgs(argv: readonly string[]): SwitchCommand {
  const [verb, key, flag, staffId] = argv;
  if (verb === 'status' && argv.length === 1) return { kind: 'status' };
  if ((verb !== 'on' && verb !== 'off') || argv.length !== 4) throw new Error(USAGE);
  if (key === undefined || !isGlobalSwitchKey(key)) throw new Error(`unknown switch\n${USAGE}`);
  if (flag !== '--staff' || staffId === undefined || !UUID.test(staffId))
    throw new Error(`--staff must be a staff uuid\n${USAGE}`);
  return { kind: 'set', key, on: verb === 'on', staffId };
}

export async function runSwitchCommand(
  data: DataAccess,
  cmd: SwitchCommand,
): Promise<Record<GlobalSwitchKey, boolean>> {
  const traceId = `ops-switch:${randomUUID()}`;
  return data.withSystemTx(
    { scope: 'ops_switch', reason: 'incident kill switch', traceId },
    async (tx) => {
      if (cmd.kind === 'set')
        await setGlobalSwitch(tx, {
          key: cmd.key,
          on: cmd.on,
          actor: `support:${cmd.staffId}`,
          traceId,
        });
      const out = {} as Record<GlobalSwitchKey, boolean>;
      for (const k of GLOBAL_SWITCH_KEYS) out[k] = await anySwitchOn(tx, [k]);
      return out;
    },
  );
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url === '') throw new Error('DATABASE_URL is required');
  const cmd = parseSwitchArgs(process.argv.slice(2));
  const data = createDataAccess({ connectionString: url, max: 1 });
  try {
    const state = await runSwitchCommand(data, cmd);
    for (const [k, on] of Object.entries(state))
      process.stdout.write(`${k}\t${on ? 'ON' : 'off'}\n`);
  } finally {
    await data.close();
  }
}

if (process.argv[1]?.endsWith('ops/switch.ts') === true) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
