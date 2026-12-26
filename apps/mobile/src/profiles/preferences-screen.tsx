import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { isId, loadPreferences } from '@autopilot/app-client/profiles';
import { keyOf, useQuery } from '../data';
import { OldDataBanner } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { space, useTheme } from '../ui';
import { PreferencesFormView } from './preferences-form';

/** A profile's job preferences (T-921 D8). A link that is not a profile id never reaches the API. */
export function PreferencesScreen({ profileId }: { readonly profileId: string }) {
  return isId(profileId) ? (
    <Loader profileId={profileId} />
  ) : (
    <Frame>
      <StateView
        kind="empty"
        title="That could not be found"
        description="This profile link is not valid."
      />
    </Frame>
  );
}

function Frame({ children }: { readonly children: React.ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Job preferences" />
      {children}
    </View>
  );
}

function Loader({ profileId }: { readonly profileId: string }) {
  const query = useQuery(keyOf('preferences.get', { profileId }), (call) =>
    loadPreferences(call, profileId),
  );
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <Frame>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        {state.status === 'loading' ? <StateView kind="loading" /> : null}
        {state.status === 'error' && failure !== null ? (
          <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
        ) : null}
        {state.status === 'ready' ? (
          <>
            {state.old ? (
              <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
            ) : null}
            <PreferencesFormView
              profileId={profileId}
              preferences={state.data}
              reload={query.refresh}
            />
          </>
        ) : null}
      </ScrollView>
    </Frame>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});
