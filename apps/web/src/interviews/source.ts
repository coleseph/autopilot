/**
 * Where the interview queue gets its data (T-506). Production reads the API
 * (`GET /v1/interviews`) with the visitor's own cookies. Browser tests register a fixture source
 * (instrumentation.ts). When the API cannot be reached the page shows an error state, never
 * invented data.
 */
import type { InterviewItem, PrepPack } from '@autopilot/contracts';
import { cookies } from 'next/headers';
import { loadInterviews } from '../lib/interviews-api.js';
import { loadPrepPack } from '../lib/prep-api.js';
import type { SupportApiDeps } from '../lib/support-api.js';

export interface InterviewSource {
  list(): Promise<readonly InterviewItem[]>;
  /** T-601: the item's prep pack. Throws InterviewsUnavailableError; null when not found. */
  prepPack(itemId: string): Promise<PrepPack | null>;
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

async function deps(): Promise<SupportApiDeps> {
  const jar = await cookies();
  return {
    apiOrigin: process.env.API_INTERNAL_ORIGIN,
    cookieHeader: jar
      .getAll()
      .map((c) => `${c.name}=${encodeURIComponent(c.value)}`)
      .join('; '),
  };
}

const apiSource: InterviewSource = {
  async list() {
    const res = await loadInterviews(await deps());
    if (!res.ok) throw new InterviewsUnavailableError();
    return res.value;
  },
  async prepPack(itemId) {
    const res = await loadPrepPack(await deps(), itemId);
    if (res.ok) return res.value;
    if (res.reason === 'not_found') return null;
    throw new InterviewsUnavailableError();
  },
};

export function getInterviewSource(): InterviewSource {
  return (globalThis as Holder)[KEY] ?? apiSource;
}
