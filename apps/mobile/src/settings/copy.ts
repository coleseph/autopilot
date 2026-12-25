/** Wording for the phone's settings screens (T-931). Shared wording comes from app-client. */

export const SECURITY_COPY = {
  intro: 'See where your account is signed in and remove anything you do not recognise.',
  othersLabel: 'Sign out all your other web sessions',
  deviceLabel: 'Remove a paired device',
  appLockLabel: 'App lock',
  appLockHint:
    'Ask for Face ID, a fingerprint or your passcode when the app opens, and after it has been in the background for 5 minutes.',
  signOutPhoneTitle: 'Sign out this phone?',
  signOutPhoneBody:
    'This phone will be signed out and its saved data removed. You can sign in again any time.',
  signOutPhoneConfirm: 'Sign out',
} as const;

export const SUPPORT_COPY = {
  intro: 'Decide whether support can look at your account, what they can see and for how long.',
  grantLabel: 'Allow support access',
  revokeLabel: 'End support access',
} as const;
