/**
 * Operator CLI for the bulk revocation floors (T-510 CO-8 part 3). Usage:
 *
 *   DATABASE_URL=<autopilot_ops_login connection> pnpm ops:revoke sessions|pairings --before now|<ISO time> --staff <uuid>
 *   DATABASE_URL=<autopilot_ops_login connection> pnpm ops:revoke sessions|pairings --clear --staff <uuid>
 *   DATABASE_URL=<autopilot_ops_login connection> pnpm ops:revoke status
 *
 * `sessions --before now` signs out every web session whose last sign-in is earlier; `pairings
 * --before now` kills every extension pairing created earlier. Each runs one `ops_switch` system
 * transaction: the floor row and its `ops.switch` audit row (actor `support:<uuid>`, reason
 * `incident`) commit together. API tasks pick the change up within 15 s.
 * See docs/runbooks/incident-response.md.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { initTracing, withSystemTrace } from '@autopilot/observability';
import {
  createOpsDataAccess,
  getNotBeforeFloors,
  setNotBefore,
  type OpsDataAccess,
  type NotBeforeFloors,
  type NotBeforeKey,
} from '@autopilot/db';

export type RevokeCommand =
  | {
      readonly kind: 'set';
      readonly key: NotBeforeKey;
      readonly at: Date | null;
      readonly staffId: string;
    }
  | { readonly kind: 'status' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const USAGE =
  'usage: ops:revoke sessions|pairings (--before now|<ISO UTC time> | --clear) --staff <uuid> | ops:revoke status';
/** A floor more than a minute in the future would lock out sign-ins that have not happened yet. */
const MAX_FUTURE_MS = 60_000;

export function parseRevokeArgs(argv: readonly string[], now: Date = new Date()): RevokeCommand {
  if (argv.length === 1 && argv[0] === 'status') return { kind: 'status' };
  const [target, ...rest] = argv;
  if (target !== 'sessions' && target !== 'pairings') throw new Error(USAGE);
  const key: NotBeforeKey = target === 'sessions' ? 'sessions.not_before' : 'pairings.not_before';
  let at: Date | null;
  let tail: readonly string[];
  if (rest[0] === '--clear') {
    at = null;
    tail = rest.slice(1);
  } else if (rest[0] === '--before' && rest[1] !== undefined) {
    const v = rest[1];
    if (v === 'now') at = now;
    else if (ISO.test(v) && !Number.isNaN(new Date(v).getTime())) at = new Date(v);
    else throw new Error(`--before takes now or an ISO UTC time\n${USAGE}`);
    if (at.getTime() > now.getTime() + MAX_FUTURE_MS)
      throw new Error(`--before must not be in the future\n${USAGE}`);
    tail = rest.slice(2);
  } else throw new Error(USAGE);
  const [flag, staffId, ...extra] = tail;
  if (flag !== '--staff' || staffId === undefined || !UUID.test(staffId) || extra.length > 0)
    throw new Error(`--staff must be a staff uuid\n${USAGE}`);
  return { kind: 'set', key, at, staffId };
}

export async function runRevokeCommand(
  data: OpsDataAccess,
  cmd: RevokeCommand,
  trace: TraceOrigin,
): Promise<NotBeforeFloors> {
  return data.withOpsTx({ reason: 'incident bulk revocation floor', trace }, async (tx) => {
    if (cmd.kind === 'set')
      await setNotBefore(tx, {
        key: cmd.key,
        at: cmd.at,
        actor: `support:${cmd.staffId}`,
        traceId: trace.traceId,
      });
    return getNotBeforeFloors(tx);
  });
}

async function main(): Promise<void> {
  const url = process.env['DATABASE_URL'];
  if (url === undefined || url === '') throw new Error('DATABASE_URL is required');
  const cmd = parseRevokeArgs(process.argv.slice(2));
  const tracing = initTracing({ service: 'ops' });
  const data = createOpsDataAccess({ connectionString: url, max: 1 });
  try {
    const f = await withSystemTrace('ops_script', (trace) => runRevokeCommand(data, cmd, trace));
    process.stdout.write(`sessions.not_before\t${f.sessions?.toISOString() ?? 'none'}\n`);
    process.stdout.write(`pairings.not_before\t${f.pairings?.toISOString() ?? 'none'}\n`);
  } finally {
    await data.close();
    await tracing.shutdown().catch(() => undefined);
  }
}

if (process.argv[1]?.endsWith('ops/revoke.ts') === true) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
