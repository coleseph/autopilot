import { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { loadProfiles, sortProfiles } from '@autopilot/app-client/profiles';
import type { Profile } from '@autopilot/contracts';
import { keyOf, useQuery } from '../data';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Button, Text, space, useTheme } from '../ui';
import { NewProfileForm } from './new-profile-form';
import { ProfileCardRow } from './profile-card';
import { useProfileActions } from './use-profile-actions';

/** Your profiles: create, duplicate, make default and archive, as on web (T-921 D3). */
export function ProfilesScreen({ onOpen }: { readonly onOpen?: (id: string) => void }) {
  const { colors } = useTheme();
  const [archived, setArchived] = useState(false);
  const query = useQuery(keyOf('profiles.list', { archived }), (call) =>
    loadProfiles(call, archived),
  );
  const actions = useProfileActions(query.refresh);
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Profiles" />
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        {actions.notice === null ? null : (
          <Text accessibilityLiveRegion="polite">{actions.notice}</Text>
        )}
        <WriteNote state={actions.create.state} />
        <WriteNote state={actions.row.state} />
        <NewProfileForm
          onCreate={actions.onCreate}
          disabled={actions.busy}
          serverErrors={actions.serverErrors}
        />
        <Text variant="lg" accessibilityRole="header">
          Your profiles
        </Text>
        <Button
          variant="ghost"
          onPress={() => {
            setArchived((a) => !a);
          }}
        >
          {archived ? 'Hide archived profiles' : 'Show archived profiles'}
        </Button>
        {state.status === 'loading' ? <StateView kind="loading" /> : null}
        {state.status === 'error' && failure !== null ? (
          <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
        ) : null}
        {state.status === 'ready' ? (
          <ProfileList
            profiles={state.data}
            old={state.old ? state.fetchedAt : null}
            retry={query.refresh}
            actions={actions}
            onOpen={onOpen}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});

function ProfileList({
  profiles,
  old,
  retry,
  actions,
  onOpen,
}: {
  readonly profiles: readonly Profile[];
  readonly old: number | null;
  readonly retry: () => void;
  readonly actions: ReturnType<typeof useProfileActions>;
  readonly onOpen: ((id: string) => void) | undefined;
}) {
  return (
    <>
      {old === null ? null : <OldDataBanner fetchedAt={old} now={Date.now()} onRetry={retry} />}
      {profiles.length === 0 ? (
        <StateView
          kind="empty"
          title="No profiles yet"
          description="Create a profile to say which jobs to look for and how to apply."
        />
      ) : (
        sortProfiles(profiles).map((p) => (
          <ProfileCardRow
            key={p.id}
            profile={p}
            onAction={actions.onAction}
            onOpen={onOpen}
            disabled={actions.busy}
          />
        ))
      )}
    </>
  );
}
