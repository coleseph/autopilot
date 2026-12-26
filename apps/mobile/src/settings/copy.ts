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

/** Settings > Your data (T-932): web's words from apps/web/src/app/(app)/settings/data/page.tsx. */
export const DATA_COPY = {
  title: 'Your data',
  intro: 'Export what we hold about you, or delete your account.',
  exportHeading: 'Export your data',
  exportIntro:
    'Get a copy of what we hold about you. The archive is ready within a day and is deleted after a few days.',
  exportLabel: 'Request an export',
  downloadLater: 'To download a ready export, open Settings, Your data on the website for now.',
  saveLabel: 'Save the export',
  saveNote:
    'You pick where it goes. Once saved, that copy is yours to keep or delete; the app keeps none.',
  saved: 'Your export was saved where you picked.',
  saveCancelled: 'Nothing was saved.',
  saveFailed: 'The export could not be saved. Nothing was left on this phone. Try again.',
  deleteHeading: 'Delete your account',
  deleteIntro:
    'Deleting your account removes your profile, answers, resumes and applications after a 7-day grace period. You can cancel any time before it ends.',
  deleteLabel: 'Delete my account',
  cancelLabel: 'Cancel deletion',
  loadFailed: 'Could not load your data settings',
} as const;

/** Settings > Billing (T-933). Shared plan and limit wording comes from app-client. */
export const BILLING_COPY = {
  title: 'Billing',
  intro: 'Your plan and what it includes.',
  upgradeLabel: 'Upgrade to Pro',
  manageLabel: 'Manage payment and plan',
  paymentFailed: 'Your last payment did not go through. Open Manage payment to update your card.',
} as const;
