import { createContext, useContext, type ReactNode } from 'react';

/**
 * "Update needed" (T-912 D11). T-914 owns `mobile.min_version` and wires the real source; until
 * then the port answers null (no minimum) and the state is reachable only from tests and the
 * gallery. A minimum that is not a plain `major.minor.patch` never locks anyone out.
 */
export interface MinVersionPort {
  minVersion(): string | null;
}

const NO_MINIMUM: MinVersionPort = { minVersion: () => null };
const PortContext = createContext<MinVersionPort>(NO_MINIMUM);
const VERSION = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u;

function parts(version: string): readonly [number, number, number] | null {
  const m = VERSION.exec(version);
  if (m === null) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function isUpdateNeeded(current: string, minimum: string | null): boolean {
  if (minimum === null) return false;
  const have = parts(current);
  const need = parts(minimum);
  if (have === null || need === null) return false;
  for (let i = 0; i < 3; i += 1) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) return a < b;
  }
  return false;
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
