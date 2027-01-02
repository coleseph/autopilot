/**
 * T-832: what the fake hiring systems answer. One function per system builds the body its real
 * public interface returns, in that system's own field names, so the rehearsal runs the real
 * connectors and their parsers. The text is synthetic and holds no real employer or person.
 */
import { mix32, type SimBoard, type SimPosting, type World } from './world.js';

const TITLES = [
  'Senior Software Engineer',
  'Backend Engineer II',
  'Staff Data Engineer',
  'Product Manager, Payments',
  'Account Executive (Mid-Market)',
  'Registered Nurse - ICU',
  'Customer Success Manager',
  'Machine Learning Engineer',
  'Warehouse Associate',
  'Senior Product Designer',
  'DevOps Engineer - Remote',
  'Financial Analyst',
  'Sales Development Representative',
  'Marketing Manager, Lifecycle',
  'Data Analyst',
  'Technical Recruiter',
];
const PLACES: readonly (readonly [string, string, string])[] = [
  ['San Francisco', 'CA', 'US'],
  ['Austin', 'TX', 'US'],
  ['New York', 'NY', 'US'],
  ['Denver', 'CO', 'US'],
  ['Seattle', 'WA', 'US'],
  ['Chicago', 'IL', 'US'],
  ['London', 'England', 'GB'],
  ['Berlin', 'Berlin', 'DE'],
];
const WORDS = (
  'build own ship review plan measure design support customers services payments data platform ' +
  'reliability teams roadmap quality metrics partners security growth hiring mentoring pipeline ' +
  'incident migration storage search ranking mobile web release budget forecast contracts patients'
).split(' ');

/** 256 ready sentences; a posting's text is a choice of them, so building one costs little. */
const SENTENCES: readonly string[] = Array.from({ length: 256 }, (_, s) =>
  Array.from({ length: 14 }, (__, w) => WORDS[mix32(s, w, 31) % WORDS.length]).join(' '),
);

export interface Words {
  readonly id: string;
  readonly title: string;
  readonly city: string;
  readonly region: string;
  readonly country: string;
  readonly remote: boolean;
  /** Plain text, about 3,500 characters at the median. */
  readonly text: string;
  readonly html: string;
  readonly url: string;
  readonly publishedMs: number;
  /** Yearly pay in whole dollars, when the employer states one. */
  readonly pay: { readonly min: number; readonly max: number } | null;
}

function lines(key: number, rev: number): string[] {
  // 12 to 52 lines: short notices and long descriptions both occur.
  const count = 12 + (mix32(key, 32) % 41);
  const out = Array.from(
    { length: count },
    (_, i) => `${SENTENCES[mix32(key, i, 33) % SENTENCES.length] ?? ''}.`,
  );
  if (rev > 0) out.push(`Updated ${String(rev)} times since it was first published.`);
  return out;
}

/** The words of one posting. A twin repeats its original's title, place and text. */
export function wordsOf(world: World, board: SimBoard, p: SimPosting): Words {
  const key = mix32(board.index, p.twinOf ?? p.n, 34);
  const place = PLACES[key % PLACES.length] ?? PLACES[0];
  const body = lines(key, p.rev);
  const pays = key % 3 !== 0;
  const pay = pays ? { min: (90 + (key % 80)) * 1000, max: (180 + (key % 60)) * 1000 } : null;
  const id = world.externalId(board, p.n);
  const good = TITLES[(key >>> 4) % TITLES.length] ?? 'Engineer';
  const title =
    p.flaw === 'empty_title' ? '' : p.flaw === 'long_title' ? `${good} ${'x'.repeat(300)}` : good;
  const scheme = p.flaw === 'http_link' ? 'http' : 'https';
  return {
    id,
    title,
    city: place?.[0] ?? '',
    region: place?.[1] ?? '',
    country: place?.[2] ?? '',
    remote: key % 5 === 0,
    text: body.join('\n'),
    html: body.map((l) => `<p>${l}</p>`).join(''),
    url: `${scheme}://jobs.${board.slug}.example/${id}`,
    publishedMs: p.bornMs - (key % 30) * 86_400_000,
    pay,
  };
}

const iso = (ms: number): string => new Date(ms).toISOString();
const placeText = (w: Words): string => `${w.city}, ${w.region}`;

function greenhouseList(world: World, board: SimBoard): unknown {
  return {
    jobs: board.postings.map((p) => {
      const w = wordsOf(world, board, p);
      return {
        id: Number(w.id),
        title: w.title,
        absolute_url: w.url,
        location: { name: w.remote ? 'Remote - US' : placeText(w) },
        updated_at: iso(w.publishedMs),
        first_published: iso(w.publishedMs),
        content: w.html.replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
        internal_job_id: p.rev,
      };
    }),
  };
}

function greenhouseDetail(w: Words): unknown {
  const field = (name: string, type: string) => ({ name, type, values: [] });
  return {
    id: Number(w.id),
    title: w.title,
    absolute_url: w.url,
    questions: [
      { label: 'First Name', required: true, fields: [field('first_name', 'input_text')] },
      { label: 'Last Name', required: true, fields: [field('last_name', 'input_text')] },
      { label: 'Email', required: true, fields: [field('email', 'input_text')] },
      { label: 'Resume/CV', required: true, fields: [field('resume', 'input_file')] },
    ],
    pay_input_ranges:
      w.pay === null
        ? []
        : [{ min_cents: w.pay.min * 100, max_cents: w.pay.max * 100, currency_type: 'USD' }],
  };
}

function leverList(world: World, board: SimBoard): unknown {
  return board.postings.map((p) => {
    const w = wordsOf(world, board, p);
    return {
      id: w.id,
      text: w.title,
      hostedUrl: w.url,
      applyUrl: `${w.url}/apply`,
      createdAt: w.publishedMs,
      workplaceType: w.remote ? 'remote' : 'on-site',
      descriptionPlain: w.text,
      categories: { location: placeText(w) },
      ...(w.pay === null
        ? {}
        : { salaryRange: { ...w.pay, currency: 'USD', interval: 'per-year-salary' } }),
    };
  });
}

function ashbyList(world: World, board: SimBoard): unknown {
  return {
    jobs: board.postings.map((p) => {
      const w = wordsOf(world, board, p);
      return {
        id: w.id,
        title: w.title,
        jobUrl: w.url,
        applyUrl: `${w.url}/application`,
        location: placeText(w),
        isListed: true,
        isRemote: w.remote,
        publishedAt: iso(w.publishedMs),
        descriptionPlain: w.text,
        updatedCount: p.rev,
      };
    }),
  };
}

function smartRecruitersPage(
  world: World,
  board: SimBoard,
  offset: number,
  limit: number,
): unknown {
  return {
    offset,
    limit,
    totalFound: board.postings.length,
    content: board.postings.slice(offset, offset + limit).map((p) => {
      const w = wordsOf(world, board, p);
      return {
        id: w.id,
        name: w.title,
        releasedDate: iso(w.publishedMs),
        location: { city: w.city, region: w.region, country: w.country, remote: w.remote },
        revision: p.rev,
      };
    }),
  };
}

function smartRecruitersDetail(w: Words): unknown {
  return {
    applyUrl: `${w.url}/apply`,
    location: { city: w.city, region: w.region, country: w.country, remote: w.remote },
    jobAd: { sections: { jobDescription: { text: w.html } } },
  };
}

function workableList(world: World, board: SimBoard): unknown {
  return {
    jobs: board.postings.map((p) => {
      const w = wordsOf(world, board, p);
      return {
        shortcode: w.id,
        title: w.title,
        url: w.url,
        application_url: `${w.url}/apply`,
        description: w.html,
        telecommuting: w.remote,
        city: w.city,
        state: w.region,
        country: w.country,
        published_on: iso(w.publishedMs).slice(0, 10),
      };
    }),
  };
}

function recruiteeList(world: World, board: SimBoard): unknown {
  return {
    offers: board.postings.map((p) => {
      const w = wordsOf(world, board, p);
      return {
        id: Number(w.id),
        title: w.title,
        careers_url: w.url,
        careers_apply_url: `${w.url}/c/new`,
        description: w.html,
        location: placeText(w),
        remote: w.remote,
        published_at: iso(w.publishedMs),
      };
    }),
  };
}

const xml = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/**
 * One page of a Teamtailor job feed (RSS, T-973). The feed has no seniority, pay or id beyond the
 * guid, and a job's link is on the employer's own Teamtailor host.
 */
export function teamtailorFeed(
  world: World,
  board: SimBoard,
  offset: number,
  limit: number,
): string {
  const items = board.postings.slice(offset, offset + limit).map((p) => {
    const w = wordsOf(world, board, p);
    const scheme = p.flaw === 'http_link' ? 'http' : 'https';
    return (
      `<item><title>${xml(w.title)}</title>` +
      `<description><![CDATA[${w.html}]]></description>` +
      `<pubDate>${new Date(w.publishedMs).toUTCString()}</pubDate>` +
      `<link>${scheme}://${board.host}/jobs/${w.id}-role-${String(p.rev)}</link>` +
      `<remoteStatus>${w.remote ? 'fully' : 'none'}</remoteStatus><guid>${w.id}</guid>` +
      `<tt:locations><tt:location><tt:city>${xml(w.city)}</tt:city>` +
      `<tt:country>${xml(w.country)}</tt:country></tt:location></tt:locations></item>`
    );
  });
  return (
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel>' +
    `<title>${xml(board.slug)}</title><link>https://${board.host}/jobs</link>` +
    `${items.join('')}</channel></rss>`
  );
}

/** What a request asks for, read from the address the real connector built. */
export type Asked =
  | { readonly kind: 'robots' }
  | {
      readonly kind: 'list';
      readonly board: SimBoard;
      readonly offset: number;
      readonly limit: number;
    }
  | { readonly kind: 'detail'; readonly board: SimBoard; readonly id: string }
  | { readonly kind: 'unknown_board' }
  | { readonly kind: 'other' };

const ROUTES: readonly {
  readonly ats: string;
  readonly host: string;
  readonly path: RegExp;
}[] = [
  {
    ats: 'greenhouse',
    host: 'boards-api.greenhouse.io',
    path: /^\/v1\/boards\/([^/]+)\/jobs(?:\/([^/]+))?$/,
  },
  { ats: 'lever', host: 'api.lever.co', path: /^\/v0\/postings\/([^/]+)$/ },
  { ats: 'ashby', host: 'api.ashbyhq.com', path: /^\/posting-api\/job-board\/([^/]+)$/ },
  {
    ats: 'smartrecruiters',
    host: 'api.smartrecruiters.com',
    path: /^\/v1\/companies\/([^/]+)\/postings(?:\/([^/]+))?$/,
  },
  { ats: 'workable', host: 'apply.workable.com', path: /^\/api\/v1\/widget\/accounts\/([^/]+)$/ },
];

export function ask(world: World, url: URL): Asked {
  if (url.pathname === '/robots.txt') return { kind: 'robots' };
  const host = url.hostname.toLowerCase();
  const all = { offset: 0, limit: Number.MAX_SAFE_INTEGER };
  if (host.endsWith('.recruitee.com')) {
    const board = world.board('recruitee', host.slice(0, -'.recruitee.com'.length));
    if (board === undefined) return { kind: 'unknown_board' };
    return url.pathname === '/api/offers/' ? { kind: 'list', board, ...all } : { kind: 'other' };
  }
  if (host.endsWith('.teamtailor.com')) {
    const board = world.board('teamtailor', host.slice(0, -'.teamtailor.com'.length));
    if (board === undefined) return { kind: 'unknown_board' };
    if (url.pathname !== '/jobs.rss') return { kind: 'other' };
    return {
      kind: 'list',
      board,
      offset: Number(url.searchParams.get('offset') ?? '0'),
      limit: Number(url.searchParams.get('per_page') ?? '100'),
    };
  }
  const route = ROUTES.find((r) => r.host === host);
  const m = route?.path.exec(url.pathname);
  if (route === undefined || m === null || m === undefined) return { kind: 'other' };
  const board = world.board(route.ats, m[1] ?? '');
  if (board === undefined) return { kind: 'unknown_board' };
  if (m[2] !== undefined) return { kind: 'detail', board, id: decodeURIComponent(m[2]) };
  if (route.ats !== 'smartrecruiters') return { kind: 'list', board, ...all };
  return {
    kind: 'list',
    board,
    offset: Number(url.searchParams.get('offset') ?? '0'),
    limit: Number(url.searchParams.get('limit') ?? '100'),
  };
}

export function listBody(world: World, board: SimBoard, offset: number, limit: number): unknown {
  switch (board.ats) {
    case 'greenhouse':
      return greenhouseList(world, board);
    case 'lever':
      return leverList(world, board);
    case 'ashby':
      return ashbyList(world, board);
    case 'smartrecruiters':
      return smartRecruitersPage(world, board, offset, limit);
    case 'workable':
      return workableList(world, board);
    case 'recruitee':
      return recruiteeList(world, board);
    case 'teamtailor':
      // A feed, not JSON: the fake internet sends `teamtailorFeed` as text.
      return null;
  }
}

/** The detail of one posting, or null when the site no longer has it. */
export function detailBody(world: World, board: SimBoard, id: string): unknown {
  const p = world.find(board, id);
  if (p === undefined) return null;
  const w = wordsOf(world, board, p);
  return board.ats === 'greenhouse' ? greenhouseDetail(w) : smartRecruitersDetail(w);
}
