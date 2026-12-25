/**
 * Covers the app before the system snapshots it for the app switcher (T-911 R4). iOS gets the
 * system blur at start-up, covering inactive and background. On Android, screens that show S2 or
 * S3 already set FLAG_SECURE (SensitiveValue), which blanks the recents preview; every other
 * screen gets a plain cover view as soon as the app stops being active.
 */
import { enableAppSwitcherProtectionAsync } from 'expo-screen-capture';
import { useEffect, useState, type ReactNode } from 'react';
import { AppState, Platform, StyleSheet, View } from 'react-native';

const styles = StyleSheet.create({
  fill: { flex: 1 },
  cover: { ...StyleSheet.absoluteFill, backgroundColor: '#ffffff' },
});

export function PrivacyCover({ children }: { readonly children: ReactNode }) {
  const [covered, setCovered] = useState(AppState.currentState !== 'active');
  useEffect(() => {
    if (Platform.OS === 'ios') void enableAppSwitcherProtectionAsync(1.0).catch(() => {});
    const sub = AppState.addEventListener('change', (state) => {
      setCovered(state !== 'active');
    });
    return () => {
      sub.remove();
    };
  }, []);
  return (
    <View style={styles.fill}>
      {children}
      {covered ? <View testID="privacy-cover" style={styles.cover} /> : null}
    </View>
  );
}
