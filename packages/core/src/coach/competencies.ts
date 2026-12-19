/**
 * Interview competencies (T-601 design §4.1). A fixed, closed list: interview packs tag questions
 * with these, stories declare up to three, and posting requirements map to them through a
 * deterministic keyword table. No model decides a competency for a question.
 */
export const COMPETENCIES = [
  'ownership',
  'collaboration',
  'conflict',
  'ambiguity',
  'prioritization',
  'failure',
  'leadership',
  'influence',
  'communication',
  'customer_focus',
  'technical_depth',
  'learning',
  'motivation',
] as const;
export type Competency = (typeof COMPETENCIES)[number];

export const isCompetency = (s: string): s is Competency =>
  (COMPETENCIES as readonly string[]).includes(s);

/** Lowercase keyword stems per competency. A requirement names a competency when a word starts with a stem. */
const KEYWORDS: Readonly<Record<Competency, readonly string[]>> = {
  ownership: ['own', 'accountab', 'end-to-end', 'autonom', 'self-direct', 'self-start', 'on-call'],
  collaboration: ['collaborat', 'cross-functional', 'partner', 'teamwork', 'stakeholder'],
  conflict: ['conflict', 'disagree', 'negotiat'],
  ambiguity: ['ambigu', 'fast-paced', 'startup', 'uncertain', 'zero-to-one', 'greenfield'],
  prioritization: ['prioriti', 'roadmap', 'deadline', 'trade-off', 'tradeoff', 'scope'],
  failure: ['incident', 'postmortem', 'post-mortem', 'resilien', 'recover'],
  leadership: ['lead', 'mentor', 'manag', 'coach', 'hiring', 'direct report'],
  influence: ['influenc', 'persua', 'advoca', 'alignment', 'buy-in', 'executive'],
  communication: ['communicat', 'writ', 'present', 'document', 'storytell', 'verbal'],
  customer_focus: ['customer', 'client', 'user research', 'user-centered', 'empathy', 'support'],
  technical_depth: [
    'architect',
    'design',
    'debug',
    'performance',
    'scal',
    'distributed',
    'algorithm',
    'system',
    'security',
    'infrastructure',
  ],
  learning: ['learn', 'curio', 'growth', 'adapt', 'new technolog'],
  motivation: ['passion', 'mission', 'impact', 'drive'],
};

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}+#-]+/u)
    .filter((w) => w !== '');
}

/** Competencies a text names, in COMPETENCIES order. Multi-word stems match as a phrase. */
export function competenciesOf(text: string): Competency[] {
  const ws = words(text);
  const joined = ` ${ws.join(' ')}`;
  return COMPETENCIES.filter((c) =>
    KEYWORDS[c].some((stem) =>
      stem.includes(' ') ? joined.includes(` ${stem}`) : ws.some((w) => w.startsWith(stem)),
    ),
  );
}

/**
 * The posting's competencies, most named first (ties in COMPETENCIES order). Requirement weight is
 * its importance (default 0.5) and doubles when required.
 */
export function postingCompetencies(
  requirements: readonly {
    readonly text: string;
    readonly importance: number | null;
    readonly required: boolean;
  }[],
): Competency[] {
  const weight = new Map<Competency, number>();
  for (const r of requirements) {
    const w = (r.importance ?? 0.5) * (r.required ? 2 : 1);
    for (const c of competenciesOf(r.text)) weight.set(c, (weight.get(c) ?? 0) + w);
  }
  return COMPETENCIES.filter((c) => weight.has(c)).sort(
    (a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0),
  );
}
