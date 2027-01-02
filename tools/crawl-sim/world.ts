/**
 * T-832: the employers of the rehearsal's fake internet. A world is a list of boards, each with
 * its postings, and it changes by itself every simulated day: postings are added, edited and
 * taken down. Everything is derived from one seed, so two runs see the same world.
 *
 * The world is the rehearsal's independent truth. Coverage, freshness and the two durations are
 * worked out from what the world listed and when, never from the crawler's own counts.
 */
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export const SIM_ATS = [
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'workable',
  'recruitee',
  'teamtailor',
] as const;
export type SimAts = (typeof SIM_ATS)[number];

/** What is wrong with a posting, in the ways audit 3 found on real boards (F-47). */
export type Flaw = 'none' | 'http_link' | 'long_title' | 'empty_title';

export interface SimPosting {
  /** The posting's number on its board; with the board it gives the id the site shows. */
  readonly n: number;
  /** How often its list entry has changed. */
  rev: number;
  /** When the site first showed it. */
  readonly bornMs: number;
  /** When a list that named it was first answered in full; null until then. */
  servedMs: number | null;
  readonly flaw: Flaw;
  /** The posting whose title, place and text this one repeats (a second listing of one role). */
  readonly twinOf: number | null;
}

export interface SimBoard {
  readonly index: number;
  readonly ats: SimAts;
  readonly slug: string;
  readonly host: string;
  /** The employer left the hiring system: its address answers "not found" for the whole run. */
  readonly dead: boolean;
  /** The time of day, from the start of the run, at which this employer edits its postings. */
  readonly offsetMs: number;
  readonly postings: SimPosting[];
  /** The next unused posting number. */
  next: number;
  /** The last day whose changes are applied. */
  day: number;
  /** Changes with every edit; the list's ETag where the system sends one. */
  version: number;
  /** When a complete list was last answered. */
  lastServedMs: number | null;
}

export interface Removal {
  readonly board: number;
  readonly externalId: string;
  readonly removedMs: number;
  /** False when the crawler never saw it, so it has nothing to close. */
  readonly wasServed: boolean;
}

export interface MixRow {
  readonly ats: SimAts;
  /** Share of all boards. */
  readonly share: number;
  /** Mean open postings on a board that has any. */
  readonly meanPostings: number;
}

/**
 * The seed directory's mix by hiring system (capacity.ts SEEDED_REGISTRY) and its postings per
 * board. A board's size is drawn from a log-normal law around the mean: most boards are small and
 * a few are very large, as in the directory (101,432 postings at 2,704 companies, doc 19).
 */
export const SEED_MIX: readonly MixRow[] = [
  { ats: 'greenhouse', share: 0.5, meanPostings: 40 },
  { ats: 'lever', share: 0.222, meanPostings: 25 },
  { ats: 'ashby', share: 0.133, meanPostings: 30 },
  { ats: 'smartrecruiters', share: 0.067, meanPostings: 60 },
  { ats: 'workable', share: 0.056, meanPostings: 15 },
  { ats: 'recruitee', share: 0.022, meanPostings: 10 },
];

export interface WorldOptions {
  readonly seed: number;
  readonly boards: number;
  readonly startMs: number;
  readonly mix?: readonly MixRow[];
  /** Spread of board sizes (sigma of the log-normal law). */
  readonly sizeSigma?: number;
  readonly minPostings?: number;
  readonly maxPostings?: number;
  /** Share of boards that list nothing. */
  readonly emptyShare?: number;
  /** Share of boards whose address is gone. */
  readonly deadShare?: number;
  /** Boards of a fixed, very large size, placed first on their hiring system. */
  readonly giants?: readonly { readonly ats: SimAts; readonly postings: number }[];
  /** Daily shares of a board's postings that are edited, taken down and added. */
  readonly changedPerDay?: number;
  readonly removedPerDay?: number;
  readonly addedPerDay?: number;
  /** One posting in this many has a flaw. */
  readonly flawEvery?: number;
}

const DEFAULTS = {
  sizeSigma: 1,
  minPostings: 1,
  maxPostings: 3_000,
  emptyShare: 0.05,
  deadShare: 0.02,
  changedPerDay: 0.03,
  removedPerDay: 0.02,
  addedPerDay: 0.022,
  flawEvery: 300,
} as const;

/** Systems whose sites show a posting under a plain number. */
const DIGIT_IDS: ReadonlySet<string> = new Set(['greenhouse', 'recruitee', 'teamtailor']);

const FIXED_HOSTS: Readonly<Record<string, string>> = {
  greenhouse: 'boards-api.greenhouse.io',
  lever: 'api.lever.co',
  ashby: 'api.ashbyhq.com',
  smartrecruiters: 'api.smartrecruiters.com',
  workable: 'apply.workable.com',
};

/** A stable 32-bit hash of a few numbers. */
export function mix32(...parts: readonly number[]): number {
  let h = 0x811c9dc5;
  for (const p of parts) {
    h = Math.imul(h ^ (p >>> 0), 0x01000193);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 12;
  }
  return h >>> 0;
}

/** A number in [0, 1) from a few numbers. */
export const unit = (...parts: readonly number[]): number => mix32(...parts) / 4_294_967_296;

/** A standard normal draw from a few numbers (Box-Muller). */
function normal(...parts: readonly number[]): number {
  const u = Math.max(unit(...parts, 1), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * unit(...parts, 2));
}

const FLAWS: readonly Flaw[] = ['http_link', 'long_title', 'empty_title'];

export class World {
  readonly boards: SimBoard[] = [];
  readonly removals: Removal[] = [];
  private readonly o: Required<Omit<WorldOptions, 'mix' | 'giants'>>;
  private readonly bySlug = new Map<string, SimBoard>();

  constructor(options: WorldOptions) {
    this.o = { ...DEFAULTS, ...options };
    const mix = options.mix ?? SEED_MIX;
    const giants = [...(options.giants ?? [])];
    let index = 0;
    mix.forEach((row, r) => {
      // The last row takes what rounding left over, so the total is exact.
      const left = options.boards - index;
      const count = r === mix.length - 1 ? left : Math.round(options.boards * row.share);
      for (let i = 0; i < Math.min(count, left); i += 1) {
        const at = giants.findIndex((g) => g.ats === row.ats);
        const giant = at < 0 ? undefined : giants.splice(at, 1)[0];
        this.add(index, row, giant?.postings);
        index += 1;
      }
    });
  }

  private add(index: number, row: MixRow, fixedSize: number | undefined): void {
    const { seed, startMs } = this.o;
    const slug = `${row.ats.slice(0, 2)}${String(index)}co`;
    const board: SimBoard = {
      index,
      ats: row.ats,
      slug,
      // Recruitee and Teamtailor give each employer a host of its own.
      host: FIXED_HOSTS[row.ats] ?? `${slug}.${row.ats}.com`,
      dead: fixedSize === undefined && unit(seed, index, 11) < this.o.deadShare,
      offsetMs: Math.floor(unit(seed, index, 12) * DAY_MS),
      postings: [],
      next: 0,
      day: 0,
      version: 0,
      lastServedMs: null,
    };
    const size = fixedSize ?? this.sizeOf(index, row.meanPostings);
    for (let i = 0; i < size; i += 1) board.postings.push(this.born(board, startMs));
    this.boards.push(board);
    this.bySlug.set(`${row.ats}:${slug}`, board);
  }

  private sizeOf(index: number, mean: number): number {
    const { seed, sizeSigma, minPostings, maxPostings, emptyShare } = this.o;
    if (unit(seed, index, 13) < emptyShare) return 0;
    const mu = Math.log(mean) - (sizeSigma * sizeSigma) / 2;
    const drawn = Math.round(Math.exp(mu + sizeSigma * normal(seed, index, 14)));
    return Math.min(maxPostings, Math.max(minPostings, drawn));
  }

  private born(board: SimBoard, bornMs: number): SimPosting {
    const n = board.next;
    board.next += 1;
    const { seed, flawEvery } = this.o;
    const roll = mix32(seed, board.index, n, 15);
    const flawed = flawEvery > 0 && roll % flawEvery === 0;
    // One posting in twenty repeats the one before it: the same role listed for a second place.
    const twin = !flawed && n > 0 && mix32(seed, board.index, n, 16) % 20 === 0;
    return {
      n,
      rev: 0,
      bornMs,
      servedMs: null,
      flaw: flawed ? (FLAWS[(roll >>> 9) % FLAWS.length] ?? 'none') : 'none',
      twinOf: twin ? n - 1 : null,
    };
  }

  board(ats: string, slug: string): SimBoard | undefined {
    return this.bySlug.get(`${ats}:${slug}`);
  }

  /** The id the site shows for a posting: unique within its hiring system. */
  externalId(board: SimBoard, n: number): string {
    const serial = board.index * 1_000_000 + n;
    if (DIGIT_IDS.has(board.ats)) return String(4_000_000_000 + serial);
    if (board.ats === 'workable') return `W${serial.toString(36).toUpperCase()}`;
    return `${board.ats.slice(0, 2)}-${serial.toString(16).padStart(12, '0')}`;
  }

  /** The posting a site id names on this board, if the board still lists it. */
  find(board: SimBoard, externalId: string): SimPosting | undefined {
    const digits = DIGIT_IDS.has(board.ats);
    const serial = digits
      ? Number(externalId) - 4_000_000_000
      : board.ats === 'workable'
        ? Number.parseInt(externalId.slice(1), 36)
        : Number.parseInt(externalId.slice(3), 16);
    const n = serial - board.index * 1_000_000;
    // Postings stay in the order of their numbers, so a binary search finds one.
    let lo = 0;
    let hi = board.postings.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const at = board.postings[mid]?.n ?? -1;
      if (at === n) return board.postings[mid];
      if (at < n) lo = mid + 1;
      else hi = mid - 1;
    }
    return undefined;
  }

  /** Applies every day's edits up to `nowMs` to one board. */
  advance(board: SimBoard, nowMs: number): void {
    const day = Math.floor((nowMs - this.o.startMs - board.offsetMs) / DAY_MS);
    while (board.day < day) {
      board.day += 1;
      this.editDay(board, this.o.startMs + board.offsetMs + board.day * DAY_MS);
    }
  }

  private editDay(board: SimBoard, atMs: number): void {
    if (board.dead) return;
    const { seed, changedPerDay, removedPerDay, addedPerDay } = this.o;
    const kept: SimPosting[] = [];
    let added = 0;
    let edited = false;
    for (const p of board.postings) {
      const roll = unit(seed, board.index, p.n, board.day, 17);
      if (roll < removedPerDay) {
        this.removals.push({
          board: board.index,
          externalId: this.externalId(board, p.n),
          removedMs: atMs,
          wasServed: p.servedMs !== null,
        });
        edited = true;
        continue;
      }
      if (roll < removedPerDay + changedPerDay) {
        p.rev += 1;
        edited = true;
      }
      if (unit(seed, board.index, p.n, board.day, 18) < addedPerDay) added += 1;
      kept.push(p);
    }
    for (let i = 0; i < added; i += 1) kept.push(this.born(board, atMs));
    if (added > 0 || edited) board.version += 1;
    board.postings.length = 0;
    board.postings.push(...kept);
  }

  advanceAll(nowMs: number): void {
    for (const b of this.boards) this.advance(b, nowMs);
  }

  /** Postings the live boards list now. */
  listedCount(): number {
    return this.boards.reduce((n, b) => n + (b.dead ? 0 : b.postings.length), 0);
  }
}
