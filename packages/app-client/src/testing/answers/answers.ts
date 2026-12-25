// Fake answers for the answers, self-ID and voice routes (T-905). Self-ID returns only labels and
// ids; the stored-choice route returns a placeholder id, never a real S3 value.
const ANSWER = {
  intentKey: 'work_authorization',
  label: 'Work authorization',
  answerType: 'text',
  value: 'Yes',
  source: 'user',
  confirmedAt: null,
};
const SELF_ID = {
  questions: [
    {
      intentKey: 'gender',
      label: 'Gender',
      explanation: 'Voluntary.',
      multi: false,
      required: false,
      options: [
        { id: 'a', label: 'Option A' },
        { id: 'decline', label: 'Prefer not to say' },
      ],
      answered: false,
    },
  ],
  complete: false,
};
const VOICE = { styleFeatures: null, userBannedPhrases: ['x'], globalBannedPhrases: [] };

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/answers(\?.*)?$/u, { items: [ANSWER], nextCursor: null }],
  [/^PUT \/v1\/answers\/[^/]+$/u, ANSWER],
  [/^GET \/v1\/self-id$/u, SELF_ID],
  [/^GET \/v1\/self-id\/[^/]+$/u, { intentKey: 'gender', choices: ['a'] }],
  [/^PUT \/v1\/self-id\/[^/]+$/u, { intentKey: 'gender', answered: true }],
  [/^GET \/v1\/voice$/u, VOICE],
  [/^PUT \/v1\/voice\/(banned-phrases|samples)$/u, VOICE],
  [/^DELETE \/v1\/voice\/samples$/u, VOICE],
];
