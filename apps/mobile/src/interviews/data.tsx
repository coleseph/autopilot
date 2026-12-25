import type { ReactNode } from 'react';
import { fakeTransportIfBuilt } from '../config/fake-call';
import { DataProvider, QueryClient } from '../data';
import { SectionPlaceholder } from '../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the app shell mounts the session's data layer. One client for the queue and
// the prep pack, so the two screens share their cache. When the shell mounts the provider, this
// file goes and the routes render their screens alone.
const transport = fakeTransportIfBuilt();
const client = new QueryClient();

export function InterviewsData({ children }: { readonly children: ReactNode }) {
  return transport === null ? (
    <SectionPlaceholder slug="interviews" />
  ) : (
    <DataProvider client={client} transport={transport}>
      {children}
    </DataProvider>
  );
}
