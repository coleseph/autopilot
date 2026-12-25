import { useMemo } from 'react';
import { fakeTransportIfBuilt } from '../../../../config/fake-call';
import { DataProvider, QueryClient } from '../../../../data';
import { ProfilesScreen } from '../../../../profiles/profiles-screen';
import { SectionPlaceholder } from '../../../../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the app shell mounts the session's data layer (T-921 D2).
const transport = fakeTransportIfBuilt();

export default function Screen() {
  const client = useMemo(() => new QueryClient(), []);
  return transport === null ? (
    <SectionPlaceholder slug="profiles" />
  ) : (
    <DataProvider client={client} transport={transport}>
      <ProfilesScreen />
    </DataProvider>
  );
}
