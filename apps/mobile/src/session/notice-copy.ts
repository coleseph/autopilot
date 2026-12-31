import type { SignedOutNotice } from './machine';

/** T-910 AC 3: why the person is back at sign-in, in plain words and with the next step. */
const COPY: Readonly<Record<SignedOutNotice, string>> = {
  revoked:
    'This phone was disconnected from your account. That happens when you remove it from another device, or when it has not been used for a long while. Sign in to connect it again.',
  expired: 'Your session ended. Sign in again to carry on.',
  reinstalled:
    'Autopilot was reinstalled, so you were signed out to keep your account safe. Sign in again to carry on.',
  signed_out: 'You signed out. Sign in again whenever you are ready.',
};

export function noticeText(notice: SignedOutNotice | undefined): string | null {
  return notice === undefined ? null : COPY[notice];
}
