/**
 * Calls of the landing page chat (T-867), for a visitor without an account. Nothing here decides what
 * a visitor may see or do: the API does. A refused count is an answer, not a failure (T-863 D9).
 */
import {
  callRoute,
  startClear,
  startFacts,
  startGet,
  startMessages,
  type StartAnswer,
  type StartFactsInput,
  type StartMessageInput,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export const loadStart = (call: Call): Promise<Outcome<StartAnswer>> =>
  call((opts) => callRoute(startGet, undefined, opts));

export const changeFacts = (call: Call, body: StartFactsInput): Promise<Outcome<StartAnswer>> =>
  call((opts) => callRoute(startFacts, { body }, opts));

export const sendMessage = (call: Call, body: StartMessageInput): Promise<Outcome<StartAnswer>> =>
  call((opts) => callRoute(startMessages, { body }, opts));

export const clearStart = (call: Call): Promise<Outcome<StartAnswer>> =>
  call((opts) => callRoute(startClear, undefined, opts));
