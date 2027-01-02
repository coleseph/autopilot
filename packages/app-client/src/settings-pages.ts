/**
 * The pages under /settings (T-723, shared with the phone in T-931). One list, read by the settings page and its tests, so a screen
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
    href: '/settings/notifications',
    label: 'Notifications',
    summary: 'What reaches you by email and push, quiet hours and your time zone.',
  },
  {
    href: '/settings/billing',
    label: 'Billing',
    summary: 'Your plan, what it includes and your payment details.',
  },
  {
    href: '/settings/privacy',
    label: 'Privacy and AI',
    summary: 'Whether AI may use your profile text, and what it covers.',
  },
  {
    href: '/settings/sending',
    label: 'Sending',
    summary: 'Whether we send applications for you within your limits, or show you each one first.',
  },
  {
    href: '/settings/employer',
    label: 'Current employer',
    summary: 'Who you work for now, and whether we may apply there.',
  },
  {
    href: '/settings/visibility',
    label: 'Let employers find me',
    summary: 'Off until you turn it on. An anonymous card, for 60 days at a time.',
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
