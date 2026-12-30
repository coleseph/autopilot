import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { isId, loadProfile } from '@autopilot/app-client/profiles';
import type { Profile } from '@autopilot/contracts';
import { keyOf, useQuery } from '../data';
import { OldDataBanner } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Badge, Button, space, useTheme } from '../ui';
import { SettingsFormView } from './settings-form';
import { TitlesPanel } from './titles-panel';

/** One profile: its settings and target titles, as on web (T-921 D4 to D7). */
export type ProfileSection = 'preferences' | 'answers';

export function ProfileScreen({
  profileId,
  onOpenSection,
}: {
  readonly profileId: string;
  readonly onOpenSection?: (section: ProfileSection) => void;
}) {
  // A link that is not a profile id never reaches the API.
  return isId(profileId) ? (
    <ProfileLoader profileId={profileId} onOpenSection={onOpenSection} />
  ) : (
    <NotFound />
  );
}

function NotFound() {
  const { colors } = useTheme();
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Profile" />
      <StateView
        kind="empty"
        title="That could not be found"
        description="This profile link is not valid."
      />
    </View>
  );
}

function ProfileLoader({
  profileId,
  onOpenSection,
}: {
  readonly profileId: string;
  readonly onOpenSection: ((section: ProfileSection) => void) | undefined;
}) {
  const { colors } = useTheme();
  const query = useQuery(keyOf('profiles.get', { profileId }), (call) =>
    loadProfile(call, profileId),
  );
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title={state.status === 'ready' ? state.data.name : 'Profile'} />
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
          <Loaded
            profile={state.data}
            old={state.old ? state.fetchedAt : null}
            reload={query.refresh}
            onOpenSection={onOpenSection}
          />
        ) : null}
      </ScrollView>
    </View>
  );
}

function Loaded({
  profile,
  old,
  reload,
  onOpenSection,
}: {
  readonly onOpenSection: ((section: ProfileSection) => void) | undefined;
  readonly profile: Profile;
  readonly old: number | null;
  readonly reload: () => void;
}) {
  return (
    <>
      {old === null ? null : <OldDataBanner fetchedAt={old} now={Date.now()} onRetry={reload} />}
      <View style={{ flexDirection: 'row', gap: space.space2 }}>
        {profile.isDefault ? <Badge>Default</Badge> : null}
        {profile.archivedAt === null ? null : <Badge tone="attention">Archived</Badge>}
      </View>
      <SettingsFormView profile={profile} reload={reload} />
      {onOpenSection === undefined ? null : (
        <Button
          variant="secondary"
          onPress={() => {
            onOpenSection('preferences');
          }}
        >
          Job preferences
        </Button>
      )}
      {onOpenSection === undefined ? null : (
        <Button
          variant="secondary"
          onPress={() => {
            onOpenSection('answers');
          }}
        >
          Answers for this profile
        </Button>
      )}
      <TitlesPanel profile={profile} reload={reload} />
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});
