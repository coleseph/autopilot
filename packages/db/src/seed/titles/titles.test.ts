import { describe, expect, it } from 'vitest';
import { familyNameForSoc, FAMILIES, otherFamilies } from './families.js';
import { normalizeTitle } from './normalize.js';
import { parseTsv, readOnetTitles, ONET_ATTRIBUTION } from './onet.js';
import { buildOverlay } from './overlay.js';
import { buildCatalogPlan } from './plan.js';
import { parseSeniority, SENIORITY_LEVELS } from './seniority.js';

const OCCUPATIONS = [
  'O*NET-SOC Code\tTitle\tDescription',
  '15-1252.00\tSoftware Developers\tDevelop software.',
  '15-2051.00\tData Scientists\tAnalyse data.',
  '35-2014.00\tCooks, Restaurant\tPrepare food.',
  '99-9999.00\tMystery Occupation\tUnknown group.',
].join('\n');
const ALTERNATE = [
  'O*NET-SOC Code\tAlternate Title\tShort Title\tSource(s)',
  '15-1252.00\tApplication Developer\t\t08',
  '15-1252.00\tProgrammer Analyst\t\t08',
  '',
].join('\r\n');
const REPORTED = [
  'O*NET-SOC Code\tReported Job Title\tShown in My Next Move',
  '15-1252.00\tSoftware Engineer\tY',
  '15-2051.00\t\tY',
].join('\n');

describe('normalizeTitle', () => {
  it.each([
    ['Staff ML Eng', 'staff machine learning engineer'],
    ['Sr. SWE', 'senior software engineer'],
    ['Front-End Developer', 'frontend developer'],
    ['Director of Engineering', 'director engineering'],
    ['Dev Ops / SRE', 'devops site reliability engineer'],
    ['  Café   Manager ', 'cafe manager'],
    ['', ''],
  ])('%j -> %j', (input, expected) => {
    expect(normalizeTitle(input)).toBe(expected);
  });

  it('is idempotent', () => {
    for (const t of buildOverlay()) {
      const n = normalizeTitle(t.title);
      expect(normalizeTitle(n)).toBe(n);
    }
  });
});

describe('parseSeniority', () => {
  it.each([
    ['Staff Machine Learning Engineer', 'staff'],
    ['Senior Software Engineer', 'senior'],
    ['Software Engineering Intern', 'intern'],
    ['Associate Product Manager', 'junior'],
    ['Engineering Manager', 'manager'],
    ['Product Manager', null],
    ['Senior Engineering Manager', 'senior_manager'],
    ['Director of Product', 'director'],
    ['VP of Engineering', 'vp'],
    ['CTO', 'c_level'],
    ['Software Engineer', null],
  ])('%s -> %s', (title, expected) => {
    expect(parseSeniority(title)).toBe(expected);
  });

  it('only returns keys that exist in the vocabulary', () => {
    const keys = new Set(SENIORITY_LEVELS.map((l) => l.key));
    for (const t of buildOverlay()) {
      const k = parseSeniority(t.title);
      if (k !== null) expect(keys.has(k)).toBe(true);
    }
  });

  it('has an IC and a manager track', () => {
    expect(new Set(SENIORITY_LEVELS.map((l) => l.track))).toEqual(new Set(['ic', 'manager']));
  });
});

describe('O*NET reader', () => {
  it('parses TSV with CRLF and blank lines', () => {
    expect(parseTsv(ALTERNATE)).toHaveLength(2);
  });

  it('reads titles from all three files and skips empty ones', () => {
    const titles = readOnetTitles({
      occupations: OCCUPATIONS,
      alternate: ALTERNATE,
      reported: REPORTED,
    });
    expect(titles).toHaveLength(4 + 2 + 1);
    expect(titles.filter((t) => t.kind === 'onet-reported')).toHaveLength(1);
  });

  it('carries the CC BY 4.0 credit and modification notice', () => {
    expect(ONET_ATTRIBUTION).toContain('CC BY 4.0');
    expect(ONET_ATTRIBUTION).toContain('modified');
  });
});

describe('family mapping', () => {
  it('maps detailed SOC codes to launch-market families', () => {
    expect(familyNameForSoc('15-1252.00')).toBe('Software Engineering');
    expect(familyNameForSoc('15-2051.00')).toBe('Data Science and Analytics');
    expect(familyNameForSoc('15-1299.09')).toBe('Program and Project Management');
    expect(familyNameForSoc('15-1299.00')).toBe('IT and Systems Administration');
  });

  it('falls back to a SOC major-group family, then to Unclassified', () => {
    expect(familyNameForSoc('35-2014.00')).toBe('Other: Food Preparation and Serving Related');
    expect(familyNameForSoc('99-9999.00')).toBe('Other: Unclassified');
  });

  it('family names are unique', () => {
    const names = [...FAMILIES.map((f) => f.name), ...otherFamilies().map((f) => f.name)];
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('buildCatalogPlan (acceptance 2: every title maps to a family)', () => {
  const onet = readOnetTitles({
    occupations: OCCUPATIONS,
    alternate: ALTERNATE,
    reported: REPORTED,
  });
  const plan = buildCatalogPlan(onet);
  const familyNames = new Set(plan.families.map((f) => f.name));

  it('every title has a known family', () => {
    expect(plan.titles.length).toBeGreaterThan(500);
    for (const t of plan.titles) expect(familyNames.has(t.familyName), t.title).toBe(true);
  });

  it('is unique per (normalized, source, onet code)', () => {
    const keys = plan.titles.map((t) => `${t.normalized}|${t.source}|${t.onetCode ?? ''}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('tags O*NET rows with the licence attribution and overlay rows with ours', () => {
    for (const t of plan.titles) {
      expect(t.attribution).toBe(t.onetCode === null ? 'autopilot-overlay' : 'onet-31.1-cc-by-4.0');
    }
  });

  it('overlay covers every launch family', () => {
    const used = new Set(buildCatalogPlan().titles.map((t) => t.familyName));
    for (const f of FAMILIES) expect(used.has(f.name), f.name).toBe(true);
  });

  it('T-854: the catalog builds intern titles, so a student who searches "intern" finds them', () => {
    const titles = buildCatalogPlan().titles.map((t) => t.title);
    for (const t of ['Software Engineer Intern', 'Data Analyst Intern', 'Product Manager Intern'])
      expect(titles, t).toContain(t);
    expect(titles).not.toContain('Solutions Architect Intern');
  });
});
