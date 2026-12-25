import { createContext, useContext, type ReactNode } from 'react';
import { isBelowMinimum } from '@autopilot/contracts';

/**
 * "Update needed" (T-912 D11). T-914 owns `mobile.min_version` and wires the real source; until
 * then the port answers null (no minimum) and the state is reachable only from tests and the
 * gallery. A minimum the shared grammar cannot read never locks anyone out. The real gate is the
 * server's 426, which `update-required.ts` turns into the full-screen update page.
 */
export interface MinVersionPort {
  minVersion(): string | null;
}

const NO_MINIMUM: MinVersionPort = { minVersion: () => null };
const PortContext = createContext<MinVersionPort>(NO_MINIMUM);

/** True below the minimum; the grammar is the one `ops:switch` accepts, shared from contracts (T-914). */
export function isUpdateNeeded(current: string, minimum: string | null): boolean {
  return isBelowMinimum(current, minimum);
}

export function MinVersionProvider({
  port,
  children,
}: {
  readonly port: MinVersionPort;
  readonly children: ReactNode;
}) {
  return <PortContext.Provider value={port}>{children}</PortContext.Provider>;
}

export function useUpdateNeeded(currentVersion: string): boolean {
  return isUpdateNeeded(currentVersion, useContext(PortContext).minVersion());
}
