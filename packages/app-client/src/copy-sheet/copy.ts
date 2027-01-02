/**
 * Fixed wording of the copy sheet screens on the phone (T-920). The rules and the longer notes stay
 * in `view.ts`, shared with web. Nothing here holds a value from the sheet.
 */
export const COPY_SHEET_COPY = {
  title: 'Copy sheet',
  loading: 'Loading the copy sheet',
  loadFailed: 'Could not load the copy sheet',
  openPosting: 'Open the job posting in your browser',
  noPosting: 'This job has no link to open. Find it on the employer’s site.',
  postingNote: 'It opens in your phone’s browser, outside Autopilot.',
  needsYou: 'This still needs your answer.',
  answerOnToday: 'Answer it on Today',
  upload: (name: string): string => `Upload your file ${name} on the employer’s site.`,
  copied: 'Copied. It clears from the clipboard in 2 minutes.',
  copyFailed: 'Could not copy.',
  afterSending:
    'When you have sent it, tap “I sent it myself” on the application page, or mark it from the browser extension.',
  back: 'Back to the application',
  backToSheet: 'Back to the copy sheet',
  reveal: {
    title: 'Sensitive answer',
    stepUpLabel: 'Show a sensitive answer',
    loadFailed: 'Could not load this answer',
    cleared: 'It was hidden again after 2 minutes. Show it again if you need it.',
  },
} as const;

export const showLabel = (label: string): string => `Show ${label}`;
export const copyLabel = (label: string): string => `Copy ${label}`;
