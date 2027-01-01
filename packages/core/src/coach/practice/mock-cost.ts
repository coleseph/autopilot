/**
 * What one practice interview can cost (T-848 design D8). The numbers are the limits the server
 * holds: a model call over the limit is not made, and the interview ends normally. All amounts are
 * in millionths of a dollar, so the table has no rounding error.
 */
import { MOCK_LIMITS, type MockMinutes } from './mock-plan.js';

/** About 2,100 tokens in and 500 out. */
export const MODEL_MICROS_EXPECTED = 10_000;
/** The full 1,500 output tokens of the route. */
export const MODEL_MICROS_CEILING = 20_000;
/** Speech to text, the same price as the usage ledger's TRANSCRIBE_USD_PER_MINUTE. */
export const SPEECH_MICROS_PER_MINUTE = 24_000;
/** Minutes of speech allowed in a session of each length: two thirds of its minutes. */
const SPEECH_MINUTES: Readonly<Record<MockMinutes, number>> = { 15: 10, 30: 20, 45: 30 };

export interface MockCost {
  /** Model calls at most: one for each turn and one more for each answer judged again. */
  readonly calls: number;
  readonly speechMinutes: number;
  readonly modelExpected: number;
  readonly modelCeiling: number;
  readonly speechCeiling: number;
  readonly totalCeiling: number;
}

export function mockCost(minutes: MockMinutes): MockCost {
  const limit = MOCK_LIMITS[minutes];
  const calls = limit.turns + limit.followUps;
  const speechMinutes = SPEECH_MINUTES[minutes];
  const modelCeiling = calls * MODEL_MICROS_CEILING;
  const speechCeiling = speechMinutes * SPEECH_MICROS_PER_MINUTE;
  return {
    calls,
    speechMinutes,
    modelExpected: limit.turns * MODEL_MICROS_EXPECTED,
    modelCeiling,
    speechCeiling,
    totalCeiling: modelCeiling + speechCeiling,
  };
}

/** The call counter goes up before a call is made, and a call over the limit is not made. */
export const callAllowed = (minutes: MockMinutes, callsMade: number): boolean =>
  callsMade < mockCost(minutes).calls;

/** Speech is allowed while the seconds used are under the limit of the session. */
export const speechAllowed = (minutes: MockMinutes, speechSecondsUsed: number): boolean =>
  speechSecondsUsed < mockCost(minutes).speechMinutes * 60;

export const usd = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;
