/**
 * T-855 AC 3 (matching eval): 200 labelled names against 42 disclosed employers. Precision of the matches the
 * matcher gives must be at least 98%; a name it is unsure of gets nothing. AC 2: a reported match is hidden.
 * The employers are made up, so no real company is named.
 */
import { describe, expect, it } from 'vitest';
import { indexEmployers, matchEmployer } from './match.js';
import { employerKey } from './normalize.js';

const ADJ = ['Harbor', 'Granite', 'Willow', 'Copper', 'Juniper', 'Cedar', 'Falcon', 'Meridian'];
const NOUN = ['Robotics', 'Analytics', 'Freight', 'Biologics', 'Payments'];
const BASES = ADJ.flatMap((a) => NOUN.map((n) => `${a} ${n}`)); // 40
const EMPLOYERS = [
  ...BASES.map((name, i) => ({ id: `${employerKey(name)}|CA`, name, i })),
  { id: 'mercury lane|NY', name: 'Mercury Lane Inc', i: -1 },
  { id: 'mercury lane|TX', name: 'Mercury Lane LLC', i: -1 },
];
const index = indexEmployers(EMPLOYERS);

interface Label {
  readonly name: string;
  readonly expect: string | null;
}
const idOf = (base: string): string => `${employerKey(base)}|CA`;
const labelled: Label[] = [
  ...BASES.map((b) => ({ name: b, expect: idOf(b) })), // 40
  ...BASES.map((b) => ({ name: `${b}, Inc.`, expect: idOf(b) })), // 40
  ...BASES.slice(20, 40).map((b) => ({ name: `The ${b}`, expect: idOf(b) })), // 20
  ...BASES.slice(0, 20).map((b) => ({ name: b.toUpperCase(), expect: idOf(b) })), // 20
  ...BASES.slice(0, 20).map((b) => ({ name: `${b}s`, expect: null })), // 20 one letter more
  ...BASES.slice(20, 40).map((b) => ({ name: `${b} Labs`, expect: null })), // 20 another company
  ...BASES.slice(10, 30).map((b) => ({ name: `Global ${b}`, expect: null })), // 20 a prefix
  ...['Mercury Lane', 'MERCURY LANE INC.', 'The Mercury Lane Company'].map((name) => ({
    name,
    expect: null,
  })), // 3 two states
  ...[
    'Ab',
    '',
    '   ',
    'Inc',
    'Zeta Works',
    'Orchard Motors',
    'Lantern Health',
    'Tidewater Foods',
    'Summit Textiles',
    'Basalt Energy',
    'Quill Media',
    'Fern Logistics',
    'Atlas Dental',
    'Birch Software',
    'Onyx Capital',
    'Pioneer Rail',
    'Saffron Labs',
  ].map((name) => ({ name, expect: null })), // 17
];

describe('T-855 AC 3: employer matching', () => {
  it('has 200 labelled names', () => {
    expect(labelled).toHaveLength(200);
  });

  it('reaches 98% precision, and unsure names show nothing', () => {
    let given = 0;
    let right = 0;
    for (const l of labelled) {
      const got = matchEmployer(index, l.name);
      if (got === null) continue;
      given += 1;
      if (got === l.expect) right += 1;
    }
    expect(right / given).toBeGreaterThanOrEqual(0.98);
    // Nothing it was not sure of is matched, and it finds most of the true ones.
    expect(
      labelled.filter((l) => l.expect === null && matchEmployer(index, l.name) !== null),
    ).toEqual([]);
    expect(given).toBeGreaterThanOrEqual(95);
  });

  it('T-855 AC 2: hides a match that was reported until it is checked', () => {
    const id = idOf('Harbor Robotics');
    expect(matchEmployer(index, 'Harbor Robotics Inc')).toBe(id);
    const hidden = new Set([`${employerKey('Harbor Robotics')}|${id}`]);
    expect(matchEmployer(index, 'Harbor Robotics Inc', hidden)).toBeNull();
    expect(matchEmployer(index, 'Granite Freight', hidden)).toBe(idOf('Granite Freight'));
  });
});
