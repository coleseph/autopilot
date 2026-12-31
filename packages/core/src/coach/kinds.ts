import { INTERVIEW_KIND_IDS } from '@autopilot/contracts';

/**
 * The kinds of interview the coach knows (T-845, F-72). The four it began with (recruiter screen,
 * hiring manager, technical, onsite) and eight people now meet: recorded one-way video, an AI
 * interviewer, an online assessment, a take-home task, live coding, system design, a case and a
 * panel. Each kind has a reviewed pack: what to expect, how long, what is judged, drills for a plan
 * fitted to the days left, what to ask, and a practice mode. Pure content and rules; no model.
 *
 * Autopilot never answers an assessment or an interview for anyone (`refusalFor`).
 */

/** The same list the API and the database accept (contracts), so the three cannot drift. */
export const INTERVIEW_KINDS = INTERVIEW_KIND_IDS;
export type InterviewKind = (typeof INTERVIEW_KINDS)[number];

/** How the person practises this kind here. `none`: nothing to practise beyond reading the pack. */
export type KindPractice = 'spoken' | 'written' | 'timed_written' | 'none';

export interface Drill {
  readonly title: string;
  readonly minutes: number;
}

export interface KindPack {
  readonly kind: InterviewKind;
  readonly label: string;
  /** What happens, in a sentence or two, in plain words. */
  readonly expect: string;
  /** Typical length in minutes: [shortest, longest]. */
  readonly minutes: readonly [number, number];
  /** What the other side judges. */
  readonly judged: readonly string[];
  /** In the order to do them: a plan picks from the front. */
  readonly drills: readonly Drill[];
  /** What the person should ask (the employer, or the recruiter). */
  readonly ask: readonly string[];
  readonly practice: KindPractice;
  /** A machine (recorded video, an AI, an automatic test) scores this: the pack explains the rights. */
  readonly machine: boolean;
}

const pack = (p: KindPack): KindPack => p;

export const KIND_PACKS: Readonly<Record<InterviewKind, KindPack>> = {
  recruiter_screen: pack({
    kind: 'recruiter_screen',
    label: 'Recruiter screen',
    expect:
      'A short call with a recruiter: why you, why this role, what you want, pay range, timing and whether you can work where the job is.',
    minutes: [20, 30],
    judged: ['A clear story of your work', 'Interest in this role', 'Fit on pay, place and timing'],
    drills: [
      { title: 'Say your 90-second story out loud', minutes: 15 },
      { title: 'Write why this company and why this role in three lines', minutes: 10 },
      { title: 'Decide your pay range and your start date', minutes: 10 },
    ],
    ask: [
      'What are the steps after this call, and how long does each take?',
      'What does the team most need in the next six months?',
      'Is the pay range for this role set?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  hiring_manager: pack({
    kind: 'hiring_manager',
    label: 'Hiring manager',
    expect:
      'A conversation with the person you would work for: how you work, what you have owned, how you handle a hard case, and what they need.',
    minutes: [30, 60],
    judged: ['Ownership and results', 'How you work with others', 'Judgment on hard calls'],
    drills: [
      { title: 'Pick three stories from your own experience that fit the posting', minutes: 25 },
      { title: 'Say each story in under two minutes, with the result', minutes: 25 },
      { title: 'Read the team page and note two things to ask', minutes: 15 },
    ],
    ask: [
      'What would success look like in the first 90 days?',
      'What is the hardest part of this role right now?',
      'How does the team make decisions when people disagree?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  technical: pack({
    kind: 'technical',
    label: 'Technical interview',
    expect:
      'Questions about how you build and fix things in your field, from past work and from a problem you talk through with the interviewer.',
    minutes: [45, 60],
    judged: ['Depth in your field', 'How you reason aloud', 'How you handle what you do not know'],
    drills: [
      { title: 'List the systems or projects you can explain in depth', minutes: 20 },
      { title: 'Talk through one past problem: cause, choice, result', minutes: 25 },
      { title: 'Practise saying "I do not know, here is how I would find out"', minutes: 10 },
    ],
    ask: [
      'What does the team work on that is hardest to get right?',
      'How do you review and ship work here?',
      'What would you want a new person to fix first?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  onsite: pack({
    kind: 'onsite',
    label: 'Final round (onsite or virtual onsite)',
    expect:
      'Several interviews in one day, each with a different person: a mix of the kinds above, a lunch or a break, and a chance to ask about the team.',
    minutes: [180, 300],
    judged: [
      'Consistency across people',
      'Stamina and clarity late in the day',
      'Fit with the team',
    ],
    drills: [
      { title: 'Ask the recruiter who you will meet and what each round covers', minutes: 10 },
      { title: 'Prepare one story and one question for each person', minutes: 40 },
      { title: 'Plan the day: food, water, breaks, a quiet room if it is virtual', minutes: 10 },
    ],
    ask: [
      'Who will I meet, and what does each session cover?',
      'What happens after today, and when will I hear?',
      'Can I talk to someone who does this job now?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  one_way_video: pack({
    kind: 'one_way_video',
    label: 'Recorded one-way video',
    expect:
      'You see written questions and record an answer to each one on your own, with a short time to think and a limit on each answer. Nobody is there while you record.',
    minutes: [20, 45],
    judged: [
      'A clear answer inside the time limit',
      'Structure: point, example, result',
      'Calm, steady delivery on camera',
    ],
    drills: [
      { title: 'Test your camera, microphone, light and background', minutes: 10 },
      { title: 'Answer five common questions in 90 seconds each, timed', minutes: 25 },
      { title: 'Watch one recording back and cut the first and last sentence', minutes: 15 },
      { title: 'Read the instructions twice: retakes, limits, when it closes', minutes: 5 },
    ],
    ask: [
      'Will a person watch my recording, or is it scored by software first?',
      'How is it scored, and on what?',
      'Is there another way to take this step if I need one?',
      'Can I retake an answer, and how many times?',
    ],
    practice: 'timed_written',
    machine: true,
  }),
  ai_interviewer: pack({
    kind: 'ai_interviewer',
    label: 'AI interviewer',
    expect:
      'A program asks you questions by voice or chat and follows up on your answers. A person may read a summary later, or nobody may.',
    minutes: [15, 40],
    judged: [
      'Specific answers with an example',
      'Answering the question that was asked',
      'Clear, complete sentences',
    ],
    drills: [
      { title: 'Practise answering with one specific example each time', minutes: 25 },
      { title: 'Practise a follow-up: "what was your part, what happened next?"', minutes: 15 },
      { title: 'Test your connection, microphone and a quiet room', minutes: 10 },
      { title: 'Read what the invitation says about recording and your data', minutes: 5 },
    ],
    ask: [
      'Is a person reviewing the result, and when?',
      'How is it scored, and which parts count?',
      'Is there an alternative to the AI format, for example a call with a person?',
      'How long is the recording kept, and who can see it?',
    ],
    practice: 'spoken',
    machine: true,
  }),
  online_assessment: pack({
    kind: 'online_assessment',
    label: 'Online assessment',
    expect:
      'A timed test you take on your own on a website: questions on skills, logic, a language, or code. It is often scored by the system before a person sees it.',
    minutes: [30, 120],
    judged: [
      'Correct answers in the time',
      'Working under a clock',
      'Following the rules of the test',
    ],
    drills: [
      { title: 'Read the rules: time, tools allowed, retakes, what counts', minutes: 10 },
      { title: 'Do one timed practice set of the same type', minutes: 45 },
      { title: 'Review what you missed and why', minutes: 20 },
      { title: 'Check your computer, browser and connection, and your room', minutes: 10 },
    ],
    ask: [
      'What does the test cover, and how long is it?',
      'Is it scored by software, a person, or both?',
      'Is there an adjustment, extra time or an alternative, if I need one?',
    ],
    practice: 'timed_written',
    machine: true,
  }),
  take_home: pack({
    kind: 'take_home',
    label: 'Take-home task',
    expect:
      'A piece of work you do on your own time and send back: a small project, an analysis, a plan or a writing sample, usually with a deadline of a few days.',
    minutes: [120, 480],
    judged: [
      'The result and how clear it is',
      'Your choices and why',
      'Whether you kept to the brief and the time',
    ],
    drills: [
      { title: 'Read the brief and write down what is asked and what is not', minutes: 15 },
      { title: 'Ask any question you need answered, early', minutes: 10 },
      { title: 'Plan the hours you will spend and stop at the limit given', minutes: 15 },
      {
        title: 'Write a short note on your choices, assumptions and what you would do next',
        minutes: 30,
      },
    ],
    ask: [
      'How long should this take, and is there a firm limit?',
      'Will you pay for the time, and who will see my work?',
      'Can I use the work again, and who owns it?',
    ],
    practice: 'none',
    machine: false,
  }),
  coding: pack({
    kind: 'coding',
    label: 'Live coding',
    expect:
      'You solve a programming problem while an engineer watches, in a shared editor, and talk about your choices as you go.',
    minutes: [45, 60],
    judged: [
      'A working solution',
      'Talking through your thinking',
      'Testing and fixing your own code',
    ],
    drills: [
      {
        title: 'Solve two problems of your usual level, out loud, in the language you will use',
        minutes: 60,
      },
      {
        title: 'Practise starting: restate the problem, give an example, say your plan',
        minutes: 20,
      },
      {
        title: 'Practise testing your code with a small case before you say you are done',
        minutes: 15,
      },
      { title: 'Set up the editor or the shared tool you will use', minutes: 10 },
    ],
    ask: [
      'Which language and tools can I use, and can I look things up?',
      'What does the team value most in this round?',
      'How do you work together on code day to day?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  system_design: pack({
    kind: 'system_design',
    label: 'System design',
    expect:
      'You design a larger system from a short description on a whiteboard or a shared page, make choices, and defend them as the interviewer adds limits.',
    minutes: [45, 60],
    judged: [
      'Asking what the system must do first',
      'Sound choices and trade-offs',
      'Spotting what could fail',
    ],
    drills: [
      { title: 'Design one system you know, start to end, in 40 minutes', minutes: 45 },
      { title: 'Practise the first five minutes: needs, size, limits', minutes: 20 },
      { title: 'List the trade-offs for three choices you often make', minutes: 20 },
      { title: 'Say how each part could fail and what you would watch', minutes: 15 },
    ],
    ask: [
      'What does the team run today, and what is hardest about it?',
      'How does the team decide between two designs?',
      'What failed recently, and what did you change?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  case: pack({
    kind: 'case',
    label: 'Case interview',
    expect:
      'You get a business problem, ask questions, structure it, work through the numbers and give a recommendation, with the interviewer guiding you.',
    minutes: [30, 60],
    judged: ['A clear structure', 'Sound numbers and logic', 'A recommendation with reasons'],
    drills: [
      { title: 'Do two cases out loud: structure first, then numbers', minutes: 60 },
      { title: 'Practise mental math: percentages, growth, margins', minutes: 20 },
      { title: 'Practise closing: recommendation, two reasons, one risk', minutes: 15 },
    ],
    ask: [
      'What kind of problems does the team work on?',
      'How do people here move from analysis to a decision?',
      'What do you wish more candidates did in cases?',
    ],
    practice: 'spoken',
    machine: false,
  }),
  panel: pack({
    kind: 'panel',
    label: 'Panel interview',
    expect:
      'Several people interview you at once, taking turns with questions. Each may care about a different part of the job.',
    minutes: [45, 90],
    judged: [
      'Answering everyone, not only the asker',
      'Staying clear under many questions',
      'Fit with the group',
    ],
    drills: [
      { title: 'Learn each panelist: role, work, what they likely care about', minutes: 20 },
      { title: 'Practise answering with eye contact or camera across the group', minutes: 20 },
      { title: 'Prepare one question for each person', minutes: 15 },
    ],
    ask: [
      'How does the panel decide together after the interview?',
      'What does each of you work on with this role?',
      'What would you like to see in the first months?',
    ],
    practice: 'spoken',
    machine: false,
  }),
};

/** The plan lengths the coach offers: the days left, rounded down to one of these. */
export const PLAN_DAYS = [1, 3, 7] as const;
export type PlanDays = (typeof PLAN_DAYS)[number];

export interface PlanStep {
  /** 1 is the first day of the plan, the last number is the day before the interview. */
  readonly day: number;
  readonly title: string;
  readonly minutes: number;
}

/** The plan length for the days left: today only, up to three days, or a week. */
export function planDaysFor(daysLeft: number): PlanDays {
  if (!Number.isFinite(daysLeft) || daysLeft < 3) return 1;
  return daysLeft < 7 ? 3 : 7;
}

const CLOSING: Drill = { title: 'Rest, and read your notes once more', minutes: 15 };

/**
 * A prep plan for one kind fitted to the days left: the drills in order, spread over the days, with
 * the last day kept light. A day is at most 90 minutes. The same input always gives the same plan.
 */
export function planFor(kind: InterviewKind, daysLeft: number): readonly PlanStep[] {
  const days = planDaysFor(daysLeft);
  const drills = [...KIND_PACKS[kind].drills];
  const steps: PlanStep[] = [];
  if (days === 1) {
    let used = 0;
    for (const d of drills) {
      if (used + d.minutes > 90) continue;
      steps.push({ day: 1, ...d });
      used += d.minutes;
    }
    return steps;
  }
  const work = days - 1;
  drills.forEach((d, i) => {
    steps.push({ day: Math.min(work, 1 + Math.floor((i * work) / drills.length)), ...d });
  });
  steps.push({ day: days, ...CLOSING });
  return steps;
}

/** The questions the person should put to the employer; for a machine-scored step, the rights too. */
export function employerQuestions(kind: InterviewKind): readonly string[] {
  return KIND_PACKS[kind].ask;
}

/** How to ask for an adjustment (extra time, another format) for a machine-scored step. */
export const ACCOMMODATION_NOTE =
  'You can ask for an adjustment, such as extra time, a different format or a call with a person, before the step. Write to the recruiter or the address in the invitation, name the step, say what you need, and keep the reply. You do not have to explain a medical reason in detail; say that you need an adjustment.';

/** What the coach says about taking a step for you. Shown on every machine-scored kind. */
export const NO_PROXY_NOTE =
  'Autopilot never answers an assessment or an interview for you. It helps you prepare, and you take every live step yourself.';

export function isInterviewKind(v: string): v is InterviewKind {
  return (INTERVIEW_KINDS as readonly string[]).includes(v);
}
