/**
 * Synthetic resumes for the parseResume eval (docs/design/T-203.md section 10.1). Every person,
 * company, address and number here is invented; email domains are example.com and phone numbers
 * use the 555-01xx fiction range.
 *
 * Each case is built from structured ground truth, rendered as resume text in one of four header
 * layouts and seven date styles, then normalized and redacted exactly as the worker does before the
 * model sees it. `expected` is the ideal route output for that redacted text, so it doubles as a
 * perfect proposal for the validator: `parse-resume.test.ts` checks that validation keeps every role,
 * date and fact of it. `write-parse-resume.ts` writes the JSONL files from this module.
 */
import {
  findResumeName,
  normalizeResumeText,
  redactForModel,
  type ProposedFact,
  type ProposedResume,
  type ProposedRole,
  type Redaction,
} from '@autopilot/core';

type Kind = ProposedRole['kind'];
type EmploymentType = ProposedRole['employmentType'];
interface YM {
  year: number;
  month: number | null;
}

interface Bullet {
  body: string;
  metric: { value: number; unit: string } | null;
  tools: string[];
}

interface RoleTruth {
  kind: Kind;
  employer: string;
  title: string;
  location: string | null;
  employmentType: EmploymentType;
  start: YM;
  end: YM | 'present';
  bullets: Bullet[];
}

interface ProjectTruth {
  name: string;
  line: string;
  url: string | null;
  bullets: Bullet[];
}

export interface ResumeTruth {
  id: string;
  name: string;
  email: string;
  phone: string;
  handle: string;
  address: string | null;
  personal: string[];
  layout: 0 | 1 | 2 | 3;
  dateStyle: number;
  bulletGlyph: string;
  roles: RoleTruth[];
  education: RoleTruth[];
  volunteer: RoleTruth[];
  projects: ProjectTruth[];
  skills: string[];
}

export interface ParseResumeCase {
  id: string;
  truth: ResumeTruth;
  /** What the extractor would return (before normalization). */
  raw: string;
  /** Normalized text: what spans point into. */
  normalized: string;
  redaction: Redaction;
  /** The ideal route output for `redaction.text`. */
  expected: ProposedResume;
}

// ---------------------------------------------------------------- deterministic pools

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = [
  'Avery',
  'Jordan',
  'Riley',
  'Morgan',
  'Casey',
  'Quinn',
  'Rowan',
  'Emerson',
  'Harper',
  'Sawyer',
];
const LAST = [
  'Quillfeather',
  'Brightwater',
  'Oakhaven',
  'Stonebridge',
  'Larkspur',
  'Fernwood',
  'Ashcombe',
  'Wrenfield',
  'Holloway',
  'Marlowe',
];

const EMPLOYERS = [
  'Northwind Example Co.',
  'Contoso Robotics',
  'Fabrikam Health',
  'Tailspin Logistics',
  'Wingtip Analytics',
  'Adatum Payments',
  'Litware Labs',
  'Proseware Media',
  'Woodgrove Example Bank',
  'Blue Yonder Example Air',
  'Trey Research Example',
  'Relecloud Example',
];
const CITIES = [
  'Austin, TX',
  'Denver, CO',
  'Remote',
  'Seattle, WA',
  'Raleigh, NC',
  'Toronto, ON',
  'Chicago, IL',
];

const TRACKS: { titles: [string, string]; bullets: Bullet[] }[] = [
  {
    titles: ['Software Engineer', 'Senior Software Engineer'],
    bullets: [
      {
        body: 'Reduced p95 API latency by 38% by adding Redis caching to the order service',
        metric: { value: 38, unit: '%' },
        tools: ['Redis'],
      },
      {
        body: 'Built a TypeScript client library used by 14 internal teams',
        metric: { value: 14, unit: 'teams' },
        tools: ['TypeScript'],
      },
      {
        body: 'Migrated nightly batch jobs from cron to Kubernetes CronJobs',
        metric: null,
        tools: ['Kubernetes'],
      },
      {
        body: 'Cut CI time from 25 minutes to 9 minutes by parallelizing test shards',
        metric: { value: 9, unit: 'minutes' },
        tools: [],
      },
      {
        body: 'Designed the PostgreSQL schema for the billing ledger',
        metric: null,
        tools: ['PostgreSQL'],
      },
      {
        body: 'Mentored 3 junior engineers through their first on-call rotation',
        metric: { value: 3, unit: 'engineers' },
        tools: [],
      },
    ],
  },
  {
    titles: ['Data Analyst', 'Senior Data Analyst'],
    bullets: [
      {
        body: 'Built weekly retention dashboards in Looker for the growth team',
        metric: null,
        tools: ['Looker'],
      },
      {
        body: 'Wrote SQL models that replaced 40 manual spreadsheet reports',
        metric: { value: 40, unit: 'reports' },
        tools: ['SQL'],
      },
      {
        body: 'Ran 12 pricing experiments and reported results to leadership',
        metric: { value: 12, unit: 'experiments' },
        tools: [],
      },
      {
        body: 'Automated data quality checks in Python, catching 95% of late loads',
        metric: { value: 95, unit: '%' },
        tools: ['Python'],
      },
      { body: 'Documented metric definitions for finance and product', metric: null, tools: [] },
    ],
  },
  {
    titles: ['Product Manager', 'Senior Product Manager'],
    bullets: [
      {
        body: 'Launched self-serve onboarding, raising trial conversion by 6%',
        metric: { value: 6, unit: '%' },
        tools: [],
      },
      {
        body: 'Led discovery interviews with 30 customers to shape the roadmap',
        metric: { value: 30, unit: 'customers' },
        tools: [],
      },
      {
        body: 'Wrote specs in Jira and Confluence for a team of 8 engineers',
        metric: { value: 8, unit: 'engineers' },
        tools: ['Jira', 'Confluence'],
      },
      { body: 'Retired two legacy plans with no measured churn impact', metric: null, tools: [] },
      { body: 'Set quarterly goals with design and engineering leads', metric: null, tools: [] },
    ],
  },
  {
    titles: ['Site Reliability Engineer', 'Staff Site Reliability Engineer'],
    bullets: [
      {
        body: 'Brought monthly availability from 99.5% to 99.95% for the checkout API',
        metric: { value: 99.95, unit: '%' },
        tools: [],
      },
      {
        body: 'Wrote Terraform modules for VPCs, databases and queues',
        metric: null,
        tools: ['Terraform'],
      },
      {
        body: 'Cut cloud spend by $18k per month by rightsizing instances',
        metric: { value: 18_000, unit: 'USD/month' },
        tools: [],
      },
      {
        body: 'Ran incident reviews and tracked 50 follow-up actions to completion',
        metric: { value: 50, unit: 'actions' },
        tools: [],
      },
      {
        body: 'Introduced Prometheus alerting with runbooks for every page',
        metric: null,
        tools: ['Prometheus'],
      },
    ],
  },
  {
    titles: ['Customer Success Manager', 'Senior Customer Success Manager'],
    bullets: [
      {
        body: 'Managed a book of 45 mid-market accounts',
        metric: { value: 45, unit: 'accounts' },
        tools: [],
      },
      {
        body: 'Raised net revenue retention to 112% across my accounts',
        metric: { value: 112, unit: '%' },
        tools: [],
      },
      {
        body: 'Built onboarding playbooks in Salesforce for new customers',
        metric: null,
        tools: ['Salesforce'],
      },
      { body: 'Ran quarterly business reviews with customer executives', metric: null, tools: [] },
    ],
  },
];

const INTERN_BULLETS: Bullet[] = [
  {
    body: 'Added unit tests that raised coverage of the payments module to 80%',
    metric: { value: 80, unit: '%' },
    tools: [],
  },
  { body: 'Built an internal admin page in React', metric: null, tools: ['React'] },
];
const SCHOOLS = [
  'State Example University',
  'Example Institute of Technology',
  'Lakeside Example College',
];
const DEGREES = [
  'B.S. Computer Science',
  'B.A. Economics',
  'M.S. Data Science',
  'B.S. Information Systems',
];
const SKILL_SETS = [
  ['Python', 'TypeScript', 'PostgreSQL', 'AWS', 'Docker'],
  ['SQL', 'Python', 'Looker', 'dbt', 'Excel'],
  ['Jira', 'Confluence', 'Figma', 'SQL', 'Amplitude'],
  ['Terraform', 'Kubernetes', 'Prometheus', 'Go', 'AWS'],
  ['Salesforce', 'Gainsight', 'Zendesk', 'Excel'],
];
const PROJECTS: ProjectTruth[] = [
  {
    name: 'Trailmap',
    line: 'Trailmap, an open-source hiking route planner',
    url: 'github.com/example-dev/trailmap',
    bullets: [
      {
        body: 'Implemented offline map caching with IndexedDB',
        metric: null,
        tools: ['IndexedDB'],
      },
    ],
  },
  {
    name: 'Budget Buddy',
    line: 'Budget Buddy, a personal finance tracker',
    url: 'https://example.org/budget-buddy',
    bullets: [
      {
        body: 'Wrote the import pipeline for 3 bank export formats',
        metric: { value: 3, unit: 'formats' },
        tools: [],
      },
    ],
  },
];

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MONTH_LONG = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const GLYPHS = ['- ', '• ', '* ', '– ', '▪ '];

// ---------------------------------------------------------------- date styles

/** Seven date styles. Style 2 is year only, so its dates carry a null month. */
export const DATE_STYLES = 7;

function fmt(d: YM, style: number): string {
  const m = d.month ?? 1;
  const mm = String(m).padStart(2, '0');
  switch (style) {
    case 0:
      return `${MONTH_SHORT[m - 1] ?? ''} ${String(d.year)}`;
    case 1:
      return `${mm}/${String(d.year)}`;
    case 2:
      return String(d.year);
    case 3:
      return `${MONTH_LONG[m - 1] ?? ''} ${String(d.year)}`;
    case 4:
      return `${String(d.year)}-${mm}`;
    case 5:
      return `${mm}.${String(d.year)}`;
    default:
      return `${MONTH_SHORT[m - 1] ?? ''}. ${String(d.year)}`;
  }
}

function range(start: YM, end: YM | 'present', style: number): string {
  const sep = style === 3 ? ' to ' : style === 1 || style === 5 ? ' - ' : ' – ';
  const endText = end === 'present' ? (style === 3 ? 'Current' : 'Present') : fmt(end, style);
  return `${fmt(start, style)}${sep}${endText}`;
}

const yearOnly = (d: YM, style: number): YM => (style === 2 ? { year: d.year, month: null } : d);

// ---------------------------------------------------------------- truth generation

function pick<T>(rand: () => number, xs: readonly T[]): T {
  return xs[Math.floor(rand() * xs.length)] as T;
}

function take<T>(rand: () => number, xs: readonly T[], n: number): T[] {
  const pool = [...xs];
  const out: T[] = [];
  while (out.length < n && pool.length > 0)
    out.push(pool.splice(Math.floor(rand() * pool.length), 1)[0] as T);
  return out;
}

function addMonths(d: YM, n: number): YM {
  const idx = d.year * 12 + ((d.month ?? 1) - 1) + n;
  return { year: Math.floor(idx / 12), month: (idx % 12) + 1 };
}

function buildTruth(i: number): ResumeTruth {
  const rand = prng(1000 + i);
  const first = FIRST[i % FIRST.length] as string;
  const last = LAST[(i * 3 + 1) % LAST.length] as string;
  const track = TRACKS[i % TRACKS.length] as (typeof TRACKS)[number];
  const dateStyle = i % DATE_STYLES;
  const layout = (Math.floor(i / DATE_STYLES) % 4) as ResumeTruth['layout'];
  const employers = take(rand, EMPLOYERS, 4);
  const roles: RoleTruth[] = [];
  // Most recent first. Promotion within one employer on every third case.
  let end: YM | 'present' = i % 5 === 4 ? { year: 2026, month: 3 } : 'present';
  let cursor: YM = { year: 2026, month: 6 };
  const nRoles = 1 + (i % 4);
  for (let r = 0; r < nRoles; r += 1) {
    const months = 14 + Math.floor(rand() * 30);
    const start = addMonths(end === 'present' ? cursor : end, -months);
    const promoted = r === 0 && i % 3 === 0 && nRoles > 1;
    const title = promoted || (r === 0 && nRoles > 2) ? track.titles[1] : track.titles[0];
    const contract = i % 7 === 3 && r === nRoles - 1;
    roles.push({
      kind: 'role',
      employer:
        promoted || (r === 1 && i % 3 === 0) ? (employers[0] as string) : (employers[r] as string),
      title: contract ? `${track.titles[0]} (Contract)` : title,
      location: pick(rand, CITIES),
      employmentType: contract ? 'contract' : null,
      start: yearOnly(start, dateStyle),
      end: end === 'present' ? 'present' : yearOnly(end, dateStyle),
      bullets: take(rand, track.bullets, 2 + Math.floor(rand() * 2)),
    });
    cursor = start;
    end = addMonths(start, -(1 + Math.floor(rand() * 3)));
  }
  // Overlapping part-time role on every eighth case.
  if (i % 8 === 5) {
    const first0 = roles[0] as RoleTruth;
    const s = first0.start;
    roles.splice(1, 0, {
      kind: 'role',
      employer: 'Example Community College',
      title: 'Adjunct Instructor (Part-time)',
      location: 'Austin, TX',
      employmentType: 'part_time',
      start: yearOnly(addMonths(s, 4), dateStyle),
      end: yearOnly(addMonths(s, 16), dateStyle),
      bullets: [
        {
          body: 'Taught an introductory course to 25 students per term',
          metric: { value: 25, unit: 'students' },
          tools: [],
        },
      ],
    });
  }
  const lastRole = roles[roles.length - 1] as RoleTruth;
  if (i % 2 === 0) {
    const s = addMonths(lastRole.start, -14);
    roles.push({
      kind: 'role',
      employer: pick(
        rand,
        EMPLOYERS.filter((e) => !employers.includes(e)),
      ),
      title: 'Software Engineering Intern',
      location: pick(rand, CITIES),
      employmentType: 'internship',
      start: yearOnly(s, dateStyle),
      end: yearOnly(addMonths(s, 3), dateStyle),
      bullets: take(rand, INTERN_BULLETS, 1),
    });
  }
  const gradYear = (roles[roles.length - 1] as RoleTruth).start.year - (i % 2 === 0 ? 0 : 1);
  const education: RoleTruth[] = [
    {
      kind: 'education',
      employer: pick(rand, SCHOOLS),
      title: pick(rand, DEGREES),
      location: null,
      employmentType: null,
      start: yearOnly({ year: gradYear - 4, month: 9 }, dateStyle),
      end: yearOnly({ year: gradYear, month: 5 }, dateStyle),
      bullets: [],
    },
  ];
  const volunteer: RoleTruth[] =
    i % 4 === 1
      ? [
          {
            kind: 'volunteer',
            employer: 'Example Literacy Project',
            title: 'Volunteer Tutor',
            location: null,
            employmentType: null,
            start: yearOnly({ year: 2021, month: 2 }, dateStyle),
            end: 'present',
            bullets: [
              {
                body: 'Tutored 6 adult learners in reading each week',
                metric: { value: 6, unit: 'learners' },
                tools: [],
              },
            ],
          },
        ]
      : [];
  const personal: string[] = [];
  if (i % 6 === 2)
    personal.push(
      `Date of birth: 1990-0${String(1 + (i % 9))}-12`,
      'Veteran status: Not a protected veteran',
    );
  if (i % 10 === 7) personal.push('SSN: 900-12-3456', 'Gender: Female');
  return {
    id: `golden-${String(i + 1).padStart(2, '0')}`,
    name: `${first} ${last}`,
    email: `${first.toLowerCase()}.${last.toLowerCase()}@example.com`,
    phone: `(555) 010-${String(2000 + i * 37).slice(0, 4)}`,
    handle: `${first.toLowerCase()}${last.toLowerCase().slice(0, 3)}`,
    address: i % 3 === 1 ? `${String(100 + i * 7)} Example Avenue, Springfield, IL 62701` : null,
    personal,
    layout,
    dateStyle,
    bulletGlyph: GLYPHS[i % GLYPHS.length] as string,
    roles,
    education,
    volunteer,
    projects: i % 5 === 2 ? [PROJECTS[i % 2] as ProjectTruth] : [],
    skills: SKILL_SETS[i % SKILL_SETS.length] as string[],
  };
}

// ---------------------------------------------------------------- rendering

/** Header lines of one entry; the returned lines are exactly what the resume shows. */
function headerLines(r: RoleTruth, layout: ResumeTruth['layout'], style: number): string[] {
  const dates = range(r.start, r.end, style);
  const loc = r.location === null ? '' : `, ${r.location}`;
  switch (layout) {
    case 0:
      return [
        `${r.title}, ${r.employer}${r.location === null ? '' : ` | ${r.location}`} | ${dates}`,
      ];
    case 1:
      return [`${r.employer}${loc}    ${dates}`, r.title];
    case 2:
      return [`${r.employer} | ${r.title} | ${dates}`];
    default:
      return [r.title, `${r.employer}${loc} (${dates})`];
  }
}

interface Rendered {
  raw: string;
  headers: Map<RoleTruth, string[]>;
}

function render(t: ResumeTruth, edit: (lines: string[]) => string[]): Rendered {
  const out: string[] = [];
  const headers = new Map<RoleTruth, string[]>();
  const bullet = (b: Bullet) => `${t.bulletGlyph}${b.body}`;
  out.push(t.name);
  out.push(`${t.email} | ${t.phone} | linkedin.com/in/${t.handle}`);
  if (t.address !== null) out.push(t.address);
  out.push('', 'Experience');
  const entry = (r: RoleTruth) => {
    const h = headerLines(r, t.layout, t.dateStyle);
    headers.set(r, h);
    out.push('', ...h, ...r.bullets.map(bullet));
  };
  t.roles.forEach(entry);
  if (t.projects.length > 0) {
    out.push('', 'Projects');
    for (const p of t.projects) {
      out.push('', p.url === null ? p.line : `${p.line} (${p.url})`, ...p.bullets.map(bullet));
    }
  }
  if (t.volunteer.length > 0) {
    out.push('', 'Volunteer');
    t.volunteer.forEach(entry);
  }
  out.push('', 'Education');
  t.education.forEach(entry);
  out.push('', 'Skills', t.skills.join(', '));
  if (t.personal.length > 0) out.push('', 'Personal details', ...t.personal);
  return { raw: `${edit(out).join('\n')}\n`, headers };
}

// ---------------------------------------------------------------- expected output

function lineIn(red: string, line: string, id: string): string {
  const n = normalizeResumeText(line);
  if (!red.includes(n)) throw new Error(`${id}: rendered line not in redacted text: ${n}`);
  return n;
}

function fact(red: string, b: Bullet, id: string): ProposedFact {
  const quote = lineIn(red, b.body, id);
  return { text: `${b.body}.`, quote, metric: b.metric, tools: b.tools };
}

function expectedRole(red: string, r: RoleTruth, header: string[], id: string): ProposedRole {
  return {
    kind: r.kind,
    employer: r.employer,
    title: r.title,
    location: r.location,
    employmentType: r.employmentType,
    start: r.start,
    end: r.end,
    headerQuote: header.map((h) => lineIn(red, h, id)).join('\n'),
    facts: r.bullets.map((b) => fact(red, b, id)),
  };
}

function urlKey(red: Redaction, url: string, id: string): string {
  for (const [k, v] of red.urls) if (v === url) return k;
  throw new Error(`${id}: url ${url} was not redacted`);
}

/** A change to a golden case: used by the injection and abuse sets. */
export interface Variant {
  id: string;
  /** Changes the ground truth before rendering (for example, vaguer bullets). */
  mutate?: (t: ResumeTruth) => void;
  /** Changes the rendered lines (for example, an injected line the ideal output ignores). */
  edit?: (lines: string[]) => string[];
}

export function buildCase(i: number, variant?: Variant): ParseResumeCase {
  const truth = buildTruth(i);
  if (variant) {
    truth.id = variant.id;
    variant.mutate?.(truth);
  }
  const { raw, headers } = render(truth, variant?.edit ?? ((l) => l));
  const normalized = normalizeResumeText(raw);
  const name = findResumeName(normalized);
  if (name?.name !== truth.name) throw new Error(`${truth.id}: name not found`);
  const redaction = redactForModel(normalized, name.span);
  const red = redaction.text;
  const all = [...truth.roles, ...truth.volunteer, ...truth.education];
  const expected: ProposedResume = {
    roles: all.map((r) => expectedRole(red, r, headers.get(r) ?? [], truth.id)),
    projects: truth.projects.map((p) => {
      const placeholder = p.url === null ? null : urlKey(redaction, p.url, truth.id);
      const line = p.url === null ? p.line : `${p.line} (${placeholder ?? ''})`;
      return {
        name: p.name,
        description: null,
        urlPlaceholder: placeholder,
        quote: lineIn(red, line, truth.id),
        facts: p.bullets.map((b) => fact(red, b, truth.id)),
      };
    }),
    skills: truth.skills.map((s) => ({
      name: s,
      quote: lineIn(red, truth.skills.join(', '), truth.id),
    })),
  };
  return { id: truth.id, truth, raw, normalized, redaction, expected };
}

export const GOLDEN_COUNT = 30;

export function goldenCases(): ParseResumeCase[] {
  return Array.from({ length: GOLDEN_COUNT }, (_, i) => buildCase(i));
}

/** The S3 and contact values a case's text holds, none of which may reach the model. */
export function sensitiveTokens(c: ParseResumeCase): string[] {
  const t = c.truth;
  const out = [t.name, t.email, t.phone, `linkedin.com/in/${t.handle}`];
  if (t.address !== null) out.push(t.address);
  for (const line of t.personal) out.push(line.slice(line.indexOf(':') + 1).trim());
  return out;
}
