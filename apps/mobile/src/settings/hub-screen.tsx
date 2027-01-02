import { Link } from 'expo-router';
import { SETTINGS_PAGES } from '@autopilot/app-client/nav';
import { Card, Page, PageHeader, Stack, Text } from '../ui';

/** The settings pages this app has so far; the rest arrive with their own items (T-932 and on). */
export const MOBILE_SETTINGS_PAGES = [
  'security',
  'data',
  'support',
  'billing',
  'privacy',
  'sending',
  'employer',
  'visibility',
  'notifications',
] as const;

export const hubPages = () =>
  SETTINGS_PAGES.filter((p) =>
    (MOBILE_SETTINGS_PAGES as readonly string[]).includes(p.href.replace('/settings/', '')),
  );

export function SettingsHub() {
  const pages = hubPages();
  return (
    <Page>
      <PageHeader title="Settings" />
      <Stack>
        {pages.map((p) => (
          <Link key={p.href} href={`/more${p.href}` as never} accessibilityRole="link">
            <Card>
              <Text bold>{p.label}</Text>
              <Text color="textMuted">{p.summary}</Text>
            </Card>
          </Link>
        ))}
      </Stack>
    </Page>
  );
}
