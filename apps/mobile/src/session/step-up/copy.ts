/** What the step-up prompt says (T-913). Fixed text: no server message ever reaches the screen. */
export const STEP_UP_COPY = {
  title: 'Confirm it is you',
  intro:
    'This is a sensitive change, so we check it is you first. You will confirm in your browser, then come straight back here.',
  confirm: 'Confirm in browser',
  cancel: 'Not now',
  working: 'Waiting for you in the browser',
  failed: 'That did not work. Nothing was changed. Try again.',
  enrollTitle: 'Add a second step first',
  enrollBody:
    'To confirm sensitive changes you need an authenticator app or a passkey on your account. Add one on the web, then come back and try again.',
  enrollLink: 'Open security settings',
  close: 'Close',
} as const;

/** The path on the web app where a second factor is added, as the web prompt links to. */
export const ENROLL_PATH = '/settings/security';
