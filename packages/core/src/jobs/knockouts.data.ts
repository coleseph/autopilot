/**
 * High-precision knockout detector patterns (T-306 section 5.3). Each pattern names a hard
 * requirement in language postings actually use. They add recall next to the model; the model
 * cannot remove a hit. Keep every pattern narrow: a false hit zeroes a user's match.
 */
export type KnockoutKind =
  'citizenship' | 'clearance' | 'licence' | 'on_site' | 'no_sponsorship' | 'other';

export interface DetectorRule {
  readonly id: string;
  readonly kind: KnockoutKind;
  readonly pattern: RegExp;
  readonly detail?: string;
}

const r = (id: string, kind: KnockoutKind, pattern: RegExp, detail?: string): DetectorRule =>
  detail === undefined ? { id, kind, pattern } : { id, kind, pattern, detail };

export const DETECTOR_RULES: readonly DetectorRule[] = [
  // citizenship
  r(
    'cit-us-required',
    'citizenship',
    /\bU\.?S\.?\s+citizen(ship)?\s+(is\s+)?(required|mandatory|only)\b/i,
    'US citizenship',
  ),
  r(
    'cit-must-be',
    'citizenship',
    /\bmust\s+be\s+(a\s+)?(U\.?S\.?|United States)\s+(citizen|person)\b/i,
    'US citizen',
  ),
  r(
    'cit-citizens-only',
    'citizenship',
    /\bopen\s+to\s+U\.?S\.?\s+citizens\s+only\b|\bU\.?S\.?\s+citizens\s+only\b/i,
    'US citizens only',
  ),
  r(
    'cit-us-person',
    'citizenship',
    /\b(ITAR|EAR)\b[^.\n]{0,80}\b(U\.?S\.?\s+person|citizen|permanent resident)/i,
    'US person (ITAR/EAR)',
  ),
  r(
    'cit-us-person-2',
    'citizenship',
    /\bmust\s+(qualify\s+as|be)\s+a\s+["“]?U\.?S\.?\s+person["”]?/i,
    'US person',
  ),
  r(
    'cit-citizenship-required',
    'citizenship',
    /\bcitizenship\s+(is\s+)?required\b/i,
    'citizenship',
  ),
  r(
    'cit-citizen-or-lpr',
    'citizenship',
    /\bcitizen\s+or\s+(lawful\s+)?permanent\s+resident\b[^.\n]{0,40}\b(required|only)\b|\b(required|must)[^.\n]{0,40}\bU\.?S\.?\s+citizen\s+or\s+(lawful\s+)?permanent\s+resident\b/i,
    'citizen or permanent resident',
  ),
  r(
    'cit-must-hold',
    'citizenship',
    /\b(must|required to|need to)\s+(hold|have|possess|be)\s+(a\s+)?(U\.?S\.?|United States)\s+(citizen(ship)?|national)/i,
    'US citizenship',
  ),
  r(
    'cit-restricted',
    'citizenship',
    /\b(restricted|limited|open|available)\s+(only\s+)?to\s+(U\.?S\.?|United States)\s+(citizens?|nationals?|persons?)\b/i,
    'US citizens',
  ),
  r(
    'cit-only',
    'citizenship',
    /\bonly\s+(U\.?S\.?|United States)\s+(citizens|nationals|persons)\b/i,
    'US citizens',
  ),
  r(
    'cit-only-consider',
    'citizenship',
    /\bonly\s+(consider|accept|hire)\w*\s+(candidates|applicants|individuals)\s+who\s+are\s+(U\.?S\.?|United States)\s+(citizens|nationals|persons)/i,
    'US citizens',
  ),
  r(
    'cit-eligibility',
    'citizenship',
    /\beligibility(\s+requirement)?s?\s*:\s*(U\.?S\.?|United States)\s+citizenship/i,
    'US citizenship',
  ),
  // clearance
  r('clr-ts-sci', 'clearance', /\bTS\s*\/\s*SCI\b/i, 'TS/SCI'),
  r(
    'clr-active',
    'clearance',
    /\b(active|current|valid)\s+(U\.?S\.?\s+)?(government\s+)?(secret|top[- ]secret|TS|DoD)\s+(security\s+)?clearance\b/i,
    'active clearance',
  ),
  r(
    'clr-must-hold',
    'clearance',
    /\b(must|required to|need to)\s+(have|hold|possess|obtain|maintain)\s+(an?\s+)?(active\s+)?(secret|top[- ]secret|TS(\/SCI)?|public trust|security)\s+(level\s+)?clearance\b/i,
    'clearance',
  ),
  r(
    'clr-required',
    'clearance',
    /\b(secret|top[- ]secret|TS|security|public trust)\s+clearance\s+(is\s+)?(required|mandatory)\b/i,
    'clearance',
  ),
  r(
    'clr-poly',
    'clearance',
    /\b(full[- ]scope|counter[- ]?intelligence)\s+polygraph\b/i,
    'polygraph',
  ),
  r(
    'clr-eligible',
    'clearance',
    /\bable\s+to\s+obtain\s+and\s+maintain\s+(an?\s+)?(U\.?S\.?\s+)?(government\s+)?(security\s+)?clearance\b/i,
    'clearance',
  ),
  r(
    'clr-public-trust',
    'clearance',
    /\bpublic\s+trust\s+(clearance|position|background)\b[^.\n]{0,30}\b(required|must)\b|\b(must|required)[^.\n]{0,40}\bpublic\s+trust\b/i,
    'public trust',
  ),
  r(
    'clr-eligible-for',
    'clearance',
    /\b(must\s+be\s+)?eligible\s+(for|to\s+obtain)\s+(an?\s+)?(active\s+)?(U\.?S\.?\s+)?(secret|top[- ]secret|TS(\/SCI)?|public trust)\b(\s+(security\s+)?clearance)?/i,
    'clearance',
  ),
  r(
    'clr-ability',
    'clearance',
    /\b(ability|able)\s+to\s+obtain\s+(an?\s+)?(active\s+)?(public trust|secret|top[- ]secret|TS(\/SCI)?)\b[^.\n]{0,30}\b(is\s+)?(required|mandatory)\b/i,
    'clearance',
  ),
  // licence
  r(
    'lic-must-licensed',
    'licence',
    /\bmust\s+(be|hold)\s+(a\s+)?(currently\s+)?(licensed|licenced|an?\s+active\s+licen[cs]e)\b/i,
    'licence',
  ),
  r(
    'lic-required',
    'licence',
    /\b(RN|LPN|CPA|PE|CDL|FINRA|Series\s*(7|63|65|66|24))\s+(licen[cs]e|licen[cs]ure|certification|registration)?\s*(is\s+)?(required|mandatory)\b/i,
    'licence',
  ),
  r(
    'lic-state',
    'licence',
    /\b(active|current|valid|unrestricted)\s+(state\s+)?(RN|nursing|CPA|PE|professional engineer(ing)?|medical|CDL|commercial driver['’]?s)\b[^.\n]{0,30}\blicen[cs]e\b/i,
    'licence',
  ),
  r('lic-must-licensed-as', 'licence', /\bmust\s+be\s+licen[cs]ed\s+(as|in|to)\b/i, 'licence'),
  r('lic-valid-cdl', 'licence', /\b(valid|active|current)\s+CDL\b/i, 'licence'),
  r(
    'lic-bar',
    'licence',
    /\b(admitted|licensed)\s+to\s+practice\s+law\b|\bbar\s+admission\s+(is\s+)?required\b/i,
    'bar admission',
  ),
  r(
    'lic-series',
    'licence',
    /\b(must\s+(hold|have|obtain|pass))[^.\n]{0,40}\bSeries\s*(7|63|65|66|24|79)\b/i,
    'FINRA series',
  ),
  // no sponsorship
  r(
    'spn-no',
    'no_sponsorship',
    /\b(will|does|do|can)\s*not\s+(provide\s+|offer\s+)?(visa\s+)?sponsor(ship)?\b|\bunable\s+to\s+(provide\s+)?(visa\s+)?sponsor(ship)?\b/i,
    'no sponsorship',
  ),
  r(
    'spn-without',
    'no_sponsorship',
    /\bwithout\s+(the\s+need\s+for\s+)?(current\s+or\s+future\s+)?(visa\s+)?sponsorship\b/i,
    'no sponsorship',
  ),
  r(
    'spn-no-visa',
    'no_sponsorship',
    /\bno\s+(visa\s+)?sponsorship\b(?!\s+(is\s+)?(needed|required)\s*(for|to)\s+(you|the candidate))/i,
    'no sponsorship',
  ),
  r(
    'spn-not-able',
    'no_sponsorship',
    /\b(not\s+(currently\s+)?(able|eligible)\s+to\s+(provide\s+|offer\s+)?(\w+\s+)?sponsor|cannot\s+sponsor|isn['’]t\s+able\s+to\s+sponsor)/i,
    'no sponsorship',
  ),
  r(
    'spn-unavailable',
    'no_sponsorship',
    /\bsponsorship\s+(is\s+)?(not\s+available|unavailable)\b/i,
    'no sponsorship',
  ),
  r(
    'spn-not-require',
    'no_sponsorship',
    /\bdo(es)?\s+not\s+require\s+(current\s+or\s+future\s+)?(visa\s+)?sponsorship\b(?=[^.\n]{0,40}\b(candidate|applicant)s?\s+must\b)|\b(must|should)\s+not\s+require\s+(now\s+or\s+in\s+the\s+future\s+)?(visa\s+)?sponsorship\b/i,
    'no sponsorship',
  ),
  // on-site
  r(
    'ons-days',
    'on_site',
    /\b([1-5]|one|two|three|four|five)\s+days?\s+(a|per|each)\s+week\s+(in|at|from)\s+(the\s+|our\s+)?(office|HQ|headquarters|on-?site)\b/i,
  ),
  r(
    'ons-days-2',
    'on_site',
    /\b(in|at)\s+(the\s+|our\s+)?office\s+([1-5]|one|two|three|four|five)\s+days?\s+(a|per|each)\s+week\b/i,
  ),
  r(
    'ons-must',
    'on_site',
    /\b(this\s+(role|position|job)\s+(is|requires)\s+(fully\s+)?on-?site|must\s+(work|be)\s+on-?site|on-?site\s+(presence|attendance)\s+(is\s+)?required|required\s+to\s+(work|be)\s+(on-?site|in\s+(the|our)\s+office))\b/i,
  ),
  r(
    'ons-fully',
    'on_site',
    /\b(fully|100%)\s+on-?site\b|\b5\s+days\s+(a|per)\s+week\s+on-?site\b/i,
  ),
  r(
    'ons-not-remote',
    'on_site',
    /\b(this|the)\s+(role|position|job)\s+(is\s+)?(not|isn['’]t)\s+(a\s+)?remote\b/i,
  ),
  r(
    'ons-office-days',
    'on_site',
    /\b(report|work|be)\s+(in|to|at)\s+(the|our)\s+([A-Za-z.]+\s+){0,3}office\b[^.\n]{0,40}\b(every\s+day|daily|(\w+\s+)?days?\s+(a|per|each)\s+week)\b/i,
  ),
  r('ons-attendance', 'on_site', /\bon-?site\s+attendance\s+(is\s+)?required\b/i),
  r('ons-relocate', 'on_site', /\bmust\s+(be\s+willing\s+to\s+)?relocate\s+to\b[^.\n]{0,40}/i),
];

/** "preferred" language near a hit turns a required knockout into an optional one. */
export const OPTIONAL_CUES =
  /\b(preferred|a plus|nice to have|bonus|desirable|ideal(ly)?|not required|is not required|optional|helpful|welcome)\b/i;
