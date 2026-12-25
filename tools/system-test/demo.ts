/**
 * `pnpm demo`: the whole product on one machine with made-up jobs, for a person to click through.
 *
 * It runs the system test's stack (T-728), so nothing in it can reach a real employer, Google or
 * model: the job boards and Gmail are fixtures on loopback, the AI is the scripted responder, and
 * the egress guard is loaded into every process. Each run starts from a fresh database and removes
 * it on exit.
 *
 *   pnpm demo           an account with a resume, matches, one draft to review and a triaged inbox
 *   pnpm demo --new     an account with nothing in it, to walk through onboarding
 *   pnpm demo --check   boot, seed, load Today, stop (exit 0 on success)
 */
import { fileURLToPath } from 'node:url';
import { checkSignedInToday } from '../dev/dev-stack.js';
import { bootSystem, type System } from './harness.js';
import { WEB } from './session.js';
import { connectGmail, type FixtureEmail } from './steps/gmail.js';
import {
  acceptAndDraft,
  jobsFound,
  onboard,
  postJobs,
  queued,
  type PostingSpec,
} from './steps/user.js';

const DEMO_EMAIL = 'demo@autopilot.test';
const NEW_EMAIL = 'new@autopilot.test';

export interface DemoOptions {
  readonly fresh: boolean;
  readonly check: boolean;
}

export function parseDemoArgs(argv: readonly string[]): DemoOptions {
  const unknown = argv.filter((a) => a !== '--new' && a !== '--check' && a !== '--');
  if (unknown.length > 0)
    throw new Error(`unknown option ${unknown.join(' ')}; use --new or --check`);
  return { fresh: argv.includes('--new'), check: argv.includes('--check') };
}

/** Companies from fiction. Titles sit near and far from the demo profile (Software Engineer). */
export const DEMO_POSTINGS: readonly PostingSpec[] = [
  {
    board: 'initrode',
    company: 'Initrode',
    jobs: [
      { id: '5001', title: 'Senior Software Engineer' },
      { id: '5002', title: 'Software Engineer, Billing' },
    ],
  },
  {
    board: 'northwind',
    company: 'Northwind',
    jobs: [
      { id: '5101', title: 'Software Engineer' },
      { id: '5102', title: 'Staff Software Engineer' },
    ],
  },
  {
    board: 'globex',
    company: 'Globex',
    jobs: [
      { id: '5201', title: 'Senior Software Engineer, Platform' },
      { id: '5202', title: 'Office Manager' },
    ],
  },
];

export const DEMO_EMAILS: readonly FixtureEmail[] = [
  {
    from: 'Initrode Recruiting <no-reply@greenhouse.io>',
    subject: 'Thank you for applying to Initrode',
    text: 'Hi, thank you for applying to Initrode. We have received your application and will review it.',
    authenticated: true,
  },
  {
    from: 'Hooli Recruiting <no-reply@greenhouse.io>',
    subject: 'Update on your application to Hooli',
    text: 'Thank you for your interest in Hooli. Unfortunately, we have decided to move forward with other candidates.',
    authenticated: true,
  },
];

const say = (line: string) => process.stdout.write(`[demo] ${line}\n`);

async function seedDemoUser(sys: System): Promise<void> {
  const { api } = await sys.signInAs(DEMO_EMAIL);
  say('importing a sample resume and confirming its facts');
  const user = await onboard(api, sys.pool, { first: 'Avery' });
  say('waiting for job matches');
  const queue = await queued(api, sys.pool, user.profileId, 3);
  const first = queue.items[0];
  if (first === undefined) throw new Error('the queue is empty');
  say('drafting one application');
  await acceptAndDraft(api, sys.pool, first.matchId);
  say('connecting the made-up inbox');
  await connectGmail(api, sys.fixtures.gmail);
  await api.inbox.gmail_mode_put({ body: { mode: 'active' } });
  for (const email of DEMO_EMAILS) sys.fixtures.gmail.addMessage(email);
}

async function main(argv: readonly string[]): Promise<number> {
  const opts = parseDemoArgs(argv);
  const stopped = new Promise<void>((resolve) => {
    process.once('SIGINT', () => {
      resolve();
    });
    process.once('SIGTERM', () => {
      resolve();
    });
  });
  say('starting (the first run takes a few minutes)');
  const sys = await bootSystem();
  try {
    for (const posting of DEMO_POSTINGS) await postJobs(sys.fixtures, sys.pool, posting);
    // A profile is matched once an hour, so every job has to be there before the profile is made.
    await jobsFound(sys.pool, DEMO_POSTINGS.flatMap((p) => p.jobs).length);
    // The dev sign-in signs in whoever was named last, so the browser gets the same account.
    if (opts.fresh) await sys.signInAs(NEW_EMAIL);
    else await seedDemoUser(sys);
    if (opts.check) await checkSignedInToday();
    else {
      say(`ready. Open ${WEB}/auth/login in your browser.`);
      say('If a page asks for a 6-digit code, type 123456. Press Ctrl+C here to stop.');
      await stopped;
    }
    say('stopping');
    return 0;
  } catch (err) {
    sys.dump();
    throw err;
  } finally {
    await sys.finish();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      process.stderr.write(`[demo] ${err instanceof Error ? err.message : 'failed'}\n`);
      process.exit(1);
    },
  );
}
