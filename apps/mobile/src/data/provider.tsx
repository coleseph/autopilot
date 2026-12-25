import { createContext, useContext, type ReactNode } from 'react';
import type { Transport } from '@autopilot/app-client';
import type { QueryClient } from './client';

interface Data {
  readonly client: QueryClient;
  readonly transport: Transport;
}

const DataContext = createContext<Data | null>(null);

export function DataProvider({
  client,
  transport,
  children,
}: Data & { readonly children: ReactNode }) {
  return <DataContext.Provider value={{ client, transport }}>{children}</DataContext.Provider>;
}

export function useData(): Data {
  const data = useContext(DataContext);
  if (data === null) throw new Error('useData needs a DataProvider above it');
  return data;
}
