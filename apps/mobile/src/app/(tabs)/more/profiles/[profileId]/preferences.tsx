import { useMemo } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { fakeTransportIfBuilt } from '../../../../../config/fake-call';
import { DataProvider, QueryClient } from '../../../../../data';
import { PreferencesScreen } from '../../../../../profiles/preferences-screen';
import { SectionPlaceholder } from '../../../../../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8; T-921 D2).
const transport = fakeTransportIfBuilt();

export default function Screen() {
  const client = useMemo(() => new QueryClient(), []);
  const { profileId } = useLocalSearchParams<{ profileId: string }>();
  return transport === null ? (
    <SectionPlaceholder slug="profiles" />
  ) : (
    <DataProvider client={client} transport={transport}>
      <PreferencesScreen profileId={profileId} />
    </DataProvider>
  );
}
