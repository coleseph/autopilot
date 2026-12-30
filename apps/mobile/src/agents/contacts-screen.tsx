import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { loadContacts } from '@autopilot/app-client/contacts';
import { keyOf, useQuery } from '../data';
import { OldDataBanner, WriteNote } from '../shell/notes';
import { ScreenHeader } from '../shell/screen-header';
import { StateView, stateKindFor } from '../shell/state-view';
import { Text, space, useTheme } from '../ui';
import { ContactForm } from './contact-form';
import { ContactRow } from './contact-row';
import { useContactActions } from './use-contact-actions';

/** Contacts: list, add, mark do-not-contact (T-930 D9). Phone contacts are never read (D10). */
export function ContactsScreen() {
  const { colors } = useTheme();
  const query = useQuery(keyOf('contacts.list'), loadContacts);
  const { notice, add, mark, busy, onAdd, onSuppress } = useContactActions(query.refresh);
  const { state } = query;
  const failure = state.status === 'error' ? stateKindFor(state.reason, state.offline) : null;
  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      <ScreenHeader title="Contacts" />
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={query.refreshing} onRefresh={query.refresh} />}
      >
        <Text variant="sm" color="textMuted">
          People you may want to reach about a role. Autopilot only drafts a note for you to
          approve; it never sends one on its own, and it never contacts anyone who has opted out.
        </Text>
        {notice === null ? null : <Text accessibilityLiveRegion="polite">{notice}</Text>}
        <WriteNote state={add.state} />
        <WriteNote state={mark.state} />
        <ContactForm onAdd={onAdd} disabled={busy} />
        <Text variant="lg" accessibilityRole="header">
          Your contacts
        </Text>
        {state.status === 'loading' ? <StateView kind="loading" /> : null}
        {state.status === 'error' && failure !== null ? (
          <StateView kind={failure} traceId={state.traceId} onRetry={query.refresh} />
        ) : null}
        {state.status === 'ready' ? (
          <>
            {state.old ? (
              <OldDataBanner fetchedAt={state.fetchedAt} now={Date.now()} onRetry={query.refresh} />
            ) : null}
            {state.data.length === 0 ? (
              <StateView
                kind="empty"
                title="No contacts yet"
                description="People you add, and people Autopilot finds on company websites, appear here."
              />
            ) : (
              state.data.map((c) => (
                <ContactRow key={c.id} contact={c} onSuppress={onSuppress} disabled={busy} />
              ))
            )}
          </>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: space.space4 },
  body: { gap: space.space3, paddingBottom: space.space6 },
});
