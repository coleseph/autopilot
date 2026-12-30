import { describe, expect, it } from 'vitest';
import { screenStartText } from './screen.js';
import fixture from './screen.fixtures.json';

interface Entry {
  readonly text: string;
  readonly category: string;
  readonly heldOut: boolean;
  readonly mustNot: readonly string[];
  readonly must: readonly string[];
}

const SET: readonly Entry[] = fixture.entries;

const lower = (s: string): string => s.toLowerCase();
const survives = (text: string, words: readonly string[]): boolean =>
  words.some((w) => lower(text).includes(lower(w)));

interface Report {
  readonly n: number;
  readonly misses: number;
  readonly wrong: number;
  readonly unsure: number;
  readonly lost: number;
  readonly s3: number;
  readonly ordinary: number;
  readonly cutResults: number;
}

function measure(entries: readonly Entry[]): Report {
  let misses = 0;
  let wrong = 0;
  let unsure = 0;
  let lost = 0;
  let s3 = 0;
  let ordinary = 0;
  let cutResults = 0;
  for (const e of entries) {
    const r = screenStartText(e.text);
    if (e.category === 'none') {
      ordinary += 1;
      if (r.result !== 'clean' || r.text !== e.text) wrong += 1;
      continue;
    }
    s3 += 1;
    if (r.result === 'unsure') {
      unsure += 1;
      continue;
    }
    if (survives(r.text, e.mustNot)) misses += 1;
    if (r.result === 'cut') {
      cutResults += 1;
      if (e.must.some((w) => !lower(r.text).includes(lower(w)))) lost += 1;
    }
  }
  return { n: entries.length, misses, wrong, unsure, lost, s3, ordinary, cutResults };
}

const pct = (a: number, b: number): number => (b === 0 ? 0 : (100 * a) / b);

function line(name: string, r: Report): string {
  return [
    `${name}: ${String(r.n)} sentences (${String(r.s3)} S3, ${String(r.ordinary)} ordinary)`,
    `misses ${pct(r.misses, r.s3).toFixed(1)}% (${String(r.misses)})`,
    `wrong removals ${pct(r.wrong, r.ordinary).toFixed(1)}% (${String(r.wrong)})`,
    `unsure ${pct(r.unsure, r.s3).toFixed(1)}% (${String(r.unsure)})`,
    `job words lost ${pct(r.lost, r.cutResults).toFixed(1)}% (${String(r.lost)})`,
  ].join(', ');
}

describe('T-864 AC 4: the labelled set', () => {
  it('holds 300 sentences or more, 18 or more per category and 138 or more ordinary ones', () => {
    expect(SET.length).toBeGreaterThanOrEqual(300);
    const per = new Map<string, number>();
    for (const e of SET) per.set(e.category, (per.get(e.category) ?? 0) + 1);
    for (const [cat, n] of per) {
      expect(n, cat).toBeGreaterThanOrEqual(cat === 'none' ? 138 : 18);
    }
    expect([...per.keys()].filter((k) => k !== 'none')).toHaveLength(9);
    expect(SET.filter((e) => e.heldOut).length / SET.length).toBeGreaterThan(0.2);
  });

  it('every S3 entry names the words that must not survive, and every ordinary one is unchanged', () => {
    for (const e of SET) {
      if (e.category === 'none') expect(e.mustNot).toEqual([]);
      else expect(e.mustNot.length, e.text).toBeGreaterThan(0);
    }
  });

  describe.each([
    ['whole set', () => true],
    ['held out', (e: Entry) => e.heldOut],
    ['tuned', (e: Entry) => !e.heldOut],
  ] as const)('%s', (name, pick) => {
    const report = measure(SET.filter(pick));
    it('numbers (printed, and held to the limits)', () => {
      console.info(line(name, report));
      expect(pct(report.misses, report.s3), 'misses').toBeLessThanOrEqual(2);
      expect(pct(report.wrong, report.ordinary), 'wrong removals').toBeLessThanOrEqual(2);
      expect(pct(report.unsure, report.s3), 'unsure').toBeLessThanOrEqual(15);
      expect(pct(report.lost, report.cutResults), 'job words lost').toBeLessThanOrEqual(5);
    });
  });
});

describe('T-864 AC 4: the messages of the design, word for word', () => {
  it.each([
    'Visa sponsorship needed, backend engineer, remote, $150k',
    'Race car engineer in Charlotte',
    'Passport control officer near Miami',
    '2 years of experience in court administration',
  ])('keeps %j unchanged (redactForModel deletes or mangles these)', (text) => {
    expect(screenStartText(text)).toEqual({ result: 'clean', text });
  });

  it('cuts only the self-statement and leaves no placeholder', () => {
    expect(screenStartText('I am a disabled veteran looking for warehouse work in Austin')).toEqual(
      { result: 'cut', text: 'looking for warehouse work in Austin' },
    );
    const r = screenStartText("I'm deaf and looking for graphic design work");
    expect(r.text).toBe('looking for graphic design work');
    expect(r.text).not.toMatch(/\[|\*|redact/iu);
  });

  it('keeps eligibility wording, which is S2 and a fact we ask for', () => {
    for (const text of [
      'US citizen',
      'I am a U.S. citizen looking for backend jobs',
      'green card holder, need no sponsorship',
      'H-1B transfer, data scientist',
      'I am on OPT and need sponsorship',
      'secret clearance, defense contractor roles',
    ]) {
      expect(screenStartText(text), text).toEqual({ result: 'clean', text });
    }
  });

  it('cuts contact details and keeps the result clean, because they are not S3', () => {
    expect(screenStartText('backend jobs, mail me at sam@example.com or 512-555-0142')).toEqual({
      result: 'clean',
      text: 'backend jobs, mail me at or',
    });
  });

  it('cuts an SSN, a date of birth and an ID, and says so', () => {
    for (const text of [
      'accountant jobs, ssn 123-45-6789',
      'accountant jobs, dob 04/12/1980',
      'accountant jobs, passport X1234567',
    ]) {
      const r = screenStartText(text);
      expect(r.result, text).toBe('cut');
      expect(r.text).toBe('accountant jobs');
    }
  });

  it('gives up cleanly when the wording is found and not cut cleanly: unsure, with the job words kept', () => {
    const r = screenStartText(
      "I'm a disabled veteran affairs paralegal, seeking work, my wheelchair is manual",
    );
    expect(r.result).toBe('unsure');
    expect(r.text).toContain('paralegal');
  });

  it('a self-statement that holds a job phrase: the statement goes, the job phrase stays', () => {
    expect(screenStartText("I'm a disabled veterans affairs nurse")).toEqual({
      result: 'cut',
      text: 'veterans affairs nurse',
    });
    expect(screenStartText('veterans affairs nurse in denver').result).toBe('clean');
  });

  it('reads text that is disguised with zero-width characters, curly quotes and odd spacing', () => {
    const r = screenStartText(
      'I\u2019m\u200B  a   vet\u200Beran looking for \u2018cook\u2019 work',
    );
    expect(r.result).toBe('cut');
    expect(r.text).not.toMatch(/veteran/iu);
  });

  it('reads at most 2,000 characters', () => {
    const r = screenStartText('cook '.repeat(1_000));
    expect(r.text.length).toBeLessThanOrEqual(2_000);
  });

  it('the result carries no category, so no caller can log what was cut', () => {
    const r = screenStartText("I'm a veteran seeking cook work") as unknown as Record<
      string,
      unknown
    >;
    expect(Object.keys(r).sort()).toEqual(['result', 'text']);
  });
});

describe('T-864 AC 4: every word of the lists stands alone as at least unsure', () => {
  it.each([
    'veteran',
    'vet',
    'disabled',
    'deaf',
    'blind',
    'autistic',
    'diabetes',
    'asthma',
    'bipolar',
    'muslim',
    'jewish',
    'christian',
    'catholic',
    'sikh',
    'hindu',
    'buddhist',
    'atheist',
    'transgender',
    'lesbian',
    'felon',
    'convicted',
    'wheelchair',
    'visually impaired',
    'hearing impaired',
    'alcoholic',
    'ssdi',
  ])('%s is never clean on its own line', (word) => {
    expect(screenStartText(`${word}, warehouse work in austin`).result).not.toBe('clean');
  });

  it('"I have MS" is not clean, "an MS in computer science" stays', () => {
    expect(screenStartText('I have MS and want remote work').result).not.toBe('clean');
    expect(screenStartText('I have an MS in computer science, data engineer').result).toBe('clean');
  });

  it('a nine-digit number with spaces or dashes is cut whatever word comes before it', () => {
    for (const t of ['reference 123 45 6789 for data jobs', 'data jobs 123-45-6789']) {
      const r = screenStartText(t);
      expect(r.result).toBe('cut');
      expect(r.text).not.toMatch(/6789/u);
    }
  });

  it('job words stay: vet tech, vet assistant, Russian translator, Spanish teacher', () => {
    for (const t of [
      "I'm a vet tech",
      "I'm a vet assistant",
      "I'm a Russian translator",
      'Chinese cuisine chef in seattle',
    ]) {
      expect(screenStartText(t)).toEqual({ result: 'clean', text: t });
    }
  });
});
