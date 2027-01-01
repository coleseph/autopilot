/**
 * What a contract must say before `defineRoute` registers it: how it is authorised, where it may live,
 * and which fields and bodies it may take. A contract that breaks a rule stops the process at boot.
 */
import {
  EXTERNAL_BEARER_PATHS,
  GUEST_PATH,
  GUEST_RATE_CLASSES,
  MAX_BODY_LIMIT_BYTES,
  PUBLIC_PATH_ALLOWLIST,
  RAW_BODY_PATHS,
  SENSITIVE_FIELD_NAMES,
  type RouteContract,
} from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';

export class RouteRegistrationError extends Error {
  constructor(contractId: string, reason: string) {
    super(`Route ${contractId} cannot be registered: ${reason}`);
    this.name = 'RouteRegistrationError';
  }
}

const registered = new WeakMap<FastifyInstance, { ids: Set<string>; routes: Set<string> }>();

const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const SENSITIVE = new Set(SENSITIVE_FIELD_NAMES);

function isStrict(schema: z.ZodObject): boolean {
  return schema.def.catchall?._zod.def.type === 'never';
}

function pathAllowed(path: string): boolean {
  return PUBLIC_PATH_ALLOWLIST.some((p) =>
    p.endsWith('/*') ? path.startsWith(p.slice(0, -1)) : path === p,
  );
}

/** T-863 D9: a guest route has its own path and its own rate classes, and no other route has them. */
function guestRouteIssue({ auth, path, rateLimit }: RouteContract): string | null {
  const isGuest = auth.kind === 'guest';
  if (GUEST_RATE_CLASSES.includes(rateLimit) !== isGuest)
    return 'guest routes and guest rate classes go together';
  if ((path === GUEST_PATH || path.startsWith(`${GUEST_PATH}/`)) !== isGuest)
    return `guest routes live under ${GUEST_PATH}, and nothing else does`;
  if (isGuest && 'audiences' in auth) return 'a guest route takes no audiences';
  return null;
}

/** Throws `RouteRegistrationError`, and remembers the route so that no other can take its id or path. */
export function validate(contract: RouteContract, app: FastifyInstance): void {
  const fail = (reason: string): never => {
    throw new RouteRegistrationError(contract.id, reason);
  };
  const kind = (contract.auth as { kind?: string } | undefined)?.kind;
  if (!kind || !['public', 'authenticated', 'owner', 'system', 'guest'].includes(kind))
    fail('missing authz declaration');
  const { auth } = contract;
  // Rule 8 (T-103, T-901 section 2.1): the extension cannot step up. A step-up route allows web, and
  // may allow mobile, which steps up only through its pairing-bound browser grant (X-AP-Step-Up).
  if (
    contract.stepUp &&
    !(
      (auth.kind === 'authenticated' || auth.kind === 'owner') &&
      auth.audiences.includes('web') &&
      auth.audiences.every((a) => a === 'web' || a === 'mobile')
    )
  ) {
    fail('stepUp routes must allow the web audience and otherwise only mobile');
  }
  if (
    (EXTERNAL_BEARER_PATHS as readonly string[]).includes(contract.path) &&
    auth.kind !== 'public'
  )
    fail('external bearer paths must be public');
  if (auth.kind === 'public' && !pathAllowed(contract.path))
    fail(`public route outside allowlist: ${contract.path}`);
  const guestIssue = guestRouteIssue(contract);
  if (guestIssue !== null) fail(guestIssue);
  if (auth.kind === 'owner' && !contract.params?.shape[auth.idParam])
    fail('idParam is not in params');
  for (const [where, schema] of [
    ['params', contract.params],
    ['query', contract.query],
  ] as const) {
    for (const key of Object.keys(schema?.shape ?? {})) {
      if (SENSITIVE.has(key) || SENSITIVE.has(toSnake(key)))
        fail(`sensitive field "${key}" in ${where}`);
    }
  }
  if (Object.hasOwn(RAW_BODY_PATHS, contract.path)) {
    if (auth.kind !== 'public') fail('raw-body paths must be public');
    if (contract.body) fail('raw-body paths take no body schema');
    if (contract.method !== 'POST') fail('raw-body paths are POST only');
  }
  if (contract.body && (contract.method === 'GET' || contract.method === 'DELETE'))
    fail('body on GET/DELETE');
  for (const [where, schema] of [
    ['params', contract.params],
    ['query', contract.query],
    ['body', contract.body],
  ] as const) {
    if (schema && !isStrict(schema)) fail(`${where} schema is not strict`);
  }
  if ((contract.bodyLimitBytes ?? 0) > MAX_BODY_LIMIT_BYTES) fail('bodyLimitBytes above 1 MiB');
  const seen = registered.get(app) ?? { ids: new Set<string>(), routes: new Set<string>() };
  registered.set(app, seen);
  const key = `${contract.method} ${contract.path}`;
  if (seen.ids.has(contract.id) || seen.routes.has(key)) fail('duplicate route id or method+path');
  seen.ids.add(contract.id);
  seen.routes.add(key);
}
