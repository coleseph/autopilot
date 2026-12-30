/** The screen joins the linear-time check of experience/redos.test.ts (T-864 section 5). */
import { describe, expect, it } from 'vitest';
import { screenStartText } from './screen.js';

const N = 60_000;
const RUNS = [
  '0',
  ' ',
  '.',
  '-',
  'a',
  'a ',
  "i'm ",
  'i am a ',
  '1 ',
  'ssn ',
  'passport ',
  'as a ',
  'in my ',
];

describe('T-864 screen: linear-time scanning', () => {
  it.each(RUNS)('run of %j', (unit) => {
    const evil = unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
    for (const tail of ['', 'x', '@', '!', '5']) {
      const start = performance.now();
      screenStartText(evil + tail);
      expect(performance.now() - start).toBeLessThan(500);
    }
  });
});
