/**
 * Answers, self-ID and voice scenarios (T-923), through the real contracts. The self-ID status
 * carries questions and options but never a stored choice, as the API does; the fake API asks for
 * no step-up, so Show returns the ids at once.
 */
import { defineScenario } from '../fake-api/types.js';
import { seeded } from './build.js';

function answerState() {
  const s = seeded(9);
  const answer = (intentKey: string, label: string, value: string, over = {}) => ({
    intentKey,
    label,
    answerType: 'text',
    value,
    source: 'user' as const,
    confirmedAt: s.iso(60),
    ...over,
  });
  return {
    items: [
      answer('phone', 'Phone number', '555-0100', { answerType: 'tel' }),
      answer('current_location', 'Where you live now', 'Austin, TX'),
      answer(
        'work_authorization',
        'Are you legally authorized to work in the United States?',
        'yes',
        {
          answerType: 'yes_no',
          source: 'pack' as const,
          confirmedAt: null,
        },
      ),
    ],
  };
}

export const answersBasic = defineScenario({
  name: 'answers.basic',
  state: answerState,
  handlers: {
    'answers.list': (_req, state) => ({ items: state.items, nextCursor: null }),
  },
});

export const answersEmpty = defineScenario({
  name: 'answers.empty',
  state: () => ({}),
  handlers: { 'answers.list': { items: [], nextCursor: null } },
});

const OPTIONS = [
  { id: 'woman', label: 'Woman' },
  { id: 'man', label: 'Man' },
  { id: 'non_binary', label: 'Non-binary' },
  { id: 'decline', label: 'Decline to answer' },
];

export const selfIdBasic = defineScenario({
  name: 'selfid.basic',
  state: () => ({}),
  handlers: {
    'selfId.status': {
      complete: false,
      questions: [
        {
          intentKey: 'gender',
          label: 'Gender',
          explanation: 'Some employers ask for equal-opportunity reporting.',
          multi: false,
          required: false,
          options: OPTIONS,
          answered: true,
        },
        {
          intentKey: 'veteran_status',
          label: 'Veteran status',
          explanation: 'Asked by employers that hold federal contracts.',
          multi: false,
          required: true,
          options: [
            { id: 'veteran', label: 'I am a veteran' },
            { id: 'not_veteran', label: 'I am not a veteran' },
            { id: 'decline', label: 'Decline to answer' },
          ],
          answered: false,
        },
      ],
    },
    'selfId.get': { intentKey: 'gender', choices: ['decline'] },
  },
});

export const voiceBasic = defineScenario({
  name: 'voice.basic',
  state: () => ({}),
  handlers: {
    'voice.get': {
      styleFeatures: {
        version: 1,
        sampleCount: 2,
        wordCount: 420,
        reliable: true,
        avgSentenceWords: 14.2,
        avgWordLength: 4.8,
        contractionsPer100: 2.5,
        firstPersonPer100: 3.1,
        questionsPer100Sentences: 4,
        exclamationsPer100Sentences: 0,
        bulletLineShare: 0,
        usesEmDash: false,
        formality: 'neutral',
      },
      userBannedPhrases: ['synergy', 'rockstar'],
      globalBannedPhrases: ['passionate', 'results-driven'],
    },
  },
});

export const ANSWERS_SCENARIOS = [answersBasic, answersEmpty, selfIdBasic, voiceBasic] as const;
