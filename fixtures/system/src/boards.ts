/**
 * The three board APIs the discovery connectors read (packages/sources/src/ats): Greenhouse,
 * Lever and Ashby. Responses follow the shapes the connectors parse, with data the test sets.
 * Apply URLs must be fixture hosts (loopback), so nothing a connector learns points off-machine.
 */
import { createHash } from 'node:crypto';
import { isFixtureHost } from '@autopilot/ats-core';

export type BoardVendor = 'greenhouse' | 'lever' | 'ashby';

export const BOARD_HOSTS: Readonly<Record<BoardVendor, string>> = {
  greenhouse: 'boards-api.greenhouse.io',
  lever: 'api.lever.co',
  ashby: 'api.ashbyhq.com',
};

export interface GreenhouseField {
  readonly name: string;
  readonly type: string;
  readonly values?: readonly { readonly label: string; readonly value: string | number }[];
}
export interface GreenhouseQuestion {
  readonly label: string;
  readonly required: boolean;
  readonly fields: readonly GreenhouseField[];
}

export interface FixturePosting {
  /** Vendor id: digits for Greenhouse, a UUID-like token for Lever and Ashby. */
  readonly id: string;
  readonly title: string;
  readonly location?: string;
  readonly workplace?: 'remote' | 'hybrid' | 'onsite';
  /** Plain text; Greenhouse gets it as HTML paragraphs. */
  readonly description: string;
  /** The posting's page and apply form: a fixture ATS URL on a loopback host. */
  readonly applyUrl: string;
  /** ISO time; by default two days before the listing is served, so a posting never ages out. */
  readonly postedAt?: string;
  readonly salary?: { readonly min: number; readonly max: number; readonly currency: string };
  /** Greenhouse application questions; a name, email and resume form by default. */
  readonly questions?: readonly GreenhouseQuestion[];
}

/**
 * A fixed default date aged out as the calendar moved: the match score's recency term fell until a
 * journey's postings dropped under the fit threshold. Relative to now, scoring is the same any day.
 */
const DEFAULT_AGE_MS = 2 * 86_400_000;
const postedAtOf = (p: FixturePosting): string =>
  p.postedAt ?? new Date(Date.now() - DEFAULT_AGE_MS).toISOString();

const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

export const DEFAULT_QUESTIONS: readonly GreenhouseQuestion[] = [
  { label: 'First Name', required: true, fields: [{ name: 'first_name', type: 'input_text' }] },
  { label: 'Last Name', required: true, fields: [{ name: 'last_name', type: 'input_text' }] },
  { label: 'Email', required: true, fields: [{ name: 'email', type: 'input_text' }] },
  { label: 'Resume/CV', required: true, fields: [{ name: 'resume', type: 'input_file' }] },
];

export interface BoardControls {
  /** Replaces the board's postings (creating the board). */
  set(vendor: BoardVendor, token: string, postings: readonly FixturePosting[]): void;
  /** Removes one posting, as a closed job does. */
  remove(vendor: BoardVendor, token: string, postingId: string): void;
  /** Removes a whole board: its list answers 404. */
  dropBoard(vendor: BoardVendor, token: string): void;
}

function check(vendor: BoardVendor, token: string, postings: readonly FixturePosting[]): void {
  if (!(vendor in BOARD_HOSTS)) throw new Error(`unknown vendor ${vendor}`);
  if (!TOKEN.test(token)) throw new Error('board token has unexpected characters');
  const seen = new Set<string>();
  for (const p of postings) {
    if (!ID.test(p.id)) throw new Error(`posting id ${p.id} has unexpected characters`);
    if (seen.has(p.id)) throw new Error(`posting id ${p.id} is repeated`);
    seen.add(p.id);
    if (!isFixtureHost(p.applyUrl))
      throw new Error('a posting apply URL must be on a fixture (loopback) host');
    if (vendor === 'greenhouse' && !/^[0-9]+$/.test(p.id))
      throw new Error('a Greenhouse posting id is digits');
  }
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const paragraphs = (text: string): string =>
  text
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p.trim())}</p>`)
    .join('');

function greenhouseList(token: string, postings: readonly FixturePosting[]): unknown {
  return {
    jobs: postings.map((p) => ({
      id: Number(p.id),
      title: p.title,
      absolute_url: p.applyUrl,
      location: { name: p.location ?? '' },
      updated_at: postedAtOf(p),
      first_published: postedAtOf(p),
      // The connector reads HTML here; Greenhouse sends it entity-escaped.
      content: esc(paragraphs(p.description)),
      internal_job_id: Number(p.id) + 1_000_000,
      board_token: token,
    })),
    meta: { total: postings.length },
  };
}

function greenhouseDetail(p: FixturePosting): unknown {
  return {
    id: Number(p.id),
    title: p.title,
    absolute_url: p.applyUrl,
    questions: (p.questions ?? DEFAULT_QUESTIONS).map((q) => ({
      label: q.label,
      required: q.required,
      fields: q.fields.map((f) => ({
        name: f.name,
        type: f.type,
        values: f.values === undefined ? [] : f.values.map((v) => ({ ...v })),
      })),
    })),
    location_questions: [],
    compliance: [],
    demographic_questions: { questions: [] },
    data_compliance: [],
    pay_input_ranges:
      p.salary === undefined
        ? []
        : [
            {
              min_cents: p.salary.min * 100,
              max_cents: p.salary.max * 100,
              currency_type: p.salary.currency,
            },
          ],
  };
}

function leverList(postings: readonly FixturePosting[]): unknown {
  return postings.map((p) => ({
    id: p.id,
    text: p.title,
    hostedUrl: p.applyUrl,
    applyUrl: p.applyUrl,
    createdAt: Date.parse(postedAtOf(p)),
    workplaceType: p.workplace ?? 'unspecified',
    descriptionPlain: p.description,
    categories: { location: p.location ?? null, allLocations: p.location ? [p.location] : [] },
    ...(p.salary === undefined
      ? {}
      : {
          salaryRange: {
            min: p.salary.min,
            max: p.salary.max,
            currency: p.salary.currency,
            interval: 'per-year-salary',
          },
        }),
  }));
}

function ashbyList(postings: readonly FixturePosting[]): unknown {
  return {
    apiVersion: '1',
    jobs: postings.map((p) => ({
      id: p.id,
      title: p.title,
      jobUrl: p.applyUrl,
      applyUrl: p.applyUrl,
      location: p.location ?? null,
      isListed: true,
      isRemote: p.workplace === 'remote',
      workplaceType:
        p.workplace === undefined
          ? 'OnSite'
          : p.workplace === 'onsite'
            ? 'OnSite'
            : p.workplace === 'remote'
              ? 'Remote'
              : 'Hybrid',
      publishedAt: postedAtOf(p),
      descriptionPlain: p.description,
      ...(p.salary === undefined
        ? {}
        : {
            compensation: {
              summaryComponents: [
                {
                  compensationType: 'Salary',
                  interval: '1 YEAR',
                  currencyCode: p.salary.currency,
                  minValue: p.salary.min,
                  maxValue: p.salary.max,
                },
              ],
            },
          }),
    })),
  };
}

export interface JsonReply {
  readonly status: number;
  readonly body: unknown;
  readonly etag?: string;
}

export interface Boards extends BoardControls {
  /** The JSON answer for a board request, or null when the path is not a board API route. */
  handle(vendor: BoardVendor, path: string): JsonReply | null;
}

export function createBoards(): Boards {
  const boards = new Map<string, readonly FixturePosting[]>();
  const key = (v: BoardVendor, t: string): string => `${v}/${t}`;

  const withEtag = (body: unknown): JsonReply => ({
    status: 200,
    body,
    etag: `"${createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16)}"`,
  });
  const notFound: JsonReply = { status: 404, body: { error: 'not found' } };

  return {
    set(vendor, token, postings) {
      check(vendor, token, postings);
      boards.set(key(vendor, token), [...postings]);
    },
    remove(vendor, token, postingId) {
      const current = boards.get(key(vendor, token));
      if (current === undefined) throw new Error('no such board');
      boards.set(
        key(vendor, token),
        current.filter((p) => p.id !== postingId),
      );
    },
    dropBoard(vendor, token) {
      boards.delete(key(vendor, token));
    },
    handle(vendor, path) {
      if (vendor === 'greenhouse') {
        const list = /^\/v1\/boards\/([^/]+)\/jobs$/.exec(path);
        if (list?.[1] !== undefined) {
          const postings = boards.get(key(vendor, list[1]));
          return postings === undefined ? notFound : withEtag(greenhouseList(list[1], postings));
        }
        const one = /^\/v1\/boards\/([^/]+)\/jobs\/([^/]+)$/.exec(path);
        if (one?.[1] !== undefined && one[2] !== undefined) {
          const found = boards.get(key(vendor, one[1]))?.find((p) => p.id === one[2]);
          return found === undefined ? notFound : { status: 200, body: greenhouseDetail(found) };
        }
        return null;
      }
      if (vendor === 'lever') {
        const m = /^\/v0\/postings\/([^/]+)$/.exec(path);
        if (m?.[1] === undefined) return null;
        const postings = boards.get(key(vendor, m[1]));
        return postings === undefined ? notFound : withEtag(leverList(postings));
      }
      const m = /^\/posting-api\/job-board\/([^/]+)$/.exec(path);
      if (m?.[1] === undefined) return null;
      const postings = boards.get(key(vendor, m[1]));
      return postings === undefined ? notFound : withEtag(ashbyList(postings));
    },
  };
}
