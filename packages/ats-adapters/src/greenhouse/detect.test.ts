import { describe, expect, it } from 'vitest';
import { detectGreenhouse } from './detect.js';

describe('Greenhouse embed URL (T-726 §2.4)', () => {
  it('maps the embeddable form to the same posting as the board page', () => {
    const embed = detectGreenhouse(
      new URL('https://job-boards.greenhouse.io/embed/job_app?for=acme&token=123'),
    );
    const page = detectGreenhouse(new URL('https://job-boards.greenhouse.io/acme/jobs/123'));
    expect(embed).not.toBeNull();
    expect(embed).toEqual(page);
  });

  it.each([
    ['for with a path', 'https://boards.greenhouse.io/embed/job_app?for=acme/x&token=1'],
    ['two token parameters', 'https://boards.greenhouse.io/embed/job_app?for=acme&token=1&token=2'],
    ['two for parameters', 'https://boards.greenhouse.io/embed/job_app?for=a&for=b&token=1'],
    ['missing token', 'https://boards.greenhouse.io/embed/job_app?for=acme'],
    ['missing for', 'https://boards.greenhouse.io/embed/job_app?token=1'],
    ['non-numeric token', 'https://boards.greenhouse.io/embed/job_app?for=acme&token=abc'],
    ['empty board', 'https://boards.greenhouse.io/embed/job_app?for=&token=1'],
    ['wrong path', 'https://boards.greenhouse.io/embed/other?for=acme&token=1'],
    ['extra segment', 'https://boards.greenhouse.io/embed/job_app/x?for=acme&token=1'],
    ['http', 'http://boards.greenhouse.io/embed/job_app?for=acme&token=1'],
    ['other host', 'https://evil.example/embed/job_app?for=acme&token=1'],
  ])('refuses %s', (_n, url) => {
    expect(detectGreenhouse(new URL(url))).toBeNull();
  });
});
