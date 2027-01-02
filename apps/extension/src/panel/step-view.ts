/**
 * What the side panel says about filling a step on a system where the person sends (T-754 part 4,
 * mock-up page 14). Pure: background replies in, fixed strings out. Every reply is parsed here, so
 * a malformed one shows a fixed message. The field labels in a fill's reply are page text: they
 * are shown with `textContent` only, capped, and never sent anywhere.
 */
import { z } from 'zod';

export const StepStateReply = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('not_yet'), system: z.string().max(40) }),
  z.object({
    kind: z.literal('ask'),
    system: z.string().max(40),
    origins: z.array(z.string().max(300)).min(1).max(5),
  }),
  z.object({
    kind: z.literal('ready'),
    system: z.string().max(40),
    watching: z.boolean(),
    askSent: z.boolean(),
  }),
]);
export type StepStateReply = z.infer<typeof StepStateReply>;

const Yours = z.object({
  label: z.string().max(200),
  required: z.boolean(),
  why: z.string().max(20),
});
const count = z.number().int().nonnegative().max(1000);
export const StepPressReply = z.union([
  z.object({
    ok: z.literal(true),
    status: z.enum(['filled', 'page_moved']),
    counts: z.object({ filled: count, hadSomething: count, yours: count, never: count }),
    yours: z.array(Yours).max(50),
  }),
  z.object({ ok: z.literal(false), reason: z.string().max(40) }),
]);

const SYSTEM_NAME: Readonly<Record<string, string>> = {
  smartrecruiters: 'SmartRecruiters',
  workable: 'Workable',
  paylocity: 'Paylocity',
  workday: 'Workday',
  taleo: 'Taleo',
  oracle_recruiting: 'Oracle Recruiting',
  icims: 'iCIMS',
};
const nameOf = (system: string) => SYSTEM_NAME[system] ?? 'this site';

export const STEP_TEXT = {
  notYet: (system: string) =>
    `Autopilot does not fill forms on ${nameOf(system)} yet. Open the application in Autopilot to copy your answers.`,
  ask: (system: string) =>
    `On ${nameOf(system)} you send the application yourself. Autopilot can type your saved answers into the step on screen when you press Fill this step. It never presses Next, Save or Submit.`,
  askNote:
    'Your browser will ask to let Autopilot read and change your data on this site. That is how the browser words it: Autopilot acts only when you press Fill this step.',
  ready:
    'Press Fill this step to type your saved answers into the fields on screen. Then read them and press the site’s own Next or Submit.',
  notice:
    'This site may save what is typed with the employer before you press Submit. Press only if you want to apply here. Questions on race, gender, disability, veteran status, criminal record and birth date are never filled here: they are yours to answer.',
  watching:
    'Watching this tab for the site’s confirmation page. Nothing more is filled without a press.',
  askSent: 'We did not see the site confirm it. Did you send this application?',
  reported: 'Opened your application in Autopilot: press "I sent it myself" there to save it.',
  notYetSent: 'Nothing was changed. Press Fill this step again on the next step.',
  unsure: 'Nothing was changed. Check your email or the site for a confirmation.',
  stopped: 'Stopped. Autopilot will not fill or watch this tab.',
  allowRefused:
    'Without the site’s permission Autopilot cannot fill here. Your answers are in the app to copy.',
  failed: 'Something went wrong. Try again.',
} as const;

const REFUSAL: Readonly<Record<string, string>> = {
  no_access: 'Press the Autopilot button in the toolbar on the form, then try again.',
  not_here: 'This page is not a form Autopilot fills.',
  not_yet: 'Autopilot does not fill forms on this site yet.',
  no_permission: 'Allow Autopilot on this site first.',
  page_gone: 'The page changed. Press Fill this step again.',
  not_paired: 'Connect Autopilot to your account first.',
  outdated: 'Update the extension to fill forms.',
  not_a_form: 'This page is not a form Autopilot fills.',
  switch_off: 'Filling is not turned on for this site yet. Your answers are in the app to copy.',
  no_application: 'You have no approved application for this job. Open it from Autopilot.',
  not_ready: 'Approve this application in Autopilot first.',
  duplicate_applied: 'You already sent an application for this role.',
  check_seen:
    'This site showed a check for a person, so Autopilot will not fill this application. Your answers are in the app to copy.',
  check:
    'This site is showing a check for a person. Autopilot stopped and will not fill this application again. Your answers are in the app to copy.',
  session_ended: 'This fill ended. Press Fill this step to start again.',
  notice_unread: 'Read the notice first.',
  wrong_place: 'This page is not the job you opened. Nothing was filled.',
  account: 'This is a sign-in page. Sign in yourself; Autopilot fills nothing here.',
  confirmation: 'This is the site’s confirmation page. Nothing to fill.',
  unknown: 'Autopilot does not recognise this page as a step of the form. Nothing was filled.',
  no_session: 'Press Fill this step first.',
};

export function refusalText(reason: string): string {
  return REFUSAL[reason] ?? STEP_TEXT.failed;
}

export function stepStateOf(raw: unknown): StepStateReply {
  const r = StepStateReply.safeParse(raw);
  return r.success ? r.data : { kind: 'none' };
}

export interface PressView {
  readonly notice: boolean;
  readonly status: string;
  readonly yours: readonly string[];
}

const WHY: Readonly<Record<string, string>> = {
  never: 'never filled by Autopilot',
  sensitive: 'yours to answer',
  moves_on: 'it moves the page on',
  ambiguous: 'not clear which answer',
  file_here: 'attach it yourself',
  unknown: 'yours to answer',
};

export function pressViewOf(raw: unknown): PressView {
  const r = StepPressReply.safeParse(raw);
  if (!r.success) return { notice: false, status: STEP_TEXT.failed, yours: [] };
  if (!r.data.ok)
    return r.data.reason === 'notice'
      ? { notice: true, status: STEP_TEXT.notice, yours: [] }
      : { notice: false, status: refusalText(r.data.reason), yours: [] };
  const { counts } = r.data;
  const moved = r.data.status === 'page_moved' ? ' The page moved on, so we stopped.' : '';
  const status =
    `Filled ${String(counts.filled)}. There was something in ${String(counts.hadSomething)} already. ` +
    `${String(counts.yours + counts.never)} are yours to answer.${moved} Read them, then press the site’s own Next or Submit.`;
  const yours = r.data.yours.map(
    (y) =>
      `${y.label === '' ? 'A field' : y.label}${y.required ? ' (required)' : ''}: ${WHY[y.why] ?? WHY.unknown}`,
  );
  return { notice: false, status, yours };
}
