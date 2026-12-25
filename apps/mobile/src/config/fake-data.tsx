/**
 * The data layer for the fake-API builds (T-908, T-922): a cache and the fake transport, so a
 * screen that reads through `useQuery` runs in the e2e variant and the screenshot export. Every
 * other build shows `fallback` until the session is wired to screens (T-912 part 4).
 */
import { useMemo, type ReactNode } from 'react';
import { DataProvider, QueryClient } from '../data';
import { fakeTransportIfBuilt } from './fake-call';

export function FakeData({
  children,
  fallback,
}: {
  readonly children: ReactNode;
  readonly fallback: ReactNode;
}) {
  const transport = useMemo(fakeTransportIfBuilt, []);
  const client = useMemo(() => new QueryClient(), []);
  if (transport === null) return fallback;
  return (
    <DataProvider client={client} transport={transport}>
      {children}
    </DataProvider>
  );
}
