/**
 * In-memory practice source for browser tests only (registered under the test-session flag).
 * It scores nothing real: the "feedback" is a fixed card built from the typed answer so the screens
 * can be exercised end to end without the API, a model or any speech service.
 */
import { PRACTICE_TEXT_MIN_WORDS, type PracticeSessionView } from '@autopilot/contracts';
import type { Outcome } from '../lib/support-api.js';
import { wordCount } from '../lib/practice-view.js';
import type { PracticeSource } from './source.js';

const QUESTIONS = [
  { key: 'common:conflict', text: 'Tell me about a time you disagreed with a teammate.' },
  { key: 'pack:00000001', text: 'Why do you want to work on the payments team?' },
  { key: 'common:failure', text: 'Describe a project that did not go as planned.' },
] as const;

// Not listed: the questions the introduction page practises against (T-846), _common.yaml keys.
const INTRO_QUESTIONS = [
  { key: 'common:common-iq-01', text: 'Tell me about yourself.' },
  { key: 'common:common-iq-02', text: 'Why do you want to work here?' },
  { key: 'common:common-iq-03', text: 'Why are you leaving your current role?' },
] as const;

const REASONS = ['due', 'new_pack', 'common'] as const;

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value });

export function createFixturePracticeSource(): PracticeSource {
  const sessions = new Map<string, PracticeSessionView>();
  let consented = false;
  const voice = () => ({
    available: true,
    consented,
    secondsLeft: 600,
    maxAnswerSeconds: 180 as const,
  });
  let n = 0;
  const nextId = () => `018f0000-0000-7000-8000-${String(++n).padStart(12, '0')}`;
  return {
    queue: () =>
      Promise.resolve(
        ok(
          QUESTIONS.map((q, i) => ({
            questionKey: q.key,
            questionText: q.text,
            reason: REASONS[i] ?? 'common',
            box: i === 0 ? 2 : null,
          })),
        ),
      ),
    voiceStatus: () => Promise.resolve(ok(voice())),
    setConsent: (granted) => {
      consented = granted;
      return Promise.resolve(ok(voice()));
    },
    answerVoice: (id, audio) => {
      const s = sessions.get(id);
      if (!s || s.mode !== 'voice') return Promise.resolve({ ok: false, reason: 'not_found' });
      if (s.status !== 'awaiting_answer' || audio.bytes.byteLength === 0)
        return Promise.resolve({ ok: false, reason: 'invalid' });
      const done: PracticeSessionView = {
        ...s,
        status: 'scoring',
        transcript: null,
      };
      sessions.set(id, done);
      return Promise.resolve(ok(done));
    },
    create: (key, mode = 'text') => {
      if (mode === 'voice' && !consented)
        return Promise.resolve({ ok: false, reason: 'not_found' });
      const q = [...QUESTIONS, ...INTRO_QUESTIONS].find((x) => x.key === key);
      if (!q) return Promise.resolve({ ok: false, reason: 'invalid' });
      const s: PracticeSessionView = {
        id: nextId(),
        mode,
        status: 'awaiting_answer',
        failure: null,
        questionKey: q.key,
        questionText: q.text,
        transcript: null,
        score: null,
        createdAt: new Date().toISOString(),
      };
      sessions.set(s.id, s);
      return Promise.resolve(ok(s));
    },
    get: (id) => {
      const s = sessions.get(id);
      return Promise.resolve(s ? ok(s) : { ok: false, reason: 'not_found' });
    },
    answer: (id, text) => {
      const s = sessions.get(id);
      if (!s) return Promise.resolve({ ok: false, reason: 'not_found' });
      if (s.status !== 'awaiting_answer')
        return Promise.resolve({ ok: false, reason: 'limit_reached' });
      if (wordCount(text) < PRACTICE_TEXT_MIN_WORDS)
        return Promise.resolve({ ok: false, reason: 'invalid' });
      const quote = text.split(/\s+/).slice(0, 6).join(' ');
      const done: PracticeSessionView = {
        ...s,
        status: 'done',
        transcript: text,
        score: {
          overall: 72,
          dimensions: {
            star: 70,
            specificity: 65,
            result: 50,
            relevance: 85,
            length: 90,
            pace: null,
            fillers: null,
          },
          modelScored: true,
          tips: [{ dimension: 'result', text: 'End with a number: what changed because of you?' }],
          worked: [{ part: 'situation', quote }],
          metrics: null,
        },
      };
      sessions.set(id, done);
      return Promise.resolve(ok(done));
    },
    remove: (id) => {
      sessions.delete(id);
      return Promise.resolve(ok(true));
    },
  };
}
