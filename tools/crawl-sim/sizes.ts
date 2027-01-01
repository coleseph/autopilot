/**
 * T-832: the two sizes a rehearsal runs at and the plan of what goes wrong on the way
 * (docs/design/T-832.md D4 and D6).
 */
import type { Outage } from './internet.js';
import type { WorldOptions } from './world.js';

/** Things that go wrong on purpose, in hours from the start. Entries past the end do nothing. */
export interface Plan {
  readonly outages: readonly (Omit<Outage, 'fromMs' | 'toMs'> & {
    readonly fromHour: number;
    readonly hours: number;
  })[];
  /** A worker dies where it stands and a new one starts after `downMinutes`. */
  readonly kills: readonly {
    readonly worker: number;
    readonly atHour: number;
    readonly downMinutes: number;
  }[];
  /** Every worker is stopped and replaced, two minutes apart. */
  readonly deployAtHours: readonly number[];
}

/** The standard week: one event of each kind, none on the first day. */
export const STANDARD_PLAN: Plan = {
  outages: [
    { host: 'api.lever.co', kind: 'down', fromHour: 28, hours: 3 },
    { host: 'api.ashbyhq.com', kind: 'throttled', fromHour: 54, hours: 0.5 },
    { host: '0co.recruitee.com', kind: 'bot_check', fromHour: 76, hours: 30 },
  ],
  kills: [{ worker: 1, atHour: 31, downMinutes: 10 }],
  deployAtHours: [100],
};

export interface RehearsalOptions {
  readonly boards: number;
  readonly days: number;
  readonly seed?: number;
  readonly workers?: number;
  readonly world?: Partial<WorldOptions>;
  readonly plan?: Plan;
  /** T-832 planted fault: details are read inside the list again, one by one, all or nothing. */
  readonly fault?: 'serial_details';
  /** Real time the run may take. Past it the run is stopped, measured as it stands, and fails. */
  readonly maxRealMs?: number;
  /** Leaves the database in place at the end, to look into a red run. Its name is logged. */
  readonly keepDatabase?: boolean;
  readonly log?: (line: string) => void;
}

/** The two sizes the rehearsal runs at (docs/design/T-832.md D6). */
/**
 * The gate's plan. Its few boards are read a few times a day each, so an outage of the standard
 * three hours can fall between two reads; here each lasts long enough to be met. Ashby has
 * eleven boards, and six hours of throttling met six requests in one run and none in another; twelve
 * hours meet about twenty.
 */
const GATE_PLAN: Plan = {
  outages: [
    { host: 'api.lever.co', kind: 'down', fromHour: 26, hours: 8 },
    { host: 'api.ashbyhq.com', kind: 'throttled', fromHour: 50, hours: 12 },
  ],
  kills: STANDARD_PLAN.kills,
  deployAtHours: [60],
};

export const GATE_SIZE: RehearsalOptions = {
  boards: 80,
  days: 3,
  plan: GATE_PLAN,
  world: { minPostings: 20, emptyShare: 0, giants: [{ ats: 'greenhouse', postings: 400 }] },
};
export const FULL_SIZE: RehearsalOptions = {
  boards: 10_000,
  days: 8,
  world: {
    giants: [
      { ats: 'greenhouse', postings: 5_000 },
      { ats: 'smartrecruiters', postings: 4_000 },
      { ats: 'lever', postings: 2_500 },
    ],
  },
};
