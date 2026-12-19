/** Setup guide shown beside the download (T-501). Markdown, no user data beyond the plus address. */
export function renderSetupGuide(plusAddress: string): string {
  return `# Set up your Autopilot inbox filters

These filters label job mail sent to **${plusAddress}** and tuck rejections away. Nothing leaves Gmail and Autopilot never reads your mail on this path.

1. Download \`mailFilters.xml\`.
2. In Gmail, open **Settings** (gear) → **See all settings** → **Filters and Blocked Addresses**.
3. Choose **Import filters**, then **Choose file**, select \`mailFilters.xml\`, and click **Open file**.
4. Tick all three filters, tick **Apply new filters to existing email** if you want past mail labelled, and click **Create filters**.

What you get:

- Label **Autopilot** on everything sent to ${plusAddress} or coming from common application systems. These stay in your inbox and are never sent to spam.
- Label **Autopilot/Closed** on clear rejection emails, which skip the inbox. They are labelled, not deleted: find them under the label any time.
- Interview, assessment, scheduling and offer emails are never moved out of your inbox.

Use ${plusAddress} as your email on applications. Some forms reject a plus sign; when one does, use your normal address and the ATS-domain filter still labels the reply.
`;
}
