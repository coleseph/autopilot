import { describe, expect, it } from 'vitest';
import type { InterviewKind } from '@autopilot/contracts';
import { suggestKind } from './kind.js';

type Fixture = readonly [InterviewKind | null, string, string];

/** 40 invitations, labelled by hand: subject, then the line of the body that names the kind. */
const FIXTURES: readonly Fixture[] = [
  [
    'one_way_video',
    'Your one-way video interview with Acme',
    'Record your answers to five questions at your own pace.',
  ],
  ['one_way_video', 'Next step: HireVue', 'Please complete your HireVue interview by Friday.'],
  [
    'one_way_video',
    'Recorded interview for Product Manager',
    'You will see each question and record a response of up to 2 minutes.',
  ],
  [
    'one_way_video',
    'Complete your on-demand video interview',
    'Use a laptop with a camera. You can start any time before Monday.',
  ],
  [
    'ai_interviewer',
    'Interview with our AI interviewer',
    'Our AI interviewer will ask you a few questions by voice, about 20 minutes.',
  ],
  [
    'ai_interviewer',
    'Your AI-led screening',
    'This is an AI-powered interview. A summary goes to the hiring team.',
  ],
  [
    'ai_interviewer',
    'Meet your virtual interviewer',
    'Start the conversation with our virtual interviewer whenever you like.',
  ],
  [
    'ai_interviewer',
    'Schedule: AI interview',
    'The AI interview takes about 15 minutes and happens in your browser.',
  ],
  [
    'online_assessment',
    'Online assessment for Software Engineer',
    'Use the assessment link below. You have 90 minutes once you start.',
  ],
  [
    'online_assessment',
    'Please complete the Codility test',
    'The Codility test has two tasks and takes 60 minutes.',
  ],
  [
    'online_assessment',
    'HackerRank challenge from Globex',
    'You are invited to a HackerRank test: three problems, 75 minutes.',
  ],
  [
    'online_assessment',
    'Next step in your application',
    'Complete the cognitive assessment within 5 days.',
  ],
  [
    'online_assessment',
    'CodeSignal general assessment',
    'Take the CodeSignal assessment in one sitting of 70 minutes.',
  ],
  [
    'take_home',
    'Take-home exercise',
    'Attached is a take-home exercise. We expect about 3 hours of work.',
  ],
  [
    'take_home',
    'Next steps: work sample',
    'Please send us a work sample based on the brief, within 4 days.',
  ],
  [
    'take_home',
    'Your take home project',
    'Submit your solution within 72 hours of receiving this email.',
  ],
  [
    'take_home',
    'Homework assignment for the analyst role',
    'This homework assignment is a short analysis of the attached data.',
  ],
  [
    'system_design',
    'System design interview',
    'In this round we will do a system design discussion on a shared page.',
  ],
  [
    'system_design',
    'Interview: architecture round',
    'The architecture round is a 60 minute design conversation.',
  ],
  [
    'system_design',
    'Your system design round on Tuesday',
    'Prepare to talk about scaling a service you know.',
  ],
  ['coding', 'Live coding interview', 'This is a live coding session in CoderPad, 45 minutes.'],
  [
    'coding',
    'Coding interview with Priya',
    'Priya will run a coding interview. Bring your questions too.',
  ],
  ['coding', 'Pair programming session', 'We will do some pair programming on a small problem.'],
  [
    'case',
    'Case interview scheduled',
    'Your case interview with the consulting team is on Thursday.',
  ],
  [
    'case',
    'Business case round',
    'The business case round lasts 40 minutes and starts with a market sizing question.',
  ],
  [
    'panel',
    'Panel interview Friday',
    'You will meet a panel of four people from product and design.',
  ],
  ['panel', 'Interview with the team', 'Please plan to meet the team for a panel interview.'],
  [
    'onsite',
    'Your onsite interview schedule',
    'The onsite starts at 9am with a tour and ends at 3pm.',
  ],
  [
    'onsite',
    'Final round invitation',
    'We would like to invite you to the final round, a virtual onsite.',
  ],
  ['onsite', 'Interview loop details', 'Your interview loop has five sessions across one day.'],
  [
    'technical',
    'Technical interview with Dan',
    'Dan is a staff engineer and will run the technical interview.',
  ],
  [
    'technical',
    'Tech screen',
    'This tech screen is a 45 minute conversation about your past work.',
  ],
  [
    'technical',
    'Technical phone screen',
    'A technical phone screen with one of our engineers, 30 minutes.',
  ],
  [
    'hiring_manager',
    'Meet the hiring manager',
    'Next you will speak with the hiring manager, Sam, for 30 minutes.',
  ],
  [
    'hiring_manager',
    'Interview with your future manager',
    'You will meet your future manager on a video call.',
  ],
  [
    'recruiter_screen',
    'Phone screen with a recruiter',
    'A recruiter will call you for a phone screen of 20 minutes.',
  ],
  ['recruiter_screen', 'Intro call', 'Let us set up an intro call to get to know you.'],
  [
    'recruiter_screen',
    'Quick chat about the role',
    'Can we find a quick chat this week about the open position?',
  ],
  [null, 'Thanks for applying', 'We received your application and will be in touch.'],
  [null, 'Lunch on Friday?', 'Are you free for lunch? Bring your appetite.'],
  [null, 'Your offer letter', 'Please review the attached offer and sign by Monday.'],
];

describe('T-845 AC 2: the suggested kind is right at least 90% of the time', () => {
  it('has 40 labelled invitations or more', () => {
    expect(FIXTURES.length).toBeGreaterThanOrEqual(40);
  });

  it('is right on at least 90% of them', () => {
    const wrong = FIXTURES.filter(([want, subject, text]) => suggestKind(subject, text) !== want);
    expect(wrong.map(([w, s]) => `${s} -> ${String(w)}`)).toEqual([]);
    expect(1 - wrong.length / FIXTURES.length).toBeGreaterThanOrEqual(0.9);
  });

  it('prefers the specific kind: a recorded video from a recruiter is a recorded video', () => {
    expect(suggestKind('Recruiter screen', 'This is a one-way video interview.')).toBe(
      'one_way_video',
    );
    expect(suggestKind('Technical interview', 'It is a system design round.')).toBe(
      'system_design',
    );
  });

  it('reads only a bounded amount of text', () => {
    const long = `${'x'.repeat(30_000)} one-way video`;
    expect(suggestKind('', long)).toBeNull();
  });
});
