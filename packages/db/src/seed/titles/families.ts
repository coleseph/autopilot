/** Title families and the O*NET-SOC to family mapping (T-201). */

export type FamilyScope = 'tech' | 'tech-adjacent' | 'other';

export interface TitleFamily {
  readonly key: string;
  readonly name: string;
  readonly scope: FamilyScope;
}

/** Launch-market families (D-14: US tech and tech-adjacent roles). */
export const FAMILIES: readonly TitleFamily[] = [
  { key: 'swe', name: 'Software Engineering', scope: 'tech' },
  { key: 'ml', name: 'Machine Learning and AI', scope: 'tech' },
  { key: 'data-science', name: 'Data Science and Analytics', scope: 'tech' },
  { key: 'data-eng', name: 'Data Engineering', scope: 'tech' },
  { key: 'infra', name: 'Infrastructure, DevOps and SRE', scope: 'tech' },
  { key: 'security', name: 'Security Engineering', scope: 'tech' },
  { key: 'qa', name: 'Quality and Test Engineering', scope: 'tech' },
  { key: 'hardware', name: 'Hardware and Embedded Engineering', scope: 'tech' },
  { key: 'eng-mgmt', name: 'Engineering Management', scope: 'tech' },
  { key: 'it', name: 'IT and Systems Administration', scope: 'tech' },
  { key: 'product', name: 'Product Management', scope: 'tech-adjacent' },
  { key: 'program', name: 'Program and Project Management', scope: 'tech-adjacent' },
  { key: 'design', name: 'Design and User Research', scope: 'tech-adjacent' },
  { key: 'writing', name: 'Technical Writing and Content', scope: 'tech-adjacent' },
  { key: 'solutions', name: 'Solutions and Sales Engineering', scope: 'tech-adjacent' },
  { key: 'sales', name: 'Sales and Business Development', scope: 'tech-adjacent' },
  { key: 'support', name: 'Customer Success and Support', scope: 'tech-adjacent' },
  { key: 'marketing', name: 'Marketing', scope: 'tech-adjacent' },
  { key: 'people', name: 'Recruiting and People', scope: 'tech-adjacent' },
  { key: 'finance-ops', name: 'Finance and Business Operations', scope: 'tech-adjacent' },
];

const FAMILY_KEYS: ReadonlySet<string> = new Set(FAMILIES.map((f) => f.key));

export function isFamilyKey(key: string): boolean {
  return FAMILY_KEYS.has(key);
}

/** SOC major groups, used for "Other: ..." fallback families so no title is orphaned. */
export const SOC_MAJOR_GROUPS: Readonly<Record<string, string>> = {
  '11': 'Management',
  '13': 'Business and Financial Operations',
  '15': 'Computer and Mathematical',
  '17': 'Architecture and Engineering',
  '19': 'Life, Physical, and Social Science',
  '21': 'Community and Social Service',
  '23': 'Legal',
  '25': 'Educational Instruction and Library',
  '27': 'Arts, Design, Entertainment, Sports, and Media',
  '29': 'Healthcare Practitioners and Technical',
  '31': 'Healthcare Support',
  '33': 'Protective Service',
  '35': 'Food Preparation and Serving Related',
  '37': 'Building and Grounds Cleaning and Maintenance',
  '39': 'Personal Care and Service',
  '41': 'Sales and Related',
  '43': 'Office and Administrative Support',
  '45': 'Farming, Fishing, and Forestry',
  '47': 'Construction and Extraction',
  '49': 'Installation, Maintenance, and Repair',
  '51': 'Production',
  '53': 'Transportation and Material Moving',
  '55': 'Military Specific',
};

export const OTHER_FAMILY_PREFIX = 'Other: ';
const OTHER_UNCLASSIFIED = `${OTHER_FAMILY_PREFIX}Unclassified`;

/** Family name for the fallback bucket of a SOC major group. */
export function otherFamilyName(majorGroup: string): string {
  const name = SOC_MAJOR_GROUPS[majorGroup];
  return name === undefined ? OTHER_UNCLASSIFIED : `${OTHER_FAMILY_PREFIX}${name}`;
}

/** All fallback families, created even if empty so the mapping is total. */
export function otherFamilies(): readonly { name: string }[] {
  return [...Object.keys(SOC_MAJOR_GROUPS).map(otherFamilyName), OTHER_UNCLASSIFIED].map(
    (name) => ({ name }),
  );
}

/**
 * O*NET-SOC code prefix to family key. The longest matching prefix wins, so a
 * detailed occupation can override its broad group.
 */
const SOC_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['15-1251', 'swe'],
  ['15-1252', 'swe'],
  ['15-1254', 'swe'],
  ['15-1253', 'qa'],
  ['15-1255', 'design'],
  ['15-1211', 'it'],
  ['15-1212', 'security'],
  ['15-1221', 'ml'],
  ['15-1231', 'it'],
  ['15-1232', 'support'],
  ['15-1241', 'infra'],
  ['15-1242', 'data-eng'],
  ['15-1243', 'data-eng'],
  ['15-1244', 'infra'],
  ['15-1299', 'it'],
  ['15-1299.08', 'infra'],
  ['15-1299.09', 'program'],
  ['15-2051', 'data-science'],
  ['15-2041', 'data-science'],
  ['15-2031', 'data-science'],
  ['15-2099', 'data-science'],
  ['11-3021', 'eng-mgmt'],
  ['11-9041', 'eng-mgmt'],
  ['11-2021', 'marketing'],
  ['11-2011', 'marketing'],
  ['11-2022', 'sales'],
  ['11-3031', 'finance-ops'],
  ['11-3121', 'people'],
  ['11-3012', 'finance-ops'],
  ['11-9199.01', 'program'],
  ['13-1071', 'people'],
  ['13-1151', 'people'],
  ['13-1161', 'marketing'],
  ['13-1082', 'program'],
  ['13-1111', 'finance-ops'],
  ['13-2011', 'finance-ops'],
  ['13-2051', 'finance-ops'],
  ['13-2099', 'finance-ops'],
  ['17-2061', 'hardware'],
  ['17-2071', 'hardware'],
  ['17-2072', 'hardware'],
  ['17-2199', 'hardware'],
  ['27-1021', 'design'],
  ['27-1024', 'design'],
  ['27-3042', 'writing'],
  ['27-3043', 'writing'],
  ['27-3031', 'writing'],
  ['41-3', 'sales'],
  ['41-4', 'sales'],
  ['41-9031', 'solutions'],
  ['43-4051', 'support'],
];

/** The family name for an O*NET-SOC code such as "15-1252.00". Total: never null. */
export function familyNameForSoc(socCode: string): string {
  let best: { prefix: string; key: string } | undefined;
  for (const [prefix, key] of SOC_PREFIXES) {
    if (socCode.startsWith(prefix) && (best === undefined || prefix.length > best.prefix.length)) {
      best = { prefix, key };
    }
  }
  if (best !== undefined) return familyByKey(best.key).name;
  return otherFamilyName(socCode.slice(0, 2));
}

export function familyByKey(key: string): TitleFamily {
  const family = FAMILIES.find((f) => f.key === key);
  if (family === undefined) throw new Error(`unknown title family key: ${key}`);
  return family;
}

export function familyScope(name: string): FamilyScope {
  return FAMILIES.find((f) => f.name === name)?.scope ?? 'other';
}
