import { useMemo } from 'react';
import { useRouter } from 'expo-router';
import type { Transport } from '@autopilot/app-client';
import { fakeDataIfBuilt } from '../../../config/fake-call';
import { DataProvider, QueryClient } from '../../../data';
import { SectionPlaceholder } from '../../../shell/SectionPlaceholder';
import { TodayScreen } from '../../../today/TodayScreen';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the session is wired to screens and mounts the data layer at the root.
const fake = fakeDataIfBuilt();

function FakeToday({ transport }: { readonly transport: Transport }) {
  const router = useRouter();
  const client = useMemo(() => new QueryClient(), []);
  return (
    <DataProvider client={client} transport={transport}>
      <TodayScreen
        open={(href) => {
          router.push(href);
        }}
      />
    </DataProvider>
  );
}

export default function Screen() {
  return fake === null ? (
    <SectionPlaceholder slug="today" />
  ) : (
    <FakeToday transport={fake.transport} />
  );
}
