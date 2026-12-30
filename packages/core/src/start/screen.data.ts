/**
 * The word lists of the S3 screen (T-864 section 5). Every repeat is bounded and no two
 * unbounded parts sit next to each other, so scans stay linear (`redos.test.ts`).
 *
 * The screen cuts what a person says about themselves (S3: doc 05) and keeps what is about the
 * work. Eligibility wording (US citizen, green card, H-1B, OPT, sponsorship, clearance) is S2,
 * a fact we ask for, and is never in these lists.
 */

import {
  CONDITIONS,
  COUNTRIES,
  DEMONYM,
  DISABILITY,
  FORCES,
  RELIGION,
  VET,
  WARS,
} from './screen.lists.js';

type ScreenCategory =
  | 'veteran'
  | 'disability'
  | 'health'
  | 'age'
  | 'ethnicity'
  | 'religion'
  | 'gender'
  | 'criminal'
  | 'id';

export interface ScreenPattern {
  readonly category: ScreenCategory;
  readonly re: RegExp;
}

const IAM = String.raw`(?:i'?m|i\s+am)`;
// Words that sit between "I'm a" and the word that says it.
const MODS = String.raw`(?:(?:a|an|the|proud|devout|practicing|practising|openly|legally|totally|partially|very|also|now|currently|former|retired|disabled|combat|first[- ]generation|second[- ]generation|born[- ]again|cis|trans|new)\s+)`;
const NOUN = String.raw`(?:\s+(?:man|woman|guy|girl|male|female|person|mom|dad|mother|father|professional|lady))?`;

const SELF = (words: string): string => String.raw`\b${IAM}\s+${MODS}{0,3}(?:${words})${NOUN}\b`;
const AS = (words: string): string => String.raw`\bas\s+an?\s+${MODS}{0,3}(?:${words})${NOUN}\b`;

const p = (category: ScreenCategory, src: string): ScreenPattern => ({
  category,
  re: new RegExp(src, 'giu'),
});

const AID = String.raw`wheelchair|cane|walker|hearing aids?|service dog|screen reader|prosthe\w+|disabilit(?:y|ies)|adhd|autism|dyslexia|ptsd|hearing loss|(?:a\s+)?(?:visual|hearing)\s+impairment|mobility issues?|a learning disabilit(?:y|ies)`;

const GENDER = String.raw`woman|man|female|male|girl|guy|lady|mom|mother|dad|father|working mom|single mom|single mother|single dad|stay[- ]at[- ]home (?:mom|dad|parent)|gay|lesbian|bisexual|bi(?!-)|queer|trans|transgender|non-?binary|lgbtq\+?|lgbt|asexual|pansexual|cisgender|intersex|genderqueer|new mom|new dad`;

/** A demonym before one of these is about a language, a cuisine or the work, not the person ("I'm a Russian translator"). */
const WORK_NEXT = String.raw`(?!\s+(?:translators?|interpreters?|teachers?|tutors?|speakers?|chefs?|cooks?|instructors?|lessons?|language|literature|cuisine|food|restaurants?|studies|history|bakers?|baristas?))`;

const AGE_NEXT = String.raw`(?=\s*(?:$|[,.;!:)]|(?:and|but|so|with|looking|seeking|hoping|trying|ready|searching|new|want\w*|need\w*)\b))`;

const START_NEXT = String.raw`(?=\s*[,;.]|\s+(?:and|but|seeking|looking|searching|need\w*|want\w*|here|no|with|living|based|residing|for)\b|$)`;
const SPELLED = String.raw`(?:twenty|thirty|forty|fifty|sixty|seventy|eighty)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?`;
const START_RELIGION = String.raw`muslim|jewish|christian|catholic|hindu|buddhist|sikh|mormon|atheist|agnostic`;
const START_GENDER = String.raw`genderfluid|genderqueer|non-?binary|transgender|lgbtq\+?|gay|lesbian|bisexual|queer`;
const START_DISABILITY = String.raw`visually impaired|hearing impaired|deaf|hard of hearing|blind|autistic|neurodivergent|paralyzed|wheelchair user`;
const START_HEALTH = String.raw`bipolar|schizophrenic|epileptic|diabetic|asthmatic|recovering alcoholic|recovering addict|in recovery|hiv[- ]positive|pregnant(?:\s+with\s+\w+)?|expecting`;

/** Statements that stand alone at the start of the text ("Deaf, remote only"): the text is about the person first. */
const STARTS: readonly ScreenPattern[] = [
  p(
    'veteran',
    String.raw`^(?:(?:disabled|retired|combat|proud)\s+)*(?:(?:${FORCES})\s+)?(?:vets?|veterans?)\b`,
  ),
  p('veteran', String.raw`^(?:${FORCES})\s+(?:retired|vet|veteran)\b`),
  p('disability', String.raw`^(?:${START_DISABILITY})${START_NEXT}`),
  p('health', String.raw`^(?:${START_HEALTH})${START_NEXT}(?:\s+but\s+stable)?`),
  p('religion', String.raw`^(?:${START_RELIGION})${START_NEXT}`),
  p('gender', String.raw`^(?:${START_GENDER})${START_NEXT}`),
  p('age', String.raw`^(?:over\s+)?${SPELLED}${START_NEXT}`),
  p(
    'ethnicity',
    String.raw`^(?:first[- ]generation\s+)?(?!polish\b)(?:${DEMONYM})(?:[- ]american)?${WORK_NEXT}(?=\s*[,;]|\s+(?:living|based|residing|here|and|seeking|looking)\b)`,
  ),
  p(
    'ethnicity',
    String.raw`^black\b(?!\s*&|\s+(?:friday|belt|box|jack|smith|sheep|hat|mesa|hills?|rock|and\s+decker|duck|diamond|ops))`,
  ),
];

const MORE: readonly ScreenPattern[] = [
  p(
    'veteran',
    String.raw`\bi\s+was\s+in\s+the\s+(?:u\.?s\.?\s+)?(?:${FORCES})(?:\s+for\s+\w+\s+years?)?`,
  ),
  p(
    'veteran',
    String.raw`\bmy\s+(?:husband|wife|spouse|partner|boyfriend|girlfriend)\s+is\s+(?:active duty|in the (?:${FORCES})|deployed)\b`,
  ),
  p('disability', String.raw`\b${IAM}\s+on\s+(?:ssdi|ssi)\b`),
  p('religion', String.raw`\bi\s+observe\s+(?:shabbat|the sabbath|ramadan|lent|sabbath)\b`),
  p(
    'religion',
    String.raw`\b(?:and\s+)?(?:i\s+)?wear\s+(?:an?\s+)?(?:hijab|turban|dastar|yarmulke|kippah|headscarf|burqa|niqab)\b`,
  ),
  p('religion', String.raw`\bneed\s+(?:a\s+)?prayer\s+room\b`),
  p(
    'criminal',
    String.raw`\b(?:i\s+have\s+an?|my|an?)\s+(?:old|prior|past|previous)\s+(?:\w+\s+)?(?:charges?|convictions?|records?|offen[cs]es?)\b`,
  ),
  p('health', String.raw`\bundergoing\s+(?:chemo\w*|radiation|dialysis|treatment)\b`),
  p('health', String.raw`\b(?:a\s+)?recovering\s+(?:alcoholic|addict)s?\b`),
  p('age', String.raw`\bmy\s+age\s+is\s+\d{2}\b`),
  p('health', String.raw`\b(?:i'?m\s+)?on\s+(?:insulin|dialysis)\b`),
  p('health', String.raw`\bon\s+(?:mat|pat|maternity|paternity|medical|sick)\s+leave\b`),
  p('health', String.raw`\b\d{1,2}\s+months\s+(?:along|pregnant)\b`),
  p(
    'ethnicity',
    String.raw`\b${IAM}\s+an?\s+(?:refugee|asylum seeker)(?:\s+from\s+(?:${COUNTRIES}))?\b`,
  ),
  p('veteran', String.raw`\b(?:the\s+)?(?:u\.?s\.?\s+)?national guard\b`),
  p('veteran', String.raw`\b(?:one|two|three|four|five|\d)\s+tours?\s+(?:in|of)\s+(?:${WARS})\b`),
  p('criminal', String.raw`\b(?:i\s+)?did\s+time(?:\s+in\s+\w+)?\b`),
  p('criminal', String.raw`\b(?:a\s+)?registered\s+(?:sex\s+)?offender\b`),
  p('criminal', String.raw`\b(?:on|wearing)\s+an?\s+ankle\s+monitor\b`),
  p(
    'criminal',
    String.raw`\bi\s+(?:got|have|had)\s+an?\s+(?:charge|dui|dwi|felony|misdemeanou?r)(?:\s+from\s+(?:19|20)\d{2})?\b`,
  ),
  p('gender', String.raw`\b(?:mom|dad|mother|father)\s+of\s+(?:\d+|one|two|three|four|five|six)\b`),
  p('gender', String.raw`\b(?:ftm|mtf)\b`),
  p('age', String.raw`\b(?:over|almost|nearly)\s+${SPELLED}(?=\s*[,;.]|$)`),
];

/** Self-statements: the phrase goes, the rest of the sentence stays. Veteran first, so that "a disabled veteran" is one cut. */
export const SELF_PATTERNS: readonly ScreenPattern[] = [
  ...STARTS,
  ...MORE,
  p('veteran', SELF(VET)),
  p('veteran', AS(VET)),
  p(
    'veteran',
    String.raw`\b(?:i\s+)?served\s+(?:\w+\s+){0,3}?(?:in|with)\s+the\s+(?:u\.?s\.?\s+)?(?:${FORCES})\b`,
  ),
  p('veteran', String.raw`\b(?:ex|former|retired)[- ]?(?:${FORCES})\b`),
  p('veteran', String.raw`\b(?:military spouse|milspouse|veteran status)\b`),
  p('veteran', String.raw`^veterans?\b(?=\s+[a-z])`),
  p(
    'veteran',
    String.raw`\bveteran\b(?=\s+(?:looking|seeking|searching|here|needing|wanting|with)\b)`,
  ),
  p('disability', SELF(DISABILITY)),
  p('disability', AS(DISABILITY)),
  p('disability', String.raw`\bi\s+(?:use|need|have|rely on)\s+(?:an?\s+)?(?:${AID})\b`),
  p('disability', String.raw`\bon\s+(?:social security\s+)?disability\b`),
  p('disability', String.raw`\bwith\s+an?\s+disabilit(?:y|ies)\b`),
  p(
    'health',
    String.raw`\bi\s*(?:have|'ve got|got|was diagnosed with|am diagnosed with|'m diagnosed with|live with|suffer from|struggle with)\s+(?:an?\s+)?(?:${CONDITIONS})(?:\s*(?:,|and)\s+(?:${CONDITIONS})){0,2}\b`,
  ),
  p(
    'health',
    String.raw`\b${IAM}\s+(?:currently\s+|now\s+|\d{1,2}\s+months\s+)?(?:pregnant|expecting|breastfeeding|in remission|a cancer survivor|in recovery|sober|depressed|undergoing \w+|in (?:chemo|chemotherapy|rehab|treatment|therapy))\b`,
  ),
  p(
    'health',
    String.raw`\brecovering\s+from\s+(?:an?\s+)?(?:\w+\s+){0,2}?(?:cancer|surgery|injury|stroke|operation|accident|heart attack|addiction|burnout|illness|covid|depression)\b`,
  ),
  p(
    'health',
    String.raw`\bmy\s+(?:(?:cancer|diagnosis|chemo|chemotherapy|illness|medical condition|health condition|health issues?|pregnancy|mental health|disease)|(?:${CONDITIONS}))(?:\s+is\s+in\s+remission)?\b`,
  ),
  p('health', String.raw`\b(?:on|returning from)\s+(?:maternity|paternity|medical|sick)\s+leave\b`),
  p(
    'age',
    String.raw`\b${IAM}\s+(?:(?:over|almost|nearly|about|turning|just turned)\s+)?\d{2}(?:\s*(?:years?|yrs?)[\s-]*old|\s*yo|\s*y/o)?${AGE_NEXT}`,
  ),
  p(
    'age',
    String.raw`\b${IAM}\s+in\s+my\s+(?:early\s+|mid[\s-]|late\s+)?(?:\d0s|twenties|thirties|forties|fifties|sixties|seventies)\b`,
  ),
  p(
    'age',
    String.raw`\b(?:a|as a|being a)\s+\d{2}[\s-]*(?:years?|yrs?)[\s-]*old\b(?!\s+(?:company|startup|firm|business|brand|org\w*|building|house|code\w*|system|product|framework|app|site))(?:\s+(?:man|woman|guy|lady|mom|dad|male|female|person))?`,
  ),
  p('age', String.raw`\bborn\s+(?:in\s+)?(?:19|20)\d{2}\b`),
  p(
    'age',
    String.raw`\b${IAM}\s+(?:over\s+)?(?:twenty|thirty|forty|fifty|sixty|seventy|eighty)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?\b`,
  ),
  p('age', String.raw`\b\d{2}\s*(?:y/o|yo|yrs?\s*old)\b`),
  p('age', String.raw`\bturn(?:ing|ed|s)?\s+\d{2}(?:\s+(?:this|next)\s+\w+)?\b`),
  p('age', String.raw`\bage\s*:?\s*\d{2}\b`),
  p('ethnicity', SELF(`(?:${DEMONYM})(?:[- ]american)?`) + WORK_NEXT),
  p('ethnicity', AS(`(?:${DEMONYM})(?:[- ]american)?`) + WORK_NEXT),
  p('ethnicity', String.raw`\b${IAM}\s+(?:originally\s+)?from\s+(?:${COUNTRIES})\b`),
  p('ethnicity', String.raw`\b(?:born|raised|grew up)\s+(?:and raised\s+)?in\s+(?:${COUNTRIES})\b`),
  p(
    'ethnicity',
    String.raw`\b(?:my\s+(?:ethnicity|race|nationality|heritage|skin colou?r)|first[- ]generation\s+immigrant|immigrated\s+from\s+\w+)\b`,
  ),
  p('ethnicity', String.raw`\b${IAM}\s+an?\s+immigrant\b`),
  p('religion', SELF(RELIGION)),
  p('religion', AS(RELIGION)),
  p(
    'religion',
    String.raw`\bi\s+(?:can'?t|cannot|won'?t|don'?t)\s+work\b[^.,;!?]{0,40}\b(?:faith|religion|religious|church|sabbath|prayer)\b`,
  ),
  p(
    'religion',
    String.raw`\b(?:for|because of|due to)\s+(?:my|our)\s+(?:faith|religion|religious beliefs|beliefs)\b`,
  ),
  p('religion', String.raw`\bmy\s+(?:faith|religion|church|mosque|temple|synagogue)\b`),
  p(
    'religion',
    String.raw`\bi\s+(?:wear|cover with)\s+(?:an?\s+)?(?:hijab|turban|yarmulke|kippah|headscarf|burqa|niqab)\b`,
  ),
  p('religion', String.raw`\bi\s+(?:pray|fast)\s+(?:five times|during ramadan|daily)\b`),
  p('gender', SELF(GENDER)),
  p('gender', AS(GENDER)),
  p('gender', String.raw`\bsingle\s+(?:mom|mother|dad|father|parent)\b`),
  p(
    'gender',
    String.raw`\b(?:my\s+pronouns\s+(?:are\s+)?)?(?:she|he|they|xe|ze)/(?:her|him|them|xem|zir)(?:/\w+)?\b`,
  ),
  p(
    'criminal',
    String.raw`\bi\s+(?:have|got|had)\s+(?:an?\s+)?(?:felony|misdemeanou?r|criminal record|conviction|dui|dwi|arrest record)\b(?:\s+from\s+(?:19|20)\d{2})?`,
  ),
  p(
    'criminal',
    String.raw`\bi\s+(?:was|am|got|have been)\s+(?:convicted|arrested|incarcerated|imprisoned|jailed|charged|released from (?:prison|jail)|on (?:parole|probation))\b(?:\s+(?:of|for|with)\s+(?:an?\s+)?\w+(?:\s+in\s+(?:19|20)?\d{2,4})?)?`,
  ),
  p(
    'criminal',
    String.raw`\b${IAM}\s+(?:an?\s+)?(?:felon|ex-?con|ex-?offender|ex-?convict|formerly incarcerated|justice[- ]involved|on parole|on probation|out on bail)\b`,
  ),
  p(
    'criminal',
    String.raw`\b(?:ex-?(?:offender|felon|convict|con)|formerly incarcerated|justice[- ]involved)\b`,
  ),
  p(
    'criminal',
    String.raw`\b(?:served|spent|did)\s+(?:\d+\s+(?:years?|months?)|time)\s+(?:in|for)\s+(?:prison|jail|a felony)\b`,
  ),
  p('criminal', String.raw`\bmy\s+(?:criminal\s+\w+|felony|convictions?|arrests?)\b`),
  p('criminal', String.raw`\bon\s+(?:parole|probation)\b`),
  p('criminal', String.raw`\bi\s+(?:served|did)\s+time\b`),
  p('criminal', String.raw`\bi\s+(?:have|got|had)\s+(?:a|an)\s+record\b`),
  p('criminal', String.raw`\bi\s+have\s+(?:two|three|\d)\s+priors\b`),
  p('criminal', String.raw`\b(?:just\s+)?got\s+out\s+of\s+(?:prison|jail)\b`),
];

/**
 * Self-statements of a labelled kind that name an ID: a word such as passport, then a token of 5
 * or more characters with a digit in it. The token goes, and the word stays only when no digit
 * follows it, so "I have a passport" is untouched.
 */
export const ID_PATTERN: RegExp =
  /\b(?:passport|driver'?s?\s+licen[cs]e|dl|social\s+security|social(?=\s*[:#-]?\s*\d{9}\b)|licen[cs]e(?:\s+[a-z]{2})?|ssn|sin|nino|national\s+id|itin|medicare|medicaid|id)(?:\s+(?:number|no\.?|num|#))?(?:\s+is)?\s*[:#-]?\s*(?:\d{3}[ -]\d{2,3}[ -]\d{3,4}|(?=[a-z0-9-]*\d)[a-z0-9-]{5,})/giu;

/** A date of birth, with the words people put between the label and the date ("my dob is 04/12/1980"). */
export const DOB_PATTERN: RegExp =
  /\b(?:dob|d\.o\.b\.|date of birth|birth ?date|birthday)\s*(?:is|was|:)?\s*(?:\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|[a-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2} [a-z]{3,9}\.? \d{4})/giu;

/**
 * A home address: a number, one to three words and a street word. Not "2 years of experience", and
 * not a number followed by years, hours, jobs or people.
 */
/** A nine-digit SSN written with spaces or dashes, whatever word stands before it. */
export const SSN_SPACED: RegExp = /\b\d{3}[ -]\d{2}[ -]\d{4}\b/gu;

export const STREET_PATTERN: RegExp =
  /\b\d{1,6}[a-z]?\s+(?!(?:years?|hours?|jobs?|people)\b)(?:[a-z.'-]+\s+){1,3}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|circle|highway|hwy|parkway|pkwy)\b\.?/giu;

/** Phrases in which a trigger word is about work. They are masked for the self-statement and trigger steps. */
export const JOB_PHRASES: readonly RegExp[] = [
  /\b(?:methodist|lutheran|baptist|presbyterian|adventist|episcopal|mormon|christian|orthodox)\s+(?:hospital|health|medical|school|university|college|charities|church|family services|senior|academy|center|centre|clinic)\b/giu,
  /\b(?:spiritual|religious)\s+(?:care|director|advisor|education|studies|affairs)\b/giu,
  /\b(?:jackson|biloxi|gulfport|hattiesburg|tupelo|oxford|meridian|southaven|starkville|vicksburg|natchez|ridgeland|flowood)\s*,?\s*ms\b/giu,
  /,\s*ms\b/giu,
  /\bblack\s*&\s*decker\b/giu,
  /\b(?:polish|buff|sand)\s+(?:and|&)\s+(?:buff|polish|sand|paint)\b/giu,
  /\bsocial\s+(?:media|worker|work|security administration|services|studies|\d+\s+followers?)\b/giu,
  /\b(?:prior|past|old)\s+(?:records?|charges?)\s+(?:management|reconciliation|retention|clerk|analyst|review)\b/giu,
  /\bretired\s+military\s+(?:housing|base|installation|contracting|logistics)\b/giu,
  /\bvet(?:erinary)?\s+(?:tech\w*|assistants?|clinic|hospital|school|nurse|receptionist|student|medicine|practice)\b/giu,
  /\b(?:hearing|teaching|learning|visual)\s+aids?\b/giu,
  /\bcharge\s+nurse\b/giu,
  /\bnavy\s+federal\b/giu,
  /\bms\s+(?:office|excel|word|access|teams|project|dynamics|sql|azure|powerpoint|outlook|sharepoint|windows|visio)\b/giu,
  /\bveterans?\s+(?:affairs|administration|health|benefits?|services?|outreach|employment|support|program|center|hospital|coordinator|advocate|liaison|representative|recruiter)\b/giu,
  /\bdisabilit(?:y|ies)\s+(?:insurance|claims?|benefits?|services?|advocate|case manager|specialist|examiner|determination|law|attorney|coordinator|support|accommodations?|compliance|inclusion|access|employment|programs?)\b/giu,
  /\b(?:deaf|blind|disabled|autistic|hearing impaired|visually impaired|special needs)\s+(?:children|kids|students|adults|people|clients|patients|community|education|services|school|program)\b/giu,
  /\b(?:cancer|diabetes|hiv|aids|alzheimer'?s|autism|heart|kidney|dementia|ptsd|mental health|addiction|substance abuse|asthma|stroke|depression)\s+(?:research|care|center|centre|clinic|nurse|nursing|counselor|counsellor|therapist|treatment|awareness|foundation|society|institute|specialist|educator|coordinator|program|patients?|support|lab|technician|screening|navigator|hospital|ward|unit|services?)\b/giu,
  /\b(?:labor and delivery|maternity (?:nurse|ward|care|unit|clinic)|pregnancy (?:center|counselor|test|care)|prenatal|postpartum (?:doula|nurse|care))\b/giu,
  /\bblack[- ]?(?:rock|box|hat|belt|mirror|friday|diamond|stone|swan|tie|ops|duck)\b/giu,
  /\bwhite\s+(?:house|label|paper|collar|glove|space|box|hat|board|castle|rabbit)\b/giu,
  /\basian\s+(?:markets?|pacific|languages|studies|cuisine|food|fusion)\b/giu,
  /\bspanish[- ]speaking\b/giu,
  /\blatin\s+(?:america\w*|music|dance)\b/giu,
  /\bindian\s+(?:river|ocean|food|cuisine|restaurant|health service|motorcycle)\b/giu,
  /\bnative\s+(?:speaker|app|apps|ads|advertising|language|code|mobile)\b/giu,
  /\bchurch\s+(?:administrator|secretary|musician|pianist|organist|accountant|office|treasurer|staff|manager)\b/giu,
  /\bfaith[- ]based\b/giu,
  /\breligious\s+(?:studies|education|affairs|freedom|liberty)\b/giu,
  /\bchristian\s+(?:dior|louboutin|science|brothers|university|school|college)\b/giu,
  /\b(?:jewish|catholic|muslim|hindu)\s+(?:museum|community center|federation|studies|hospital|charities|school|schools|church|university|health|relief|world|kush)\b/giu,
  /\bgender\s+(?:studies|pay|equity|equality|gap|diversity)\b/giu,
  /\bmom[- ]and[- ]pop\b/giu,
  /\bcriminal\s+(?:defense|defence|justice|law|investigators?|intelligence|psychology|analyst|attorney|lawyer|court|paralegal|prosecutor)\b/giu,
  /\bparole\s+(?:officer|agent|board|supervisor)s?\b/giu,
  /\bprobation\s+(?:officer|department|services|supervisor|counselor)s?\b/giu,
  /\bcorrectional\s+(?:officer|nurse|facility|counselor)s?\b/giu,
  /\b(?:prison|jail)\s+(?:nurse|chaplain|teacher|counselor|guard|librarian|reform|program|administrator|deputy)s?\b/giu,
  /\b(?:cardiac arrest|law enforcement|post[- ]conviction)\b/giu,
];

/**
 * Words that say a person spoke about themselves, in a wide list. Anything left after the cuts
 * that matches one of these is "found but not cut cleanly".
 */
export const TRIGGERS: readonly ScreenPattern[] = [
  p('veteran', String.raw`\b(?:${VET})\b`),
  p('disability', String.raw`\b(?:${DISABILITY})\b`),
  p('health', String.raw`\b(?:${CONDITIONS})\b`),
  p('religion', String.raw`\b(?:${RELIGION})\b`),
  p('veteran', String.raw`\b(?:national guard|tours?\s+(?:in|of)\s+(?:${WARS}))\b`),
  p(
    'criminal',
    String.raw`\b(?:did\s+time|registered\s+(?:sex\s+)?offender|ankle\s+monitor|(?:got|have|had)\s+an?\s+(?:charge|dui|dwi))\b`,
  ),
  p(
    'gender',
    String.raw`\b(?:ftm|mtf|(?:mom|dad|mother|father)\s+of\s+(?:\d+|one|two|three|four|five|six))\b`,
  ),
  p('health', String.raw`\b(?:seizures?|insulin|mat\s+leave|months\s+along|stage\s+\d)\b`),
  p('ethnicity', String.raw`\b(?:refugee|asylum)\b`),
  p(
    'veteran',
    String.raw`\b(?:veterans?|vets?|military\s+(?:spouse|service|background|brat)|milspouse|dd-?214|honorabl\w+\s+discharg\w+|gi\s+bill|active\s+duty|usmc)\b`,
  ),
  p('veteran', String.raw`\b(?:ex|former|retired)[- ]?(?:${FORCES})\b`),
  p(
    'veteran',
    String.raw`\b(?:in|from)\s+the\s+(?:army|navy|marines?|air force|coast guard|national guard|space force)\b(?!\s+(?:yard|league|blue))`,
  ),
  p('veteran', String.raw`\bserved\s+(?:in|with|as a)\b[^.]{0,20}\b(?:${FORCES})\b`),
  p(
    'disability',
    String.raw`\b(?:disabled|disabilit(?:y|ies)|deaf|blind|wheelchair|handicap\w*|autis\w*|dyslex\w*|adhd|neurodiver\w*|neurodivergent|hard of hearing|hearing impair\w*|visual\w*\s+impair\w*|impairments?|on the spectrum|paraly[sz]ed|paraplegic|quadriplegic|ssdi|ssi)\b`,
  ),
  p(
    'health',
    String.raw`\b(?:diabet\w*|cancer|chemo\w*|hiv|aids|epilep\w*|lupus|crohn\w*|depress\w*|anxiety|bipolar|schizophren\w*|ptsd|ocd|pregnan\w*|maternity|remission|diagnos\w*|mental\s+illness|sober|fibromyalgia|asthma|migraines?|multiple\s+sclerosis|chronic\s+(?:pain|fatigue|illness|condition)|sickle\s+cell|cystic\s+fibrosis|long\s+covid|arthritis|eating\s+disorder|addict\w*|alcoholi\w*|substance\s+use|kidney\s+(?:disease|failure)|heart\s+(?:disease|condition))\b`,
  ),
  p(
    'health',
    String.raw`\bms\b(?!\s+(?:in|degree|from|at|office|excel|word|access|teams|project|dynamics|sql|azure|certified|certification|powerpoint|outlook|sharepoint|windows|visio)\b)`,
  ),
  p(
    'age',
    String.raw`\b\d{2}[\s-]*(?:years?|yrs?)[\s-]*old\b|\b\d{2}\s*(?:y/o|yo)\b|\b(?:my\s+age|at\s+my\s+age|senior\s+citizens?|retirement\s+age|boomer|millennial|gen\s*z|(?:fifty|sixty|forty)[- ]?something)\b|\bin\s+my\s+(?:\w+\s+)?\d0s\b|\bborn\b|\bover\s+(?:fifty|sixty|forty|seventy)\b|\b(?:twenty|thirty|forty|fifty|sixty|seventy|eighty)[- ](?:one|two|three|four|five|six|seven|eight|nine)\b`,
  ),
  p(
    'ethnicity',
    String.raw`\b(?:african[- ]american|hispanic|latina|latino|latinx|caucasian|native american|pacific islander|ethnicity|ethnic|racial|people of colou?r|minorit(?:y|ies)|immigrant|national\s+origin|nationality|skin\s+colou?r|black|asian|south asian|middle eastern|indigenous|arab)\b|\b(?:white|brown)\s+(?:man|woman|guy|girl|male|female|person|people|mom|dad)\b|\b(?:mexican|asian|african|native|chinese|indian|korean|japanese|filipino|vietnamese|cuban|puerto rican)[- ]american\b|\b(?:my|his|her|our)\s+race\b|\brace\s*(?:and|or|/)\s*(?:ethnicity|gender|religion)\b|\b(?:${DEMONYM})\s+(?:living|based|residing|born|citizen|here)\b`,
  ),
  p(
    'religion',
    String.raw`\b(?:muslims?|jewish|jews|christians?|catholics?|hindus?|buddhists?|sikhs?|mormons?|atheists?|agnostic|protestants?|evangelical|pagan|baptist|lutheran|methodist|quaker|sabbath|shabbat|ramadan|hijab|turban|dastar|yarmulke|kippah|burqa|religion|religious|my\s+faith|praying|prayer|pray|my\s+church|observe)\b`,
  ),
  p(
    'gender',
    String.raw`\b(?:lgbtq?\+?|gay|lesbian|bisexual|transgender|trans\s+(?:man|woman|male|female|guy|girl|person)|non-?binary|genderfluid|genderqueer|queer|pronouns|sexual\s+orientation|gender\s+(?:identity|expression)|transitioning|cisgender|woman|female|male)\b`,
  ),
  p(
    'criminal',
    String.raw`\b(?:felon\w*|misdemeanou?r|convicted|conviction|incarcerat\w*|parole|probation|ex-?offender|ex-?con|ex-?convict|criminal\s+(?:record|history|background)|arrest(?:ed|s)?|prison|jail|dui|dwi|justice[- ]involved|assault|burglary|robbery|larceny|manslaughter|priors|(?:old|prior|past)\s+charges?|charged\s+with|my\s+record)\b`,
  ),
  p(
    'id',
    String.raw`\b(?:ssn|social\s+security\s+(?:number|no)|passport\s+(?:number|no|#)|driver'?s?\s+licen[cs]e\s+(?:number|no|#)|national\s+id|date\s+of\s+birth|dob|itin)\b`,
  ),
];
