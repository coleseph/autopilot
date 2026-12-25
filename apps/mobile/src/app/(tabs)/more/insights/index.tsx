import { useMemo } from 'react';
import { fakeTransportIfBuilt } from '../../../../config/fake-call';
import { DataProvider, QueryClient } from '../../../../data';
import { InsightsScreen } from '../../../../insights/InsightsScreen';
import { SectionPlaceholder } from '../../../../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the app shell mounts the session's data layer. Then this file renders
// `<InsightsScreen />` alone, under the shell's own provider.
const transport = fakeTransportIfBuilt();

export default function Screen() {
  const client = useMemo(() => new QueryClient(), []);
  return transport === null ? (
    <SectionPlaceholder slug="insights" />
  ) : (
    <DataProvider client={client} transport={transport}>
      <InsightsScreen />
    </DataProvider>
  );
}
