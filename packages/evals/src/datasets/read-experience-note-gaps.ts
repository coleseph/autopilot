import { did, result, ph, when, note, type NoteCase } from './read-experience-note-parts.js';

export const GAPS: NoteCase[] = [
  // Planted: no date.
  {
    id: 'gap-date-1',
    group: 'gap',
    gap: 'date',
    ask: null,
    words:
      'I was the treasurer of the Chess Club at Riverside College. I kept the budget in Google Sheets. We paid for two tournaments with it.',
    ideal: note({
      title: ph('treasurer'),
      organisation: ph('Chess Club'),
      facts: [
        did('I kept the budget in Google Sheets', ['Google Sheets']),
        result('We paid for two tournaments with it'),
      ],
    }),
  },
  {
    id: 'gap-date-2',
    group: 'gap',
    gap: 'date',
    ask: null,
    words:
      'Built a weather dashboard for my data class at Lakeview University in Python. It cut the time to check forecasts from ten minutes to one.',
    ideal: note({
      title: ph('weather dashboard'),
      organisation: ph('Lakeview University'),
      facts: [
        did('Built a weather dashboard for my data class at Lakeview University in Python', [
          'Python',
        ]),
        result('It cut the time to check forecasts from ten minutes to one'),
      ],
    }),
  },
  {
    id: 'gap-date-3',
    group: 'gap',
    gap: 'date',
    ask: null,
    words:
      'I worked as a barista at Blue Door Coffee. I trained three new hires on the espresso machine, and our line wait went down.',
    ideal: note({
      title: ph('barista'),
      organisation: ph('Blue Door Coffee'),
      facts: [
        did('I trained three new hires on the espresso machine'),
        result('our line wait went down'),
      ],
    }),
  },
  {
    id: 'gap-date-4',
    group: 'gap',
    gap: 'date',
    ask: null,
    words:
      'Volunteer tutor at Eastside Library. I helped fifteen kids with reading each week and two of them moved up a reading level.',
    ideal: note({
      title: ph('Volunteer tutor'),
      organisation: ph('Eastside Library'),
      facts: [
        did('I helped fifteen kids with reading each week'),
        result('two of them moved up a reading level'),
      ],
    }),
  },
  // Planted: no number.
  {
    id: 'gap-number-1',
    group: 'gap',
    gap: 'number',
    ask: null,
    words:
      "I organized the food drive for the Key Club at Hillcrest High. I made the flyers in Canva and asked local shops to donate. We filled the school's pantry.",
    ideal: note({
      organisation: ph('Key Club'),
      facts: [
        did('I made the flyers in Canva', ['Canva']),
        did('asked local shops to donate'),
        result("We filled the school's pantry"),
      ],
    }),
  },
  {
    id: 'gap-number-2',
    group: 'gap',
    gap: 'number',
    ask: null,
    words:
      'Captain of the intramural soccer team at Westbrook College. I ran practices and set the lineup. We won the league.',
    ideal: note({
      title: ph('Captain'),
      organisation: ph('Westbrook College'),
      facts: [did('I ran practices and set the lineup'), result('We won the league')],
    }),
  },
  {
    id: 'gap-number-3',
    group: 'gap',
    gap: 'number',
    ask: 'result',
    words:
      'Summer job at Harbor Hardware stocking shelves and helping customers find parts. I learned the inventory system, Lightspeed.',
    ideal: note({
      organisation: ph('Harbor Hardware'),
      facts: [
        did('stocking shelves and helping customers find parts'),
        did('I learned the inventory system, Lightspeed', ['Lightspeed']),
      ],
    }),
  },
  {
    id: 'gap-number-4',
    group: 'gap',
    gap: 'number',
    ask: null,
    words:
      'Class project for CS 210: I wrote a text adventure in Java with a friend. Our professor chose it for the demo day.',
    ideal: note({
      organisation: ph('CS 210'),
      facts: [
        did('I wrote a text adventure in Java with a friend', ['Java']),
        result('Our professor chose it for the demo day'),
      ],
    }),
  },
  // Planted: no tool.
  {
    id: 'gap-tool-1',
    group: 'gap',
    gap: 'tool',
    ask: null,
    words:
      'I was a camp counselor at Pine Lake Camp from June 2023 to August 2023. I led a cabin of twelve kids and planned the evening games. Parents sent thank-you notes.',
    ideal: note({
      title: ph('camp counselor'),
      organisation: ph('Pine Lake Camp'),
      start: when(2023, 6, 'June 2023'),
      end: when(2023, 8, 'August 2023'),
      facts: [
        did('I led a cabin of twelve kids'),
        did('planned the evening games'),
        result('Parents sent thank-you notes'),
      ],
    }),
  },
  {
    id: 'gap-tool-2',
    group: 'gap',
    gap: 'tool',
    ask: null,
    words:
      'I tutored high school students in algebra for the Bridge Program at City Hall Learning Center. Four of my students passed their final exam.',
    ideal: note({
      organisation: ph('Bridge Program'),
      facts: [
        did('I tutored high school students in algebra'),
        result('Four of my students passed their final exam'),
      ],
    }),
  },
  {
    id: 'gap-tool-3',
    group: 'gap',
    gap: 'tool',
    ask: null,
    words:
      'As a front desk assistant at Alder Dental from 2021 to 2022 I greeted patients and scheduled appointments. The office got fewer missed visits.',
    ideal: note({
      title: ph('front desk assistant'),
      organisation: ph('Alder Dental'),
      start: when(2021, null, '2021'),
      end: when(2022, null, '2022'),
      facts: [
        did('I greeted patients and scheduled appointments'),
        result('The office got fewer missed visits'),
      ],
    }),
  },
  {
    id: 'gap-tool-4',
    group: 'gap',
    gap: 'tool',
    ask: null,
    words:
      'President of the Debate Society at Norton University, September 2022 to present. I organized weekly practice rounds. Membership grew.',
    ideal: note({
      title: ph('President'),
      organisation: ph('Debate Society'),
      start: when(2022, 9, 'September 2022'),
      end: 'present',
      facts: [did('I organized weekly practice rounds'), result('Membership grew')],
    }),
  },
];
