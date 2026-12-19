/**
 * The in-product disclosure shown immediately before the Google consent screen (T-513). Google's
 * Workspace user data policy requires it inside the app, not only in the privacy policy, and it
 * must say what data is used and how. The web connect page (T-506) renders these strings as they
 * are; docs/legal/privacy-policy.md and docs/security/casa/ quote the same text.
 */
export const USER_DATA_POLICY_URL =
  'https://developers.google.com/terms/api-services-user-data-policy';

export const GMAIL_CONSENT_DISCLOSURE = {
  title: 'Connect Gmail to sort your job-search email',
  points: [
    'Autopilot reads new messages in your inbox to sort job-search email into labels such as Interview, Assessment and Rejection.',
    'It only adds labels and, when you turn it on, moves confirmed rejections and application receipts out of your inbox. It never deletes, sends or forwards email, and it never touches verification codes.',
    'To sort a message it cannot classify with fixed rules, Autopilot sends a shortened excerpt (sender domain, subject and the first part of the body, with addresses, long numbers and link paths removed) to Anthropic, our AI provider, which does not train models on it.',
    'Autopilot stores only the sorting result (sender domain, category and the action taken), never the subject or body. Disconnecting revokes access and deletes that history.',
  ],
  limitedUse:
    "Autopilot's use and transfer of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.",
} as const;
