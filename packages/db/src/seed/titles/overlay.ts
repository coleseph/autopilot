/**
 * Curated modern-title overlay for the launch market (D-14, T-201): titles that
 * O*NET lags on (ML, SRE, product, GTM) with ladders, management titles and aliases.
 */

export interface OverlayTitle {
  readonly title: string;
  readonly familyKey: string;
  /** 'overlay' for a canonical title, 'overlay-alias' for an alternate spelling. */
  readonly source: 'overlay' | 'overlay-alias';
  /** For an alias row, element 0 is the canonical title that search shows instead. */
  readonly synonyms: readonly string[];
}

interface Base {
  readonly family: string;
  readonly title: string;
  readonly aliases?: readonly string[];
  /** Ladder prefixes; defaults to the family ladder. */
  readonly ladder?: readonly string[];
}

const ENG_LADDER = ['Junior', 'Senior', 'Staff', 'Principal', 'Lead'] as const;
const DESIGN_LADDER = ['Junior', 'Senior', 'Staff', 'Principal', 'Lead'] as const;
const PRODUCT_LADDER = ['Associate', 'Senior', 'Staff', 'Principal', 'Group', 'Lead'] as const;
const BUSINESS_LADDER = ['Associate', 'Senior', 'Lead'] as const;
const NO_LADDER: readonly string[] = [];

const LADDERS: Readonly<Record<string, readonly string[]>> = {
  swe: ENG_LADDER,
  ml: ENG_LADDER,
  'data-science': ENG_LADDER,
  'data-eng': ENG_LADDER,
  infra: ENG_LADDER,
  security: ENG_LADDER,
  qa: ENG_LADDER,
  hardware: ENG_LADDER,
  design: DESIGN_LADDER,
  product: PRODUCT_LADDER,
};

const BASES: readonly Base[] = [
  {
    family: 'swe',
    title: 'Software Engineer',
    aliases: ['Software Developer', 'Programmer', 'SWE'],
  },
  { family: 'swe', title: 'Backend Engineer', aliases: ['Backend Developer', 'Server Engineer'] },
  { family: 'swe', title: 'Frontend Engineer', aliases: ['Frontend Developer', 'Web Developer'] },
  { family: 'swe', title: 'Full Stack Engineer', aliases: ['Full Stack Developer'] },
  { family: 'swe', title: 'Mobile Engineer', aliases: ['Mobile Developer'] },
  { family: 'swe', title: 'iOS Engineer', aliases: ['iOS Developer'] },
  { family: 'swe', title: 'Android Engineer', aliases: ['Android Developer'] },
  { family: 'swe', title: 'Platform Engineer' },
  { family: 'swe', title: 'Systems Engineer', aliases: ['Systems Software Engineer'] },
  { family: 'swe', title: 'Embedded Software Engineer' },
  { family: 'swe', title: 'Game Developer', aliases: ['Game Engineer'] },
  { family: 'swe', title: 'Software Architect', ladder: NO_LADDER },
  { family: 'swe', title: 'Solutions Architect', ladder: ['Senior', 'Principal'] },
  { family: 'swe', title: 'Developer Advocate', aliases: ['Developer Relations Engineer'] },
  { family: 'swe', title: 'Forward Deployed Engineer', aliases: ['FDE'] },
  { family: 'ml', title: 'Machine Learning Engineer', aliases: ['ML Engineer', 'MLE'] },
  { family: 'ml', title: 'AI Engineer', aliases: ['Applied AI Engineer', 'LLM Engineer'] },
  { family: 'ml', title: 'Applied Scientist', aliases: ['Applied Research Scientist'] },
  { family: 'ml', title: 'Research Scientist', aliases: ['Machine Learning Research Scientist'] },
  { family: 'ml', title: 'Research Engineer', aliases: ['AI Research Engineer'] },
  { family: 'ml', title: 'Computer Vision Engineer' },
  { family: 'ml', title: 'NLP Engineer', aliases: ['Natural Language Processing Engineer'] },
  { family: 'ml', title: 'MLOps Engineer', aliases: ['Machine Learning Operations Engineer'] },
  { family: 'data-science', title: 'Data Scientist' },
  { family: 'data-science', title: 'Data Analyst', aliases: ['Business Data Analyst'] },
  { family: 'data-science', title: 'Business Intelligence Analyst', aliases: ['BI Analyst'] },
  { family: 'data-science', title: 'Analytics Engineer' },
  { family: 'data-science', title: 'Product Analyst', aliases: ['Product Data Analyst'] },
  { family: 'data-science', title: 'Quantitative Analyst', aliases: ['Quant Analyst'] },
  { family: 'data-eng', title: 'Data Engineer', aliases: ['ETL Developer'] },
  { family: 'data-eng', title: 'Data Platform Engineer' },
  { family: 'data-eng', title: 'Database Administrator', aliases: ['DBA'], ladder: NO_LADDER },
  { family: 'infra', title: 'DevOps Engineer', aliases: ['Dev Ops Engineer'] },
  { family: 'infra', title: 'Site Reliability Engineer', aliases: ['SRE', 'Reliability Engineer'] },
  { family: 'infra', title: 'Cloud Engineer', aliases: ['Cloud Infrastructure Engineer'] },
  { family: 'infra', title: 'Infrastructure Engineer' },
  { family: 'infra', title: 'Network Engineer' },
  { family: 'infra', title: 'Release Engineer', aliases: ['Build Engineer'] },
  { family: 'security', title: 'Security Engineer', aliases: ['Information Security Engineer'] },
  { family: 'security', title: 'Application Security Engineer', aliases: ['AppSec Engineer'] },
  { family: 'security', title: 'Security Analyst', aliases: ['Cybersecurity Analyst'] },
  { family: 'security', title: 'Detection and Response Engineer', aliases: ['Detection Engineer'] },
  { family: 'security', title: 'Penetration Tester', aliases: ['Pentester'], ladder: NO_LADDER },
  { family: 'qa', title: 'QA Engineer', aliases: ['Quality Assurance Engineer', 'Test Engineer'] },
  { family: 'qa', title: 'Software Development Engineer in Test', aliases: ['SDET'] },
  { family: 'qa', title: 'Test Automation Engineer', aliases: ['Automation Engineer'] },
  { family: 'hardware', title: 'Hardware Engineer' },
  { family: 'hardware', title: 'Firmware Engineer', aliases: ['Embedded Engineer'] },
  { family: 'hardware', title: 'Electrical Engineer' },
  { family: 'product', title: 'Product Manager', aliases: ['PM', 'Product Owner'] },
  { family: 'product', title: 'Technical Product Manager' },
  { family: 'product', title: 'Growth Product Manager' },
  { family: 'program', title: 'Program Manager', aliases: ['Technical Program Manager', 'TPM'] },
  { family: 'program', title: 'Project Manager', aliases: ['IT Project Manager'] },
  { family: 'program', title: 'Scrum Master', aliases: ['Agile Coach'], ladder: NO_LADDER },
  { family: 'program', title: 'Chief of Staff', ladder: NO_LADDER },
  { family: 'design', title: 'Product Designer', aliases: ['UX/UI Designer', 'UI Designer'] },
  { family: 'design', title: 'UX Designer', aliases: ['User Experience Designer'] },
  { family: 'design', title: 'UX Researcher', aliases: ['User Researcher'] },
  { family: 'design', title: 'Visual Designer', aliases: ['Graphic Designer'] },
  { family: 'design', title: 'Design Engineer' },
  { family: 'design', title: 'Brand Designer' },
  { family: 'writing', title: 'Technical Writer', aliases: ['Documentation Engineer'] },
  { family: 'writing', title: 'Content Designer', aliases: ['UX Writer'] },
  { family: 'writing', title: 'Content Strategist' },
  { family: 'writing', title: 'Communications Manager', aliases: ['Comms Manager'] },
  {
    family: 'solutions',
    title: 'Solutions Engineer',
    aliases: ['Sales Engineer', 'Pre-Sales Engineer'],
  },
  {
    family: 'solutions',
    title: 'Customer Engineer',
    aliases: ['Technical Account Manager', 'TAM'],
  },
  {
    family: 'solutions',
    title: 'Implementation Engineer',
    aliases: ['Professional Services Engineer'],
  },
  { family: 'sales', title: 'Account Executive', aliases: ['AE', 'Enterprise Account Executive'] },
  { family: 'sales', title: 'Sales Development Representative', aliases: ['SDR'] },
  { family: 'sales', title: 'Business Development Representative', aliases: ['BDR'] },
  { family: 'sales', title: 'Account Manager', aliases: ['Client Partner'] },
  { family: 'sales', title: 'Partnerships Manager', aliases: ['Partner Manager'] },
  {
    family: 'sales',
    title: 'Revenue Operations Manager',
    aliases: ['RevOps Manager', 'Sales Operations Manager'],
  },
  { family: 'support', title: 'Customer Success Manager', aliases: ['CSM'] },
  { family: 'support', title: 'Support Engineer', aliases: ['Technical Support Engineer'] },
  {
    family: 'support',
    title: 'Customer Support Specialist',
    aliases: ['Customer Service Representative'],
  },
  { family: 'support', title: 'Onboarding Specialist' },
  { family: 'marketing', title: 'Product Marketing Manager', aliases: ['PMM'] },
  { family: 'marketing', title: 'Growth Marketing Manager', aliases: ['Growth Marketer'] },
  { family: 'marketing', title: 'Demand Generation Manager', aliases: ['Demand Gen Manager'] },
  { family: 'marketing', title: 'Content Marketing Manager', aliases: ['Content Marketer'] },
  { family: 'marketing', title: 'Marketing Manager' },
  { family: 'marketing', title: 'Lifecycle Marketing Manager', aliases: ['CRM Marketing Manager'] },
  { family: 'marketing', title: 'SEO Manager', aliases: ['SEO Specialist'] },
  { family: 'people', title: 'Technical Recruiter', aliases: ['Engineering Recruiter'] },
  { family: 'people', title: 'Recruiter', aliases: ['Talent Acquisition Specialist'] },
  {
    family: 'people',
    title: 'Recruiting Coordinator',
    aliases: ['Talent Coordinator'],
    ladder: NO_LADDER,
  },
  {
    family: 'people',
    title: 'People Operations Manager',
    aliases: ['HR Business Partner', 'HRBP'],
  },
  {
    family: 'finance-ops',
    title: 'Business Operations Manager',
    aliases: ['Strategy and Operations Manager'],
  },
  { family: 'finance-ops', title: 'Financial Analyst', aliases: ['FP&A Analyst'] },
  { family: 'finance-ops', title: 'Accountant' },
  { family: 'finance-ops', title: 'Operations Analyst', aliases: ['Business Analyst'] },
  { family: 'finance-ops', title: 'Strategy Manager', aliases: ['Corporate Strategy Manager'] },
  {
    family: 'it',
    title: 'IT Support Specialist',
    aliases: ['Help Desk Technician', 'IT Technician'],
  },
  { family: 'it', title: 'Systems Administrator', aliases: ['Sysadmin', 'IT Administrator'] },
  { family: 'it', title: 'Corporate IT Manager', ladder: NO_LADDER },
];

/** Function areas that have a management ladder, with the family they belong to. */
const MANAGEMENT: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['Engineering', 'eng-mgmt', ['Engineering Manager', 'Software Engineering Manager']],
  ['Platform Engineering', 'eng-mgmt', []],
  ['Infrastructure', 'infra', []],
  ['Data', 'data-eng', ['Data Engineering Manager']],
  ['Data Science', 'data-science', ['Data Science Manager']],
  ['Machine Learning', 'ml', ['Machine Learning Manager', 'ML Engineering Manager']],
  ['Security', 'security', ['Security Engineering Manager']],
  ['Product', 'product', []],
  ['Design', 'design', ['Design Manager']],
  ['Program Management', 'program', []],
  ['Customer Success', 'support', []],
  ['Support', 'support', ['Support Manager']],
  ['Sales', 'sales', ['Sales Manager']],
  ['Solutions Engineering', 'solutions', ['Solutions Engineering Manager']],
  ['Marketing', 'marketing', []],
  ['Recruiting', 'people', ['Recruiting Manager']],
  ['People', 'people', []],
  ['Finance', 'finance-ops', ['Finance Manager']],
  ['Operations', 'finance-ops', []],
  ['IT', 'it', ['IT Manager']],
];

const EXEC: ReadonlyArray<readonly [string, string, readonly string[]]> = [
  ['Chief Technology Officer', 'eng-mgmt', ['CTO']],
  ['Chief Product Officer', 'product', ['CPO']],
  ['Chief Data Officer', 'data-science', ['CDO']],
  ['Chief Information Security Officer', 'security', ['CISO']],
  ['Chief Marketing Officer', 'marketing', ['CMO']],
  ['Chief Revenue Officer', 'sales', ['CRO']],
  ['Chief Financial Officer', 'finance-ops', ['CFO']],
  ['Chief Operating Officer', 'finance-ops', ['COO']],
];

/** A title is a management ladder rung when the function is not the title itself. */
function managementTitles(): OverlayTitle[] {
  const out: OverlayTitle[] = [];
  const add = (title: string, familyKey: string, source: OverlayTitle['source'], syn: string[]) =>
    out.push({ title, familyKey, source, synonyms: syn });
  for (const [fn, family, explicit] of MANAGEMENT) {
    const rungs = [
      `${fn} Manager`,
      `Senior ${fn} Manager`,
      `Director of ${fn}`,
      `Senior Director of ${fn}`,
      `VP of ${fn}`,
      `Head of ${fn}`,
    ];
    // "Product Manager" is an IC title and lives in BASES, not here.
    for (const t of rungs) if (t !== 'Product Manager') add(t, family, 'overlay', []);
    for (const t of explicit) add(t, family, 'overlay-alias', [rungs[0] ?? t]);
  }
  for (const [title, family, aliases] of EXEC) {
    add(title, family, 'overlay', [...aliases]);
    for (const a of aliases) add(a, family, 'overlay-alias', [title]);
  }
  return out;
}

function ladderTitles(): OverlayTitle[] {
  const out: OverlayTitle[] = [];
  for (const b of BASES) {
    const aliases = b.aliases ?? [];
    out.push({ title: b.title, familyKey: b.family, source: 'overlay', synonyms: [...aliases] });
    for (const a of aliases) {
      out.push({ title: a, familyKey: b.family, source: 'overlay-alias', synonyms: [b.title] });
    }
    for (const prefix of b.ladder ?? LADDERS[b.family] ?? BUSINESS_LADDER) {
      out.push({
        title: `${prefix} ${b.title}`,
        familyKey: b.family,
        source: 'overlay',
        synonyms: aliases.map((a) => `${prefix} ${a}`),
      });
    }
    // T-854: a student who searches "intern" finds the title; roles with a ladder of their own (architects, DBAs) have none.
    if (b.ladder === undefined) {
      out.push({
        title: `${b.title} Intern`,
        familyKey: b.family,
        source: 'overlay',
        synonyms: aliases.map((a) => `${a} Intern`),
      });
    }
  }
  return out;
}

/** The whole overlay, de-duplicated by (source, lowercased title). */
export function buildOverlay(): OverlayTitle[] {
  const seen = new Set<string>();
  const out: OverlayTitle[] = [];
  for (const t of [...ladderTitles(), ...managementTitles()]) {
    const key = `${t.source}|${t.title.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}
