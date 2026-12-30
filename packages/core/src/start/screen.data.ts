/**
 * The word lists of the S3 screen (T-864 section 5). Every repeat is bounded and no two
 * unbounded parts sit next to each other, so scans stay linear (`redos.test.ts`).
 *
 * The screen cuts what a person says about themselves (S3: doc 05) and keeps what is about the
 * work. Eligibility wording (US citizen, green card, H-1B, OPT, sponsorship, clearance) is S2,
 * a fact we ask for, and is never in these lists.
 */

export type ScreenCategory =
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

const FORCES = String.raw`army|navy|marines?|marine corps|air force|coast guard|national guard|military|space force|usmc`;
const VET = String.raw`veterans?|vets?|ex-?(?:${FORCES})|military spouse|milspouse|retired military`;

const DISABILITY = String.raw`disabled|deaf|hard of hearing|hearing impaired|blind|visually impaired|autistic|on the spectrum|neurodivergent|neurodiverse|dyslexic|paralyzed|paraplegic|quadriplegic|a wheelchair user|in a wheelchair|living with a disability|disabled worker`;
const CONDITIONS = String.raw`diabetes|cancer|multiple sclerosis|epilepsy|asthma|hiv|aids|lupus|crohn'?s|depression|anxiety|bipolar|schizophrenia|ocd|a mental illness|mental illness|migraines?|chronic (?:pain|fatigue|illness|condition)|a chronic (?:pain|fatigue|illness|condition)|heart (?:disease|condition)|a heart condition|high blood pressure|kidney (?:disease|failure)|sickle cell|cystic fibrosis|long covid|fibromyalgia|arthritis|an eating disorder|addiction|a substance use disorder`;
const AID = String.raw`wheelchair|cane|walker|hearing aids?|service dog|screen reader|prosthe\w+|disabilit(?:y|ies)|adhd|autism|dyslexia|ptsd|hearing loss|mobility issues?|a learning disabilit(?:y|ies)`;

const DEMONYM = String.raw`black|african[- ]american|latina|latino|latinx|hispanic|asian|caucasian|native american|indigenous|pacific islander|south asian|middle eastern|arab|mexican|chinese|indian|korean|japanese|filipino|vietnamese|nigerian|puerto rican|jamaican|haitian|brazilian|cuban|salvadoran|guatemalan|colombian|ethiopian|ghanaian|pakistani|bangladeshi|iranian|iraqi|syrian|egyptian|russian|ukrainian|polish|italian|irish|white(?![- ]?(?:label|board|paper|collar|glove|space|box|hat|list))`;
const COUNTRIES = String.raw`nigeria|mexico|india|china|south korea|korea|japan|the philippines|philippines|vietnam|brazil|colombia|cuba|haiti|jamaica|ethiopia|ghana|kenya|pakistan|bangladesh|iran|iraq|syria|egypt|russia|ukraine|poland|italy|ireland|germany|france|canada|el salvador|guatemala|honduras|peru|venezuela|turkey|israel|lebanon|nepal|sri lanka|taiwan|hong kong|afghanistan|somalia|sudan|cameroon|senegal|the uk|england`;

const RELIGION = String.raw`muslim|jewish|christian|catholic|hindu|buddhist|sikh|mormon|atheist|agnostic|protestant|evangelical|pagan|jehovah'?s witness|seventh[- ]day adventist|baptist|lutheran|methodist|quaker|orthodox|religious|devout|spiritual|a person of faith`;

const GENDER = String.raw`woman|man|female|male|girl|guy|lady|mom|mother|dad|father|working mom|single mom|single mother|single dad|stay[- ]at[- ]home (?:mom|dad|parent)|gay|lesbian|bisexual|bi(?!-)|queer|trans|transgender|non-?binary|lgbtq\+?|lgbt|asexual|pansexual|cisgender|intersex|genderqueer|new mom|new dad`;

const AGE_NEXT = String.raw`(?=\s*(?:$|[,.;!:)]|(?:and|but|so|with|looking|seeking|hoping|trying|ready|searching|new|want\w*|need\w*)\b))`;

/** Self-statements: the phrase goes, the rest of the sentence stays. Veteran first, so that "a disabled veteran" is one cut. */
export const SELF_PATTERNS: readonly ScreenPattern[] = [
  p('veteran', SELF(VET)),
  p('veteran', AS(VET)),
  p(
    'veteran',
    String.raw`\b(?:i\s+)?served\s+(?:\w+\s+){0,3}?(?:in|with)\s+the\s+(?:u\.?s\.?\s+)?(?:${FORCES})\b`,
  ),
  p('veteran', String.raw`\bex-?(?:${FORCES})\b`),
  p('veteran', String.raw`\b(?:military spouse|milspouse|retired military|veteran status)\b`),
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
    String.raw`\bi\s*(?:have|'ve got|got|was diagnosed with|am diagnosed with|'m diagnosed with|live with|suffer from|struggle with)\s+(?:an?\s+)?(?:${CONDITIONS})\b`,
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
    String.raw`\bmy\s+(?:cancer|diagnosis|chemo|chemotherapy|illness|medical condition|health condition|health issues?|pregnancy|mental health|disease|diabetes|depression|anxiety|migraines?)\b`,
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
  p('age', String.raw`\bborn\s+in\s+(?:19|20)\d{2}\b`),
  p('age', String.raw`\bturn(?:ing|ed|s)?\s+\d{2}(?:\s+(?:this|next)\s+\w+)?\b`),
  p('age', String.raw`\bage\s*:?\s*\d{2}\b`),
  p('ethnicity', SELF(`(?:${DEMONYM})(?:[- ]american)?`)),
  p('ethnicity', AS(`(?:${DEMONYM})(?:[- ]american)?`)),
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
];

/**
 * Self-statements of a labelled kind that name an ID: a word such as passport, then a token of 5
 * or more characters with a digit in it. The token goes, and the word stays only when no digit
 * follows it, so "I have a passport" is untouched.
 */
export const ID_PATTERN: RegExp =
  /\b(?:passport|driver'?s?\s+licen[cs]e|social\s+security|ssn|sin|nino|national\s+id|itin|medicare|medicaid|id)(?:\s+(?:number|no\.?|num|#))?(?:\s+is)?\s*[:#-]?\s*(?:\d{3}[ -]\d{2,3}[ -]\d{3,4}|(?=[a-z0-9-]*\d)[a-z0-9-]{5,})/giu;

/** A date of birth, with the words people put between the label and the date ("my dob is 04/12/1980"). */
export const DOB_PATTERN: RegExp =
  /\b(?:dob|d\.o\.b\.|date of birth|birth ?date|birthday)\s*(?:is|was|:)?\s*(?:\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|[a-z]{3,9}\.? \d{1,2},? \d{4}|\d{1,2} [a-z]{3,9}\.? \d{4})/giu;

/**
 * A home address: a number, one to three words and a street word. Not "2 years of experience", and
 * not a number followed by years, hours, jobs or people.
 */
export const STREET_PATTERN: RegExp =
  /\b\d{1,6}[a-z]?\s+(?!(?:years?|hours?|jobs?|people)\b)(?:[a-z.'-]+\s+){1,3}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|circle|highway|hwy|parkway|pkwy)\b\.?/giu;

/** Phrases in which a trigger word is about work. They are masked for the self-statement and trigger steps. */
export const JOB_PHRASES: readonly RegExp[] = [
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
  p(
    'veteran',
    String.raw`\b(?:veterans?|military\s+(?:spouse|service|background|brat)|dd-?214|honorabl\w+\s+discharg\w+|gi\s+bill|active\s+duty)\b`,
  ),
  p(
    'veteran',
    String.raw`\b(?:in|from)\s+the\s+(?:army|navy|marines?|air force|coast guard|national guard|space force)\b(?!\s+(?:yard|league|blue))`,
  ),
  p('veteran', String.raw`\bserved\s+(?:in|with|as a)\b[^.]{0,20}\b(?:${FORCES})\b`),
  p(
    'disability',
    String.raw`\b(?:disabled|disabilit(?:y|ies)|deaf|blind|wheelchair|handicap\w*|autis\w*|dyslex\w*|adhd|neurodiver\w*|neurodivergent)\b`,
  ),
  p(
    'health',
    String.raw`\b(?:diabet\w*|cancer|chemo\w*|hiv|epilep\w*|lupus|crohn\w*|depress\w*|bipolar|schizophren\w*|ptsd|pregnan\w*|maternity|remission|diagnos\w*|mental\s+illness|sober|fibromyalgia)\b`,
  ),
  p(
    'age',
    String.raw`\b\d{2}[\s-]*(?:years?|yrs?)[\s-]*old\b|\b(?:my\s+age|at\s+my\s+age|senior\s+citizens?|retirement\s+age|boomer|millennial|gen\s*z|(?:fifty|sixty|forty)[- ]?something)\b|\bin\s+my\s+(?:\w+\s+)?\d0s\b|\bborn\s+in\b`,
  ),
  p(
    'ethnicity',
    String.raw`\b(?:african[- ]american|hispanic|latina|latino|latinx|caucasian|native american|pacific islander|ethnicity|ethnic|racial|people of colou?r|minorit(?:y|ies)|immigrant|national\s+origin|nationality|skin\s+colou?r)\b|\b(?:black|white|asian|brown)\s+(?:man|woman|guy|girl|male|female|person|people|mom|dad)\b|\b(?:mexican|asian|african|native|chinese|indian|korean|japanese|filipino|vietnamese|cuban|puerto rican)[- ]american\b|\b(?:my|his|her|our)\s+race\b|\brace\s*(?:and|or|/)\s*(?:ethnicity|gender|religion)\b`,
  ),
  p(
    'religion',
    String.raw`\b(?:muslims?|jewish|jews|catholics?|hindus?|buddhists?|sikhs?|mormons?|atheists?|agnostic|sabbath|ramadan|hijab|turban|yarmulke|kippah|burqa|religion|religious|my\s+faith|praying|prayer|pray)\b`,
  ),
  p(
    'gender',
    String.raw`\b(?:lgbtq?\+?|gay|lesbian|bisexual|transgender|trans\s+(?:man|woman|male|female|guy|girl|person)|non-?binary|queer|pronouns|sexual\s+orientation|gender\s+(?:identity|expression)|transitioning|cisgender|woman|female|male)\b`,
  ),
  p(
    'criminal',
    String.raw`\b(?:felon\w*|misdemeanou?r|convicted|conviction|incarcerat\w*|parole|probation|ex-?offender|ex-?con|ex-?convict|criminal\s+(?:record|history|background)|arrest(?:ed|s)?|prison|jail|dui|dwi|justice[- ]involved)\b`,
  ),
  p(
    'id',
    String.raw`\b(?:ssn|social\s+security\s+(?:number|no)|passport\s+(?:number|no|#)|driver'?s?\s+licen[cs]e\s+(?:number|no|#)|national\s+id|date\s+of\s+birth|dob)\b`,
  ),
];
