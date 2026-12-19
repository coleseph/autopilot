import { describe, expect, it } from 'vitest';
import {
  GREETING_TOKEN,
  MAX_BODY_CHARS,
  MAX_CONTACTS_PER_JOB,
  MAX_PROSPECT_JOBS,
  MIN_STRENGTH,
  OPT_OUT_LINE,
  assembleOutreach,
  bucketOf,
  checkOutreachDraft,
  eligibleProspects,
  greetingName,
  rankCandidates,
  toDraftSpec,
  type ContactCandidate,
  type ProspectJobInput,
} from '../index.js';

const now = new Date('2026-12-19T12:00:00Z');
const day = 86_400_000;
const job = (over: Partial<ProspectJobInput> = {}): ProspectJobInput => ({
  jobId: 'job-1',
  companyId: 'co-1',
  companyName: 'Acme',
  companyDomain: 'acme.example',
  title: 'Backend Engineer',
  requirements: ['PostgreSQL'],
  matchStatus: 'scored',
  fit: 95,
  materials: null,
  postedAt: new Date(now.getTime() - 2 * day),
  isOpen: true,
  userIntent: true,
  hasUserContact: false,
  ...over,
});

describe('eligibleProspects (test 4)', () => {
  it('keeps a strong, recent, open job the user has shown intent in', () => {
    const [p] = eligibleProspects([job()], now);
    expect(p?.jobId).toBe('job-1');
    expect(p?.strength).toBeGreaterThanOrEqual(MIN_STRENGTH);
  });

  it('computes strength without the warm path: a borderline job stays out', () => {
    // fit 88 × neutral materials 0.8 = 70.4 at best; one day of age drops it under 70 without a warm path bonus.
    const borderline = job({ fit: 88, postedAt: new Date(now.getTime() - 10 * day) });
    expect(eligibleProspects([borderline], now)).toEqual([]);
    // With a warm path it would clear 70 (fit 88 × 0.8 × 0.9 × 1.15 = 72.9): that is the loop the rule closes.
    expect(eligibleProspects([borderline, job()], now).map((p) => p.jobId)).toEqual(['job-1']);
  });

  it.each([
    ['knocked out', { matchStatus: 'knocked_out' as const }],
    ['filtered', { matchStatus: 'filtered' as const }],
    ['no intent', { userIntent: false }],
    ['closed', { isOpen: false }],
    ['no posting date', { postedAt: null }],
    ['older than 30 days', { postedAt: new Date(now.getTime() - 31 * day) }],
    ['no domain and no user contact', { companyDomain: null }],
    ['weak fit', { fit: 60 }],
  ])('excludes a job that is %s', (_name, over) => {
    expect(eligibleProspects([job(over)], now)).toEqual([]);
  });

  it('allows a company with no domain when the user added their own contact', () => {
    expect(
      eligibleProspects([job({ companyDomain: null, hasUserContact: true })], now),
    ).toHaveLength(1);
  });

  it('keeps at most five jobs, strongest first, with a stable tiebreak', () => {
    const many = Array.from({ length: 8 }, (_, i) => job({ jobId: `j${String(i)}`, fit: 100 - i }));
    const out = eligibleProspects(many, now);
    expect(out).toHaveLength(MAX_PROSPECT_JOBS);
    expect(out.map((p) => p.jobId)).toEqual(['j0', 'j1', 'j2', 'j3', 'j4']);
  });
});

describe('rankCandidates (test 5)', () => {
  const c = (name: string | null, roleTitle: string | null, email: string | null = null) =>
    ({
      name,
      roleTitle,
      email,
      source: 'company_page',
      sourceUrl: null,
    }) satisfies ContactCandidate;

  it('buckets by role against the job function', () => {
    expect(bucketOf('Engineering Manager', 'engineering')).toBe('hiring_manager');
    expect(bucketOf('Head of Platform', 'engineering')).toBe('hiring_manager');
    expect(bucketOf('Senior Software Engineer', 'engineering')).toBe('team_member');
    expect(bucketOf('Technical Recruiter', 'engineering')).toBe('recruiter');
    expect(bucketOf('Talent Partner', 'design')).toBe('recruiter');
    expect(bucketOf('Marketing Director', 'engineering')).toBeNull();
    expect(bucketOf('Chief of Staff', 'engineering')).toBeNull();
    expect(bucketOf(null, 'engineering')).toBeNull();
  });

  it('matches whole words, so "Go" style substrings do not count', () => {
    expect(bucketOf('Designer', 'engineering')).toBeNull();
    expect(bucketOf('Recruitment Coordinator', 'engineering')).toBeNull();
  });

  it('keeps three at most, hiring manager first, role addresses last, drops other', () => {
    const out = rankCandidates('Backend Engineer', [
      c(null, null, 'careers@acme.example'),
      c('Pat', 'Software Engineer'),
      c('Sam', 'Marketing Director'),
      c('Lee', 'Technical Recruiter'),
      c('Kim', 'Director of Engineering'),
    ]);
    expect(out.map((r) => [r.candidate.name, r.bucket])).toEqual([
      ['Kim', 'hiring_manager'],
      ['Lee', 'recruiter'],
      ['Pat', 'team_member'],
    ]);
    expect(out).toHaveLength(MAX_CONTACTS_PER_JOB);
  });

  it('keeps a role address when there is room, as the last choice', () => {
    const out = rankCandidates('Backend Engineer', [
      c(null, null, 'jobs@acme.example'),
      c('Kim', 'Engineering Manager'),
    ]);
    expect(out.map((r) => r.bucket)).toEqual(['hiring_manager', 'role_address']);
  });
});

describe('checkOutreachDraft (test 6)', () => {
  const facts = [
    {
      id: 'f1',
      text: 'Migrated the orders database to PostgreSQL with no downtime for 40 services.',
    },
  ];
  const ctx = ['Acme', 'Backend Engineer'];
  const good = {
    subject: 'Backend Engineer at Acme',
    body: `Hi ${GREETING_TOKEN}, I migrated an orders database to PostgreSQL with no downtime across 40 services. I am keen on the Backend Engineer role at Acme.`,
    factIds: ['f1'],
  };
  const check = (over: Partial<typeof good> = {}, banned: string[] = []) =>
    checkOutreachDraft({ ...good, ...over }, facts, ctx, banned);

  it('accepts a grounded note', () => {
    expect(check()).toEqual([]);
  });

  it('flags a number the facts do not support', () => {
    expect(check({ body: good.body.replace('40', '400') })).toContain('unsupported_number');
  });

  it('flags a named tool or employer the facts do not support', () => {
    expect(check({ body: `${good.body} I also ran Kubernetes at Globex.` })).toContain(
      'unsupported_term',
    );
  });

  it('does not treat sentence starts or contractions as named things', () => {
    expect(check({ body: `${good.body} I'm happy to share more. It was fun.` })).toEqual([]);
  });

  it('cites known facts only, and at least one', () => {
    expect(check({ factIds: [] })).toContain('no_facts_cited');
    expect(check({ factIds: ['f1', 'nope'] })).toContain('unknown_fact');
  });

  it('needs exactly one greeting token and no other template', () => {
    expect(check({ body: good.body.replace(GREETING_TOKEN, 'there') })).toContain('greeting_token');
    expect(check({ body: `${good.body} ${GREETING_TOKEN}` })).toContain('greeting_token');
    expect(check({ subject: `${GREETING_TOKEN} hello` })).toContain('greeting_token');
    expect(check({ body: `${good.body} {{company}}` })).toContain('stray_token');
  });

  it.each([
    'Write me at jane@evil.example please.',
    'See https://evil.example/x for more.',
    'More at www.evil.example today.',
  ])('rejects an address or link in the body: %s', (extra) => {
    expect(check({ body: `${good.body} ${extra}` })).toContain('address_or_link');
  });

  it('rejects banned phrases, empty and too-long drafts', () => {
    expect(check({}, ['keen on'])).toContain('banned_phrase');
    expect(check({ body: '  ' })).toContain('empty');
    expect(check({ body: `${good.body} ${'x'.repeat(MAX_BODY_CHARS)}` })).toContain('too_long');
  });
});

describe('assembleOutreach (test 7)', () => {
  const draft = {
    subject: 'Backend Engineer at Acme',
    body: `Hi ${GREETING_TOKEN},\n\nI moved a database with no downtime.`,
    factIds: ['11111111-1111-4111-8111-111111111111'],
  };
  const sender = { displayName: 'Alex Rivera', fromEmail: 'alex@example.test', city: null };
  const url = 'https://app.example/optout';

  it('fills the greeting with the first name', () => {
    const a = assembleOutreach(draft, { name: 'Jordan Lee', email: 'j@acme.example' }, sender, url);
    expect(a.body.startsWith('Hi Jordan,')).toBe(true);
    expect(a.body).not.toContain(GREETING_TOKEN);
  });

  it('says "Hi there" for a role address or an odd name', () => {
    expect(
      assembleOutreach(draft, { name: null, email: 'jobs@acme.example' }, sender, url).body,
    ).toMatch(/^Hi there,/);
    expect(greetingName('{{x}} Smith')).toBe('there');
    expect(greetingName('A'.repeat(41))).toBe('there');
    expect(greetingName("O'Neil Park")).toBe("O'Neil");
    expect(greetingName('Anne-Marie Roy')).toBe('Anne-Marie');
  });

  it('puts the sign-off, identity line and opt-out line in every draft', () => {
    for (const recipient of [
      { name: 'Jordan', email: 'j@acme.example' },
      { name: null, email: 'jobs@acme.example' },
    ]) {
      const a = assembleOutreach(draft, recipient, sender, url);
      expect(a.body).toContain('Thanks,\nAlex Rivera');
      expect(a.body).toContain('Alex Rivera · alex@example.test');
      expect(a.body.endsWith(OPT_OUT_LINE(url))).toBe(true);
      expect(a.body).toContain('just reply "no thanks"');
    }
  });

  it('adds the city only when given, and keeps sender fields on one line', () => {
    const a = assembleOutreach(
      draft,
      { name: 'J', email: 'j@acme.example' },
      { displayName: 'Alex\nRivera', fromEmail: 'alex@example.test', city: 'Denver' },
      url,
    );
    expect(a.body).toContain('Alex Rivera · alex@example.test · Denver');
  });

  it('refuses an opt-out link that is not https', () => {
    expect(() =>
      assembleOutreach(draft, { name: 'J', email: null }, sender, 'http://app.example/optout'),
    ).toThrow();
  });

  it('builds a mailto email draft, and nothing for a contact without an address', () => {
    const a = assembleOutreach(draft, { name: 'Jordan', email: 'J@Acme.example' }, sender, url);
    const spec = toDraftSpec(a, { name: 'Jordan', email: 'J@Acme.example' }, draft.factIds);
    expect(spec).toMatchObject({ kind: 'email', channel: 'mailto', recipientName: 'Jordan' });
    expect(toDraftSpec(a, { name: 'Jordan', email: null }, draft.factIds)).toBeNull();
  });
});
