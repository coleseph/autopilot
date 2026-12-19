/**
 * Where the interview queue gets its data (T-506). Production reads the API
 * (`GET /v1/interviews`) with the visitor's own cookies. Browser tests register a fixture source
 * (instrumentation.ts). When the API cannot be reached the page shows an error state, never
 * invented data.
 */
import type { InterviewItem } from '@autopilot/contracts';
import { cookies } from 'next/headers';
import { loadInterviews } from '../lib/interviews-api.js';

export interface InterviewSource {
  list(): Promise<readonly InterviewItem[]>;
}

const KEY = Symbol.for('autopilot.web.interviewSource');
type Holder = { [KEY]?: InterviewSource };

export function registerInterviewSource(source: InterviewSource): void {
  (globalThis as Holder)[KEY] = source;
}

export class InterviewsUnavailableError extends Error {
  constructor() {
    super('interview source is not available');
  }
}

const apiSource: InterviewSource = {
  async list() {
    const jar = await cookies();
    const res = await loadInterviews({
      apiOrigin: process.env.API_INTERNAL_ORIGIN,
      cookieHeader: jar
        .getAll()
        .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
        .join('; '),
    });
    if (!res.ok) throw new InterviewsUnavailableError();
    return res.value;
  },
};

export function getInterviewSource(): InterviewSource {
  return (globalThis as Holder)[KEY] ?? apiSource;
}
