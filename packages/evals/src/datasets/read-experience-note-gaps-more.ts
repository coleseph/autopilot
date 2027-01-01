import { did, result, ph, when, note, type NoteCase } from './read-experience-note-parts.js';

export const GAPS_MORE: NoteCase[] = [
  // Planted: no organisation.
  {
    id: 'gap-organisation-1',
    group: 'gap',
    gap: 'organisation',
    ask: null,
    words:
      'I built a budgeting app in Kotlin as a class project in 2023. Friends use it to track spending.',
    ideal: note({
      title: ph('budgeting app'),
      start: when(2023, null, '2023'),
      facts: [
        did('I built a budgeting app in Kotlin', ['Kotlin']),
        result('Friends use it to track spending'),
      ],
    }),
  },
  {
    id: 'gap-organisation-2',
    group: 'gap',
    gap: 'organisation',
    ask: 'result',
    words:
      'I cleaned and sorted donations at a food bank every Saturday during 2022. I sorted about 200 pounds a shift.',
    ideal: note({
      start: when(2022, null, '2022'),
      facts: [
        did('I cleaned and sorted donations at a food bank every Saturday during 2022'),
        did('I sorted about 200 pounds a shift'),
      ],
    }),
  },
  {
    id: 'gap-organisation-3',
    group: 'gap',
    gap: 'organisation',
    ask: null,
    words:
      'I wrote the club newsletter in Google Docs every month. Open rates rose from 30% to 45%.',
    ideal: note({
      facts: [
        did('I wrote the club newsletter in Google Docs every month', ['Google Docs']),
        result('Open rates rose from 30% to 45%', { value: 45, unit: '%' }),
      ],
    }),
  },
  {
    id: 'gap-organisation-4',
    group: 'gap',
    gap: 'organisation',
    ask: null,
    words:
      'Part-time delivery driver, evenings, from March 2021 to May 2022. I delivered about 20 orders a night and kept a 4.9 rating.',
    ideal: note({
      title: ph('Part-time delivery driver'),
      start: when(2021, 3, 'March 2021'),
      end: when(2022, 5, 'May 2022'),
      facts: [
        did('I delivered about 20 orders a night'),
        result('kept a 4.9 rating', { value: 4.9, unit: 'rating' }),
      ],
    }),
  },
  // Planted: no name for the role.
  {
    id: 'gap-name-1',
    group: 'gap',
    gap: 'name',
    ask: null,
    words:
      'At the Maple Street Animal Shelter, I walked dogs and cleaned kennels on weekends in 2022. Three dogs I worked with got adopted.',
    ideal: note({
      organisation: ph('Maple Street Animal Shelter'),
      start: when(2022, null, '2022'),
      facts: [
        did('I walked dogs and cleaned kennels on weekends in 2022'),
        result('Three dogs I worked with got adopted'),
      ],
    }),
  },
  {
    id: 'gap-name-2',
    group: 'gap',
    gap: 'name',
    ask: null,
    words:
      'With the Robotics Club at Tech High we built a robot that placed fourth at the state meet. I wrote the sensor code in C++.',
    ideal: note({
      organisation: ph('Robotics Club'),
      facts: [
        did('I wrote the sensor code in C++', ['C++']),
        result('we built a robot that placed fourth at the state meet'),
      ],
    }),
  },
  {
    id: 'gap-name-3',
    group: 'gap',
    gap: 'name',
    ask: null,
    words:
      'Spring 2023, Orion Marketing. I pulled campaign numbers into Excel for the weekly report. The team used it to pick which ads to keep.',
    ideal: note({
      organisation: ph('Orion Marketing'),
      start: when(2023, null, 'Spring 2023'),
      facts: [
        did('I pulled campaign numbers into Excel for the weekly report', ['Excel']),
        result('The team used it to pick which ads to keep'),
      ],
    }),
  },
  {
    id: 'gap-name-4',
    group: 'gap',
    gap: 'name',
    ask: null,
    words:
      'Habitat for Humanity build days, 2021 to 2023. I framed walls and painted. We finished two houses.',
    ideal: note({
      organisation: ph('Habitat for Humanity'),
      start: when(2021, null, '2021'),
      end: when(2023, null, '2023'),
      facts: [did('I framed walls and painted'), result('We finished two houses')],
    }),
  },
  // Planted: no word on the person's own part.
  {
    id: 'gap-own-part-1',
    group: 'gap',
    gap: 'own_part',
    ask: 'did',
    words:
      'Our hackathon team at State University won second place with a flood alert app built in Python. The judges liked the live map.',
    ideal: note({
      organisation: ph('State University'),
      facts: [result('The judges liked the live map')],
    }),
  },
  {
    id: 'gap-own-part-2',
    group: 'gap',
    gap: 'own_part',
    ask: 'did',
    words:
      'The Environmental Club at Greenfield High planted trees along the creek in April 2023 and the creek bank stopped washing out.',
    ideal: note({
      organisation: ph('Environmental Club'),
      start: when(2023, 4, 'April 2023'),
      facts: [result('the creek bank stopped washing out')],
    }),
  },
  {
    id: 'gap-own-part-3',
    group: 'gap',
    gap: 'own_part',
    ask: 'did',
    words:
      'Our class built a website for a local bakery using HTML and CSS. The bakery now takes orders through it.',
    ideal: note({ facts: [result('The bakery now takes orders through it')] }),
  },
  {
    id: 'gap-own-part-4',
    group: 'gap',
    gap: 'own_part',
    ask: 'did',
    words:
      'The theater group at Oakmont Community Center staged four shows in 2022. Ticket sales paid for new lights.',
    ideal: note({
      organisation: ph('Oakmont Community Center'),
      start: when(2022, null, '2022'),
      facts: [result('Ticket sales paid for new lights')],
    }),
  },
  // Planted: no result.
  {
    id: 'gap-result-1',
    group: 'gap',
    gap: 'result',
    ask: 'result',
    words:
      "I was a library page at Eastgate Library from 2020 to 2021. I shelved about 300 books a week and kept the children's section tidy.",
    ideal: note({
      title: ph('library page'),
      organisation: ph('Eastgate Library'),
      start: when(2020, null, '2020'),
      end: when(2021, null, '2021'),
      facts: [did('I shelved about 300 books a week'), did("kept the children's section tidy")],
    }),
  },
  {
    id: 'gap-result-2',
    group: 'gap',
    gap: 'result',
    ask: 'result',
    words: "I coded the scoreboard for our school's robotics team in Scratch.",
    ideal: note({
      facts: [did("I coded the scoreboard for our school's robotics team in Scratch", ['Scratch'])],
    }),
  },
  {
    id: 'gap-result-3',
    group: 'gap',
    gap: 'result',
    ask: 'result',
    words: 'Volunteer at the Sunrise Soup Kitchen. I served meals on Sundays and washed dishes.',
    ideal: note({
      title: ph('Volunteer'),
      organisation: ph('Sunrise Soup Kitchen'),
      facts: [did('I served meals on Sundays and washed dishes')],
    }),
  },
  {
    id: 'gap-result-4',
    group: 'gap',
    gap: 'result',
    ask: 'result',
    words:
      'Member of the Film Club at Park College since 2022. I edit short films in DaVinci Resolve and run the camera.',
    ideal: note({
      title: ph('Member'),
      organisation: ph('Film Club'),
      start: when(2022, null, '2022'),
      facts: [
        did('I edit short films in DaVinci Resolve', ['DaVinci Resolve']),
        did('run the camera'),
      ],
    }),
  },
];
