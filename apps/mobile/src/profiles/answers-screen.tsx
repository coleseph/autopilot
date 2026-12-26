import { useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { isId, loadResolved } from '@autopilot/app-client/profiles';
import { keyOf, useQuery } from '../data';
import { OldDataBanner } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Text, space, useTheme } from '../ui';
import { OverrideRow, type IntentRow } from './override-row';
import { useDiscardGuard } from './use-discard-guard';

/** Answers for one profile (T-921 D9). A link that is not a profile id never reaches the API. */
export function AnswersScreen({ profileId }: { readonly profileId: string }) {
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
      <ScreenHeader title="Answers for this profile" />
      {children}
    </View>
  );
}

function Loader({ profileId }: { readonly profileId: string }) {
  const query = useQuery(keyOf('profiles.resolved', { profileId }), (call) =>
    loadResolved(call, profileId),
  );
  // What is typed and not yet saved, per question; leaving with any of it asks first.
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  useDiscardGuard(Object.values(drafts).some((v) => v !== ''));
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  const rows: IntentRow[] =
    state.status === 'ready'
      ? state.data.intents.filter((i) => i.rule === 'profile_overridable')
      : [];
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
            <Text>
              By default every profile gives the answers from your account. Here you can give a
              different answer to one question for this profile only. Saved answers are never shown
              again; you can replace or clear them.
            </Text>
            {rows.length === 0 ? (
              <StateView
                kind="empty"
                title="Nothing to override"
                description="No question allows a different answer per profile yet."
              />
            ) : (
              rows.map((row) => (
                <OverrideRow
                  key={row.key}
                  profileId={profileId}
                  row={row}
                  text={drafts[row.key] ?? ''}
                  onText={(value) => {
                    setDrafts((d) => ({ ...d, [row.key]: value }));
                  }}
                  reload={query.refresh}
                />
              ))
            )}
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
