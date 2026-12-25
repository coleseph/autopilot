import { useMemo } from 'react';
import { Linking } from 'react-native';
import { fakeTransportIfBuilt } from '../../../../config/fake-call';
import { DataProvider, QueryClient } from '../../../../data';
import { InboxScreen } from '../../../../inbox/InboxScreen';
import { SectionPlaceholder } from '../../../../shell/SectionPlaceholder';

// Only the fake-API builds can call the API for now (T-908 section 8); every other build keeps the
// placeholder until the app shell mounts the session's data layer. Then this file passes the
// session's `connectGmail` (inbox/connect-flow.ts) to `<InboxScreen />` under the shell's provider.
const transport = fakeTransportIfBuilt();

/** The fake builds have no Google: connecting reports success at once, so screens and flows can run. */
const fakeConnect = () => Promise.resolve({ kind: 'connected' } as const);

export default function Screen() {
  const client = useMemo(() => new QueryClient(), []);
  return transport === null ? (
    <SectionPlaceholder slug="inbox" />
  ) : (
    <DataProvider client={client} transport={transport}>
      <InboxScreen
        connect={fakeConnect}
        openLink={(url) => {
          void Linking.openURL(url);
        }}
      />
    </DataProvider>
  );
}
