/**
 * Support console routes: employer jobs the listing worker held (T-968 part 4b, docs/design/T-968.md
 * section 5). An administrator reads what the checks matched and either lets the job through, which
 * runs every check once more, or sends it back to the employer as a draft. Either needs a fresh key
 * touch tied to this job, this revision, the decision and the reason. A job whose question is refused
 * by the register has no "let through" here, and the database function refuses it too.
 */
import {
  HELD_JOB_REASONS,
  HoldCodeSchema,
  UNCLEARABLE_HOLDS,
  type HeldJobDecision,
} from '@autopilot/contracts/employer';
import { FormSchemaSchema } from '@autopilot/ats-core';
import type { HeldJobRow } from '@autopilot/db/support';
import { descriptionAsks, registerPlaces } from '@autopilot/intents/employer';
import { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { html, raw, type Raw } from '../html.js';
import type { AdminEnv, Ctx } from './env.js';
import { stepUpOptions, stepUpVerify, type StepUp } from './step-up.js';
import { layout } from './views.js';

const PAGE = 50;

const CODE_TEXT: Readonly<Record<string, string>> = {
  blocked_question: 'A question the register refuses, or a rewording of one',
  flag_without_reason: 'A question that needs a reason and has none',
  form_mismatch: 'The stored form is not one our compiler makes. Look for tampering.',
  near_blocked_question: 'A question close to a refused one',
  description_asks_blocked: 'The job text asks for something a form may not ask',
  scam_score: 'The scam score is at the limit',
  company_name_in_use: 'Another company already has this name, and none has this domain',
};
const REASON_TEXT: Readonly<Record<string, string>> = {
  question_is_fine: 'The question asks something else',
  text_is_fine: 'The job text does not ask for it',
  not_a_scam: 'The company and job are real',
  company_confirmed: 'This organisation is that company, or shares its name lawfully',
  refused_question: 'The question must go',
  text_needs_change: 'The job text must change',
  looks_like_a_scam: 'It looks like a scam',
  company_not_confirmed: 'We could not confirm the company',
};

const Finding = z.object({
  code: HoldCodeSchema,
  rule: z.string().max(80).optional(),
  field: z.string().max(80).optional(),
});

/** The question or sentence behind each finding, worked out again from the text: only codes are stored. */
function matchedText(job: HeldJobRow): (f: z.infer<typeof Finding>) => string {
  const form = FormSchemaSchema.safeParse(job.schema);
  const labels = new Map(
    (form.success ? form.data.fields : []).map((f) => [
      f.key,
      [f.label, f.description, ...f.options.map((o) => o.label)].filter(Boolean).join(' / '),
    ]),
  );
  const asks = new Map(
    descriptionAsks(job.description, registerPlaces(job)).map((a) => [a.rule, a.sentence]),
  );
  return (f) => {
    if (f.field !== undefined) return labels.get(`custom_${f.field}`) ?? '';
    return f.code === 'description_asks_blocked' ? (asks.get(f.rule ?? '') ?? '') : '';
  };
}

function findingRows(job: HeldJobRow): Raw[] {
  const parsed = z.array(Finding).safeParse(job.findings);
  const found = parsed.success ? parsed.data : [];
  const text = matchedText(job);
  // A code with no finding still shows: a job held before findings were kept, or an edited one.
  const bare = job.holdCodes
    .filter((c) => !found.some((f) => f.code === c))
    .map((code) => ({ code }));
  return [...found, ...bare].map(
    (f) =>
      html`<tr>
        <td>${CODE_TEXT[f.code] ?? f.code}</td>
        <td>${'rule' in f ? (f.rule ?? '') : ''}</td>
        <td>${'rule' in f || 'field' in f ? text(f as z.infer<typeof Finding>) : ''}</td>
      </tr>`,
  );
}

const clearable = (job: HeldJobRow): boolean =>
  job.holdCodes.length > 0 &&
  job.holdCodes.every((c) => {
    const code = HoldCodeSchema.safeParse(c);
    return code.success && !UNCLEARABLE_HOLDS.has(code.data);
  });

const decideForm = (job: HeldJobRow, decision: HeldJobDecision, button: string): Raw =>
  html`<div
    class="held-form"
    data-job="${job.id}"
    data-revision="${job.revision}"
    data-decision="${decision}"
  >
    <label
      >Reason
      <select>
        ${HELD_JOB_REASONS[decision].map(
          (r) => html`<option value="${r}">${REASON_TEXT[r] ?? r}</option>`,
        )}
      </select></label
    >
    <button type="button" class="held-decide">${button}</button>
  </div>`;

function jobSection(job: HeldJobRow): Raw {
  const pay = job.pay;
  return html`<section>
    <h2>${job.title}</h2>
    <p>
      ${job.orgName} · ${job.domain ?? 'no verified domain'}
      ${job.verified ? '' : ' · not verified now, so it stays unlisted whatever you decide'} ·
      ${job.places.map((p) => p.name).join(', ')} ${job.remotePolicy} ·
      ${pay === null ? 'no pay' : `${pay.currency} ${pay.min} to ${pay.max} per ${pay.period}`} ·
      waiting since ${job.heldSince.toISOString()}
    </p>
    <table>
      <tr>
        <th>Held for</th>
        <th>Rule or signal</th>
        <th>What it matched</th>
      </tr>
      ${findingRows(job)}
    </table>
    <details>
      <summary>The job text</summary>
      <pre>${job.description}</pre>
    </details>
    ${
      clearable(job)
        ? decideForm(job, 'clear', 'Let it through')
        : html`<p class="note">This job can only go back to the employer.</p>`
    }
    ${decideForm(job, 'send_back', 'Send it back')}
  </section>`;
}

async function getJobChecks(env: AdminEnv, req: FastifyRequest, reply: FastifyReply) {
  const ctx: Ctx | null = await env.guard(req, reply, 'admin');
  if (ctx === null) return reply;
  const jobs = await env.staffTx((tx) => tx.listHeldJobs(ctx.staff.staffId, PAGE));
  const body = html`<meta name="csrf" content="${ctx.session.csrf}" />
    <div>
      <h1>Employer jobs waiting for us</h1>
      <p class="note">
        The checks held these jobs, and none of them is shown to candidates. "Let it through" runs
        every check once more with the listed ones allowed for this text and form only. "Send it
        back" makes the job a draft, and the employer sees what it was held for. Your name and the
        reason are recorded.
      </p>
      <p id="status" class="note"></p>
      ${jobs.length === 0 ? html`<p>None.</p>` : raw('')} ${jobs.map(jobSection)}
      ${
        jobs.length === PAGE
          ? html`<p class="note">Only the ${PAGE} longest waiting are shown.</p>`
          : raw('')
      }
    </div>`;
  return env.send(
    reply,
    200,
    layout(ctx, 'Employer jobs waiting for us', body, '/static/admin.js'),
  );
}

const DecideBody = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('clear'),
    jobId: z.uuid(),
    revision: z.number().int().positive(),
    reason: z.enum(HELD_JOB_REASONS.clear),
  }),
  z.object({
    decision: z.literal('send_back'),
    jobId: z.uuid(),
    revision: z.number().int().positive(),
    reason: z.enum(HELD_JOB_REASONS.send_back),
  }),
]);

const DECIDE: StepUp<z.infer<typeof DecideBody>> = {
  name: 'held_job',
  allowed: (_env, ctx) => ctx.staff.role === 'admin',
  parse(body) {
    const p = DecideBody.safeParse(body);
    return p.success ? p.data : null;
  },
  bind: (b) => `held-job:${b.jobId}:${b.revision}:${b.decision}:${b.reason}`,
  async run(tx, actor, b) {
    const result = await tx.decideHeldJob(actor, b);
    if (result === 'stale') return 409;
    return result === 'not_clearable' ? 403 : undefined;
  },
};

export function registerJobChecks(app: FastifyInstance, env: AdminEnv): void {
  app.get('/job-checks', (req, reply) => getJobChecks(env, req, reply));
  const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  app.post('/job-checks/decide/options', (req, reply) => stepUpOptions(DECIDE, env, req, reply));
  app.post('/job-checks/decide/verify', limited, (req, reply) =>
    stepUpVerify(DECIDE, env, req, reply),
  );
}
