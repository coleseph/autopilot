import { Link, Redirect } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { isFakeApiBuild } from '../config/fake-call';
import { noticeText } from '../session/notice-copy';
import { isSessionReady } from '../session/ready';
import { useOptionalSession } from '../shell/session-binding';

/** The sign-in gate (T-910). A signed-in person goes straight on to Today (T-912 part 4). */
export default function Index() {
  const session = useOptionalSession();
  if (session?.view.state === 'signed_in') return <Redirect href="/today" />;
  return (
    <View style={styles.root}>
      <Text accessibilityRole="header" testID="home-title" style={styles.title}>
        Autopilot
      </Text>
      {isFakeApiBuild() ? (
        <Link href="/more/insights" testID="home-insights-link">
          Insights
        </Link>
      ) : null}
      {isFakeApiBuild() ? (
        <Link href="/more/experience" testID="home-experience-link">
          Experience
        </Link>
      ) : null}
      {isFakeApiBuild() ? (
        <Link
          href="/applications/018f0015-0000-7000-8000-000000000001/copy"
          testID="home-copysheet-link"
        >
          Copy sheet
        </Link>
      ) : null}
      {isFakeApiBuild() ? (
        <Link href="/today" testID="home-today-link">
          Today
        </Link>
      ) : null}
      {session?.view.state === 'signed_out' && noticeText(session.view.notice) !== null ? (
        <Text accessibilityRole="alert" testID="signed-out-notice" style={styles.notice}>
          {noticeText(session.view.notice)}
        </Text>
      ) : null}
      {isSessionReady() && session?.signIn != null && session.view.state === 'signed_out' ? (
        <Pressable
          accessibilityRole="button"
          style={styles.button}
          onPress={() => void session.signIn?.()}
        >
          <Text style={styles.buttonText}>Sign in</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 24 },
  title: { fontSize: 24, fontWeight: '600' },
  notice: { fontSize: 16, textAlign: 'center', paddingHorizontal: 32 },
  button: {
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: '#1f4fd1',
  },
  buttonText: { color: '#ffffff', fontSize: 16, fontWeight: '600' },
});
