/**
 * Tests only (T-824): postings the way hiring systems publish them, for the tests of the steps after
 * the crawl. Everything is derived from the posting's number, so a run is repeatable.
 */
import type { DiscoveredJob } from '@autopilot/db';
import { TEST_TERMS_FLAGS } from '@autopilot/db/testing';

const TITLES = [
  'Senior Software Engineer',
  'Backend Engineer II',
  'Staff Data Engineer',
  'Product Manager, Payments',
  'Account Executive (Mid-Market)',
  'Registered Nurse - ICU',
  'Customer Success Manager',
  'Machine Learning Engineer',
  'Warehouse Associate',
  'Senior Product Designer',
  'DevOps Engineer - Remote',
  'Financial Analyst',
];
const PLACES = [
  'San Francisco, CA',
  'Austin, TX',
  'New York, NY',
  'Remote - US',
  'Denver, CO; Remote',
  'London, UK',
  'Berlin, Germany',
];
const WORDS = (
  'build own ship review plan measure design support customers services payments data platform ' +
  'reliability teams roadmap quality metrics partners security growth hiring mentoring pipeline ' +
  'incident migration storage search ranking mobile web release budget forecast contracts patients'
).split(' ');

/** A posting's text: about 3,500 characters, with a pay line in most of them. */
export function postingText(n: number): string {
  const lines: string[] = [`Example company ${String(n % 997)} is hiring.`, ''];
  let seed = n + 1;
  const word = (): string => {
    seed = (seed * 1_103_515 + 12_345) % 2_147_483_647;
    return WORDS[seed % WORDS.length] as string;
  };
  for (let line = 0; line < 32; line += 1)
    lines.push(`- ${Array.from({ length: 14 }, word).join(' ')}.`);
  if (n % 3 !== 0) {
    const low = `$${String(90 + (n % 80))},000`;
    lines.push('', `Pay range: ${low} - $${String(180 + (n % 60))},000 per year.`);
  }
  return lines.join('\n');
}

/** Every tenth posting repeats the text, title and place of the one before it: a second listing. */
export function posting(n: number): DiscoveredJob {
  const same = n % 10 === 9 ? n - 1 : n;
  return {
    externalId: `p${String(n)}`,
    canonicalUrl: `https://boards.example/p${String(n)}`,
    title: TITLES[same % TITLES.length] as string,
    location: PLACES[same % PLACES.length] as string,
    descriptionText: postingText(same),
    termsFlags: TEST_TERMS_FLAGS,
  };
}
