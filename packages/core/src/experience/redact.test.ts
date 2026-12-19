import { describe, expect, it } from 'vitest';
import { findResumeName } from './name-check.js';
import { redactForModel } from './redact.js';

const RESUME = [
  'Jane Q. Example',
  'jane.example@mail.test | +1 (415) 555-0134 | https://github.com/jqe/tools.',
  '1200 Market Street, Apt 4, San Francisco CA',
  'Date of birth: 04/07/1990',
  'Gender: Female',
  'Veteran status: Not a protected veteran',
  'SSN 123-45-6789',
  'Social Security Number: 900-12-3456',
  'Passport No: X1234567',
  '',
  'Senior Engineer, Initech (2019 - 2021)',
  '- Cut p95 latency by 40% across 12 services',
  '- Built www.example.test/demo for 2,000 users',
].join('\n');

const SECRETS = [
  'Jane Q. Example',
  'jane.example@mail.test',
  '555-0134',
  'github.com/jqe/tools',
  '1200 Market Street',
  '04/07/1990',
  'Female',
  'Not a protected veteran',
  '123-45-6789',
  '900-12-3456',
  'SSN',
  'Social Security',
  'X1234567',
  'www.example.test/demo',
];

describe('redactForModel (section 5.1)', () => {
  const red = redactForModel(RESUME, findResumeName(RESUME)?.span);

  it('removes contact details, the name and every S3-shaped value from the model input', () => {
    for (const s of SECRETS) expect(red.text, s).not.toContain(s);
    expect(red.text).toContain('[NAME]');
    expect(red.text).toContain('[EMAIL]');
    expect(red.text).toContain('[PHONE]');
    expect(red.text).toContain('[ADDRESS]');
    expect(red.text.match(/\[REDACTED\]/gu)?.length).toBe(6);
  });

  it('keeps work content, dates and numbers that are not phone numbers', () => {
    expect(red.text).toContain('Senior Engineer, Initech (2019 - 2021)');
    expect(red.text).toContain('- Cut p95 latency by 40% across 12 services');
    expect(red.text).toContain('for 2,000 users');
  });

  it('keeps URLs out of the text but restorable by placeholder, without trailing punctuation', () => {
    expect([...red.urls.values()]).toEqual([
      'https://github.com/jqe/tools',
      'www.example.test/demo',
    ]);
    expect(red.text).toContain('[URL_1].');
  });

  it('maps redacted ranges back to the original text', () => {
    const bullet = '- Cut p95 latency by 40% across 12 services';
    const at = red.text.indexOf(bullet);
    const [s, e] = red.toOriginal(at, at + bullet.length);
    expect(RESUME.slice(s, e)).toBe(bullet);
    const url = red.text.indexOf('[URL_2]');
    const [us, ue] = red.toOriginal(url, url + '[URL_2]'.length);
    expect(RESUME.slice(us, ue)).toBe('www.example.test/demo');
    const name = red.text.indexOf('[NAME]');
    expect(RESUME.slice(...red.toOriginal(name, name + 6))).toBe('Jane Q. Example');
  });

  it('a text without sensitive content is unchanged and maps to itself', () => {
    const plain = 'Engineer at Acme\n- Shipped things';
    const r = redactForModel(plain);
    expect(r.text).toBe(plain);
    expect(r.toOriginal(3, 9)).toEqual([3, 9]);
  });
});
