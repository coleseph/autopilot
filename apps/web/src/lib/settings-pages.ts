/**
 * The pages under /settings (T-723). One list, read by the settings page and its tests, so a screen
 * cannot be built without being reachable from the hub.
 */
export interface SettingsPage {
  readonly href: string;
  readonly label: string;
  readonly summary: string;
}

export const SETTINGS_PAGES: readonly SettingsPage[] = [
  {
    href: '/settings/security',
    label: 'Security',
    summary: 'Where you are signed in, paired devices and confirming it is you.',
  },
  {
    href: '/settings/billing',
    label: 'Billing',
    summary: 'Your plan, what it includes and your payment details.',
  },
  {
    href: '/settings/data',
    label: 'Your data',
    summary: 'Export what we hold about you, or delete your account.',
  },
  {
    href: '/settings/support',
    label: 'Support access',
    summary: 'Decide whether support can look at your account.',
  },
];
