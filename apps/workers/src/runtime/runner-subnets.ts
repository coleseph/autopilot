/** T-759: the `AUTO_RUNNER_SUBNETS` setting of the general worker, read once at boot. */
import { AUTO_VENDORS, type AutoVendor } from '@autopilot/contracts/auto-egress';
import { z } from 'zod';

const SUBNET_ID = /^subnet-[0-9a-f]{8,17}$/;

/**
 * `AUTO_RUNNER_SUBNETS` as the launcher needs it: every hiring system of `AUTO_VENDORS`, each with
 * at least one subnet id and no other key. Null when the value is not that.
 */
export function parseRunnerSubnets(
  value: string | undefined,
): Readonly<Record<AutoVendor, readonly string[]>> | null {
  if (value === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  const shape = z.strictObject(
    Object.fromEntries(
      AUTO_VENDORS.map((v) => [v, z.array(z.string().regex(SUBNET_ID)).min(1).max(6)]),
    ) as Record<AutoVendor, z.ZodArray<z.ZodString>>,
  );
  const out = shape.safeParse(parsed);
  return out.success ? out.data : null;
}
