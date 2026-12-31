import { describe, expect, it } from 'vitest';
import {
  ABOUT_WORK_QUESTION,
  aboutWorkMark,
  cleanWords,
  gateSavedTexts,
  mayLeaveForModel,
  screenForOffer,
} from './screen-gate.js';

/** What the screen answers for 42 ordinary stories (T-741 D11). The table records the share. */
const STORIES: readonly (readonly ['clean' | 'cut' | 'unsure', string])[] = [
  ['unsure', 'I coach a wheelchair basketball team'],
  ['unsure', 'a veterans charity'],
  ['unsure', 'adults with autism'],
  ['unsure', 'cancer cell images'],
  ['clean', 'Built a weather app with two classmates for my intro to programming class.'],
  ['clean', 'Ran the Friday table for the chess club and taught new members the openings.'],
  ['clean', 'Worked the register at a grocery store 15 hours a week and trained two new hires.'],
  ['clean', 'Organized a food drive that collected 400 pounds of cans for the local pantry.'],
  ['clean', 'Wrote a Python script to sort lab data for my biology professor.'],
  ['clean', 'Led a team of four in a robotics competition and wrote the motor control code.'],
  ['clean', 'Tutored middle school students in algebra twice a week.'],
  ['clean', "Managed the club's budget of $2,000 and booked the venue for our spring event."],
  ['clean', 'Handled customer questions by phone and email at a call center.'],
  ['unsure', 'Designed the posters for the Black Student Union bake sale.'],
  ['clean', 'Volunteered at a church youth group, planning games for 30 kids.'],
  ['clean', "Built a website for my mom's bakery using HTML and CSS."],
  ['clean', 'Analyzed survey data from 200 students in Excel and presented findings to the class.'],
  ['clean', 'Cooked on the line at a busy restaurant during weekend dinner service.'],
  ['clean', 'Mowed lawns for 12 neighbors every summer.'],
  ['clean', 'Captain of the varsity soccer team; ran practices and organized rides to away games.'],
  ['clean', 'Assisted nurses at a hospital front desk, checking in patients and answering phones.'],
  ['unsure', 'Built a mobile app that helps people with diabetes track meals for my capstone.'],
  ['clean', 'Delivered packages for DoorDash on weekends while taking classes.'],
  ['clean', 'Helped at a mosque food pantry sorting donations every Sunday.'],
  ['clean', 'Stocked shelves and worked the night shift at a warehouse.'],
  ['clean', 'Wrote 20 articles for the school newspaper about campus events.'],
  ['clean', 'Part of the Women in Engineering club, organized three workshops.'],
  ['unsure', 'Did research on cancer biology with a professor and cleaned the dataset in R.'],
  ['clean', 'Taught swimming lessons to kids at the community pool.'],
  ['unsure', 'I am a veteran and fixed trucks in the army for four years.'],
  ['clean', "Raised $3,000 for a children's hospital with a 5K run."],
  ['clean', 'Built a Discord bot for my gaming group with 500 members.'],
  ['clean', 'Worked at Starbucks making drinks and handling the morning rush.'],
  ['clean', 'Designed a logo for a local nonprofit as a class project.'],
  ['clean', 'Interned at a bank, reconciling accounts and building a pivot report.'],
  ['clean', 'Led the debate team to the state finals.'],
  ['cut', "I use a wheelchair and still built the school's accessibility map app."],
  ['clean', 'Cleaned and organized the lab storage room and tracked chemicals in a spreadsheet.'],
  ['clean', 'Trained the dog for a therapy dog program and visited senior homes.'],
  ['clean', 'Ran social media for the Hillel student group, posting three times a week.'],
  ['clean', 'Coded a small game in Unity with a friend over a summer.'],
  ['clean', 'Counted inventory at a thrift store and priced donated items.'],
];

describe('T-741 D11: the screen on every saved line', () => {
  it.each(STORIES)('%s: %s', (want, story) => {
    expect(gateSavedTexts([story], false).result).toBe(
      want === 'clean' ? 'save' : want === 'cut' ? 'cut' : 'ask',
    );
  });

  it('records the share: most ordinary stories save at once, and the unsure path is common but a minority', () => {
    const count = (k: string): number => STORIES.filter(([w]) => w === k).length;
    expect(count('clean') / STORIES.length).toBeGreaterThanOrEqual(0.75);
    expect(count('unsure') / STORIES.length).toBeLessThanOrEqual(0.2);
    expect(count('cut')).toBeLessThanOrEqual(2);
  });

  it('a yes saves an unsure text with a mark, and a yes never saves a cut text', () => {
    expect(gateSavedTexts(['a veterans charity'], true)).toEqual({ result: 'save', mark: true });
    expect(
      gateSavedTexts(['I use a wheelchair and still built the school map app.'], true).result,
    ).toBe('cut');
    expect(gateSavedTexts(['Ran the chess club.'], true)).toEqual({ result: 'save', mark: false });
  });

  it('a cut is offered without the cut part, and the wording names no category', () => {
    const offer = screenForOffer(
      "I use a wheelchair and still built the school's accessibility map app.",
    );
    expect(offer.result).toBe('cut');
    expect(offer.text).not.toMatch(/wheelchair/iu);
    expect(ABOUT_WORK_QUESTION).not.toMatch(/disab|autis|cancer|veteran|wheelchair/iu);
  });

  it('title and employer are screened together; one unsure field asks once', () => {
    expect(gateSavedTexts(['Volunteer', 'a veterans charity'], false).result).toBe('ask');
    expect(gateSavedTexts(['Volunteer', 'Public library'], false).result).toBe('save');
  });

  it('may leave for an embedder or a model only when clean or the mark fits that exact text', () => {
    const text = 'a veterans charity';
    expect(mayLeaveForModel(['Ran the chess club.'], null)).toBe(true);
    // An old row from before the gate: no mark, unsure text.
    expect(mayLeaveForModel([text], null)).toBe(false);
    const mark = aboutWorkMark([text]);
    expect(mayLeaveForModel([text], mark)).toBe(true);
    // An edit changes the text, so the old mark no longer fits.
    expect(mayLeaveForModel([`${text} twice a week`], mark)).toBe(false);
    // Entries: title and employer together.
    const entry = ['Volunteer', 'a veterans charity'];
    expect(mayLeaveForModel(entry, aboutWorkMark(entry))).toBe(true);
    expect(mayLeaveForModel(['Volunteer', 'adults with autism'], aboutWorkMark(entry))).toBe(false);
  });
});

describe('T-741 D11 review: a mark only lifts unsure, never cut', () => {
  const unsureNow = (t: string) => ({
    result: t === 'x' ? ('unsure' as const) : ('clean' as const),
  });
  const cutLater = () => ({ result: 'cut' as const });
  const mark = aboutWorkMark(['x']);

  it('lets a marked unsure text through while the screen says unsure', () => {
    expect(mayLeaveForModel(['x'], mark, unsureNow)).toBe(true);
  });

  it('refuses a marked text once a later screen cuts it, with or without the mark', () => {
    expect(mayLeaveForModel(['x'], mark, cutLater)).toBe(false);
    expect(mayLeaveForModel(['x'], null, cutLater)).toBe(false);
    // One cut text among others also refuses the whole write.
    expect(
      mayLeaveForModel(['fine', 'x'], aboutWorkMark(['fine', 'x']), (t) => ({
        result: t === 'x' ? ('cut' as const) : ('clean' as const),
      })),
    ).toBe(false);
  });

  it('keeps only the words the screen calls clean', () => {
    expect(
      cleanWords(['Excel', 'x', 'Python'], (t) => ({
        result: t === 'x' ? ('unsure' as const) : ('clean' as const),
      })),
    ).toEqual(['Excel', 'Python']);
    expect(cleanWords(['Excel', 'a wheelchair basketball team'])).toEqual(['Excel']);
  });
});
