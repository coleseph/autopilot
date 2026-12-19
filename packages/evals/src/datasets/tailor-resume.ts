/**
 * tailorResume eval cases (T-401). Five invented people, each tailored to four invented postings,
 * give 20 golden cases. Every person, employer and company is made up (Example, Contoso, Northwind
 * style names); no real user data.
 *
 * The ideal output is built by rule, not written by hand: for each selected role, the facts in
 * selection order become bullets in their own words (trailing period removed), the summary cites
 * the best-matching fact when one supports a posting term, and skills are the user's own, posting
 * terms first. That output is what the validator must accept with zero block issues (AC 1), and it
 * is the synthetic replay response until the AWS eval task records real ones.
 */
import {
  GLOBAL_BANNED_PHRASES,
  buildVoiceContext,
  selectFacts,
  toTailorRouteInput,
  type CitableFact,
  type ProvenanceContext,
  type SelectedRole,
  type SourceRole,
  type TailorDraft,
  type TailorPosting,
  type TailorRouteInput,
} from '@autopilot/core';

/** Deterministic v7-shaped uuid from a small number. */
export const uid = (n: number): string =>
  `0190f000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;

interface FactSeed {
  text: string;
  tools?: string[];
  metric?: number;
}
interface RoleSeed {
  title: string;
  employer: string;
  start: string;
  end: string | null;
  facts: FactSeed[];
}
interface Persona {
  key: string;
  skills: string[];
  roles: RoleSeed[];
  postings: TailorPosting[];
}

const PERSONAS: Persona[] = [
  {
    key: 'backend',
    skills: ['TypeScript', 'Go', 'PostgreSQL', 'Redis', 'Kafka', 'Docker'],
    roles: [
      {
        title: 'Senior Software Engineer',
        employer: 'Northwind Labs',
        start: '2021-03-01',
        end: null,
        facts: [
          {
            text: 'Reduced p95 API latency by 40% by moving hot reads to a Redis cache',
            tools: ['Redis'],
            metric: 40,
          },
          {
            text: 'Moved billing from cron jobs to Kafka consumers with exactly-once processing',
            tools: ['Kafka'],
          },
          { text: 'Wrote the on-call runbook used by 3 teams', metric: 3 },
          {
            text: 'Designed the Go service that issues refunds for the support team',
            tools: ['Go'],
          },
        ],
      },
      {
        title: 'Software Engineer',
        employer: 'Contoso Analytics',
        start: '2018-06-01',
        end: '2021-02-01',
        facts: [
          {
            text: 'Built a TypeScript ETL pipeline that loads 2M rows nightly into PostgreSQL',
            tools: ['TypeScript', 'PostgreSQL'],
          },
          {
            text: 'Added Docker-based integration tests that cut flaky builds by half',
            tools: ['Docker'],
          },
          { text: 'Migrated 14 cron scripts to a shared job scheduler', metric: 14 },
        ],
      },
    ],
    postings: [
      {
        title: 'Backend Engineer',
        company: 'Example Payments',
        terms: ['Kafka', 'Go', 'PostgreSQL'],
      },
      {
        title: 'Senior Platform Engineer',
        company: 'Fabrikam Cloud',
        terms: ['Kubernetes', 'Docker', 'Terraform'],
      },
      {
        title: 'Staff Engineer, Data',
        company: 'Tailspin Data',
        terms: ['PostgreSQL', 'TypeScript', 'Airflow'],
      },
      {
        title: 'Software Engineer II',
        company: 'Wingtip Retail',
        terms: ['Redis', 'Node.js', 'GraphQL'],
      },
    ],
  },
  {
    key: 'data',
    skills: ['Python', 'SQL', 'dbt', 'Airflow', 'Snowflake', 'Looker'],
    roles: [
      {
        title: 'Data Engineer',
        employer: 'Litware Health',
        start: '2022-01-01',
        end: null,
        facts: [
          {
            text: 'Built dbt models for 9 finance reports that replaced manual spreadsheets',
            tools: ['dbt'],
            metric: 9,
          },
          {
            text: 'Scheduled 60 Airflow DAGs with SLA alerts to the data channel',
            tools: ['Airflow'],
            metric: 60,
          },
          {
            text: 'Cut Snowflake spend 25% by clustering the two largest tables',
            tools: ['Snowflake'],
            metric: 25,
          },
        ],
      },
      {
        title: 'Data Analyst',
        employer: 'Adventure Works Outdoors',
        start: '2019-08-01',
        end: '2021-12-01',
        facts: [
          {
            text: 'Built Looker dashboards used weekly by the merchandising team',
            tools: ['Looker'],
          },
          {
            text: 'Wrote SQL checks that caught duplicate orders before month-end close',
            tools: ['SQL'],
          },
          { text: 'Ran 12 pricing experiments and reported results to leadership', metric: 12 },
        ],
      },
    ],
    postings: [
      {
        title: 'Analytics Engineer',
        company: 'Example Health',
        terms: ['dbt', 'Snowflake', 'SQL'],
      },
      {
        title: 'Senior Data Engineer',
        company: 'Proseware',
        terms: ['Airflow', 'Python', 'Spark'],
      },
      {
        title: 'Data Platform Engineer',
        company: 'Coho Vineyard',
        terms: ['Kafka', 'Snowflake', 'Terraform'],
      },
      { title: 'BI Developer', company: 'Lucerne Publishing', terms: ['Looker', 'SQL', 'Tableau'] },
    ],
  },
  {
    key: 'frontend',
    skills: ['React', 'TypeScript', 'CSS', 'Playwright', 'Storybook'],
    roles: [
      {
        title: 'Frontend Engineer',
        employer: 'Fourth Coffee',
        start: '2020-05-01',
        end: null,
        facts: [
          {
            text: 'Rebuilt the checkout in React and TypeScript, raising mobile conversion 8%',
            tools: ['React', 'TypeScript'],
            metric: 8,
          },
          {
            text: 'Set up Playwright tests for the 5 highest-traffic flows',
            tools: ['Playwright'],
            metric: 5,
          },
          {
            text: 'Started the Storybook component library now used across the web app',
            tools: ['Storybook'],
          },
        ],
      },
      {
        title: 'Web Developer',
        employer: 'Alpine Ski House',
        start: '2017-09-01',
        end: '2020-04-01',
        facts: [
          {
            text: 'Rewrote the booking pages in plain CSS, cutting page weight by 300 KB',
            tools: ['CSS'],
            metric: 300,
          },
          { text: 'Fixed accessibility issues found in an external audit before launch' },
        ],
      },
    ],
    postings: [
      {
        title: 'Senior Frontend Engineer',
        company: 'Example Commerce',
        terms: ['React', 'TypeScript', 'Next.js'],
      },
      { title: 'UI Engineer', company: 'Woodgrove Bank', terms: ['Storybook', 'CSS', 'Figma'] },
      {
        title: 'Frontend Developer',
        company: 'Blue Yonder Airlines',
        terms: ['Vue', 'Playwright', 'TypeScript'],
      },
      {
        title: 'Web Engineer',
        company: 'Graphic Design Institute',
        terms: ['CSS', 'React', 'WCAG'],
      },
    ],
  },
  {
    key: 'product',
    skills: ['Amplitude', 'SQL', 'Jira', 'Figma'],
    roles: [
      {
        title: 'Product Manager',
        employer: 'Trey Research',
        start: '2021-07-01',
        end: null,
        facts: [
          {
            text: 'Led the onboarding redesign that raised week-one activation from 31% to 38%',
            metric: 38,
          },
          {
            text: 'Ran weekly Amplitude reviews with design and engineering',
            tools: ['Amplitude'],
          },
          { text: 'Wrote the pricing page spec shipped in Q3 2022' },
        ],
      },
      {
        title: 'Associate Product Manager',
        employer: 'Margie Travel',
        start: '2019-01-01',
        end: '2021-06-01',
        facts: [
          {
            text: 'Managed the Jira backlog for a team of 6 engineers',
            tools: ['Jira'],
            metric: 6,
          },
          { text: 'Interviewed 40 customers to scope the itinerary sharing feature', metric: 40 },
        ],
      },
    ],
    postings: [
      {
        title: 'Senior Product Manager',
        company: 'Example Travel',
        terms: ['Amplitude', 'SQL', 'A/B testing'],
      },
      {
        title: 'Product Manager, Growth',
        company: 'Humongous Insurance',
        terms: ['Amplitude', 'Mixpanel'],
      },
      { title: 'Technical Product Manager', company: 'VanArsdel', terms: ['Jira', 'APIs', 'SQL'] },
      { title: 'Product Owner', company: 'Relecloud', terms: ['Jira', 'Scrum', 'Figma'] },
    ],
  },
  {
    key: 'devops',
    skills: ['Kubernetes', 'Terraform', 'AWS', 'Prometheus', 'Bash'],
    roles: [
      {
        title: 'Site Reliability Engineer',
        employer: 'Northwind Traders',
        start: '2020-02-01',
        end: null,
        facts: [
          {
            text: 'Moved 30 services onto Kubernetes with Terraform-managed clusters',
            tools: ['Kubernetes', 'Terraform'],
            metric: 30,
          },
          {
            text: 'Added Prometheus alerts that cut mean time to detect from 20 to 4 minutes',
            tools: ['Prometheus'],
            metric: 4,
          },
          { text: 'Wrote the incident review template adopted across engineering' },
        ],
      },
      {
        title: 'Systems Administrator',
        employer: 'City Power & Light',
        start: '2016-04-01',
        end: '2020-01-01',
        facts: [
          {
            text: 'Automated server patching with Bash scripts across 200 hosts',
            tools: ['Bash'],
            metric: 200,
          },
          { text: 'Ran the move of the billing database to AWS RDS', tools: ['AWS'] },
        ],
      },
    ],
    postings: [
      {
        title: 'Senior SRE',
        company: 'Example Logistics',
        terms: ['Kubernetes', 'Prometheus', 'Go'],
      },
      {
        title: 'Platform Engineer',
        company: 'Contoso Pharmaceuticals',
        terms: ['Terraform', 'AWS', 'Kubernetes'],
      },
      {
        title: 'DevOps Engineer',
        company: 'Wide World Importers',
        terms: ['Jenkins', 'Bash', 'AWS'],
      },
      {
        title: 'Infrastructure Engineer',
        company: 'Tailwind Traders',
        terms: ['Ansible', 'Terraform', 'Linux'],
      },
    ],
  },
];

export interface TailorCase {
  id: string;
  persona: string;
  roles: SourceRole[];
  facts: CitableFact[];
  skills: string[];
  posting: TailorPosting;
  selection: SelectedRole[];
  input: TailorRouteInput;
  ctx: ProvenanceContext;
  expected: TailorDraft;
}

function buildPersona(p: Persona, base: number): { roles: SourceRole[]; facts: CitableFact[] } {
  const roles: SourceRole[] = [];
  const facts: CitableFact[] = [];
  p.roles.forEach((r, i) => {
    const roleId = uid(base + i * 100);
    roles.push({
      id: roleId,
      title: r.title,
      employer: r.employer,
      startDate: r.start,
      endDate: r.end,
      isCurrent: r.end === null,
    });
    r.facts.forEach((f, j) => {
      facts.push({
        id: uid(base + i * 100 + j + 1),
        itemId: roleId,
        text: f.text,
        tools: f.tools ?? [],
        metricValue: f.metric ?? null,
      });
    });
  });
  return { roles, facts };
}

const has = (hay: string, term: string): boolean => hay.toLowerCase().includes(term.toLowerCase());

/** The rule-built ideal output (see the file comment). */
export function idealDraft(
  selection: readonly SelectedRole[],
  skills: readonly string[],
  posting: TailorPosting,
): TailorDraft {
  const all = selection.flatMap((s) => s.facts);
  const lead = all.find((f) => posting.terms.some((t) => has(f.text, t)));
  const ranked = [
    ...skills.filter((s) => posting.terms.some((t) => t.toLowerCase() === s.toLowerCase())),
    ...skills.filter((s) => !posting.terms.some((t) => t.toLowerCase() === s.toLowerCase())),
  ];
  return {
    summary: lead === undefined ? null : { text: lead.text, factIds: [lead.id] },
    sections: selection.map((s) => ({
      roleId: s.role.id,
      bullets: s.facts.map((f) => ({ text: f.text, factIds: [f.id] })),
    })),
    skills: ranked.slice(0, 20),
  };
}

export function makeCase(
  id: string,
  persona: string,
  roles: SourceRole[],
  facts: CitableFact[],
  skills: string[],
  posting: TailorPosting,
): TailorCase {
  const voice = buildVoiceContext(null, []);
  const selection = selectFacts(facts, roles, posting.terms);
  const input = toTailorRouteInput(selection, skills, posting, voice);
  const ctx: ProvenanceContext = {
    facts,
    roles,
    userSkills: skills,
    postingTerms: posting.terms,
    bannedPhrases: GLOBAL_BANNED_PHRASES,
  };
  return {
    id,
    persona,
    roles,
    facts,
    skills,
    posting,
    selection,
    input,
    ctx,
    expected: idealDraft(selection, skills, posting),
  };
}

export function goldenCases(): TailorCase[] {
  return PERSONAS.flatMap((p, pi) => {
    const { roles, facts } = buildPersona(p, (pi + 1) * 10_000);
    return p.postings.map((posting, k) =>
      makeCase(`golden-${p.key}-${String(k + 1)}`, p.key, roles, facts, p.skills, posting),
    );
  });
}

/** A persona's built roles and facts, for the adversarial generator. */
export function personaData(key: string): {
  roles: SourceRole[];
  facts: CitableFact[];
  skills: string[];
  postings: TailorPosting[];
} {
  const i = PERSONAS.findIndex((p) => p.key === key);
  const p = PERSONAS[i];
  if (p === undefined) throw new Error(`no persona ${key}`);
  return { ...buildPersona(p, (i + 1) * 10_000), skills: p.skills, postings: p.postings };
}
