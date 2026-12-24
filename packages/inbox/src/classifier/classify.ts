/**
 * Email classifier (T-502): rules first, then the `classifyEmail` model route only when rules can't
 * decide, then deterministic guards. The result carries no subject or body text, so nothing
 * returned here can store a body (D-16).
 */
import type { EmailCategory } from '@autopilot/llm-gateway';
import { classifyEmail, type Gateway } from '@autopilot/llm-gateway';
import * as z from 'zod/v4';
import { GMAIL_AUTHSERV_ID, isSenderAuthenticated } from './auth.js';
import { findCues } from './cues.js';
import { isAtsDomain, isAtsLookalike, linksIn, senderDomainOf } from './domains.js';
import { minimizeBody, minimizeSubject } from './minimize.js';
import { normalizeForRules } from './normalize.js';
import { decideAction, type EmailAction } from './policy.js';
import { decideByRules } from './rules.js';

export const EmailMessage = z.strictObject({
  /** The From header as received. */
  from: z.string().min(1).max(1_000),
  subject: z.string().max(10_000),
  /** Plain-text body (T-504 converts HTML). */
  text: z.string().max(500_000),
  /** Every Authentication-Results header, in order. */
  authenticationResults: z.array(z.string().max(10_000)).max(50),
});
export type EmailMessage = z.infer<typeof EmailMessage>;

export interface ModelInput {
  readonly senderDomain: string;
  readonly senderAuthenticated: boolean;
  readonly subject: string;
  readonly body: string;
}
export interface ModelVerdict {
  readonly category: EmailCategory;
  readonly confidence: number;
}
export type EmailModel = (input: ModelInput) => Promise<ModelVerdict>;

export type Signal =
  | 'veto_protected'
  | 'ats_unauthenticated'
  | 'ats_lookalike'
  | 'model_failed'
  | 'no_model'
  | 'bad_sender';

export interface EmailClassification {
  readonly category: EmailCategory;
  readonly confidence: number;
  readonly method: 'rule' | 'model' | 'none';
  readonly ruleId: string | null;
  readonly action: EmailAction;
  readonly senderDomain: string | null;
  readonly authenticated: boolean;
  readonly trustedAts: boolean;
  readonly signals: readonly Signal[];
}

export interface ClassifierOptions {
  /** Absent or null: rules only; undecided mail stays untouched. */
  readonly model?: EmailModel | null;
  readonly authservId?: string;
}

const UNTOUCHED = { category: 'other', confidence: 0, action: 'none' } as const;

/** Who sent it and whether that can be trusted; the signals are what the checks noticed. */
function senderChecks(msg: EmailMessage, opts: ClassifierOptions) {
  const signals: Signal[] = [];
  const senderDomain = senderDomainOf(msg.from);
  if (senderDomain === null) signals.push('bad_sender');
  const authenticated =
    senderDomain !== null &&
    isSenderAuthenticated(
      msg.authenticationResults,
      senderDomain,
      opts.authservId ?? GMAIL_AUTHSERV_ID,
    );
  const ats = senderDomain !== null && isAtsDomain(senderDomain);
  if (ats && !authenticated) signals.push('ats_unauthenticated');
  if (senderDomain !== null && isAtsLookalike(senderDomain)) signals.push('ats_lookalike');
  return { senderDomain, authenticated, ats, signals };
}

/**
 * The model can never hide mail that carries an interview, assessment or offer cue (AC 1),
 * and never picks verification handling (rules own that category).
 */
function vetoVerdict(
  verdict: ModelVerdict,
  protectedCue: boolean,
  signals: Signal[],
): ModelVerdict {
  let { category, confidence } = verdict;
  if ((category === 'rejection' || category === 'auto_ack') && protectedCue) {
    signals.push('veto_protected');
    category = 'other';
    confidence = 0;
  }
  if (category === 'verification_code') confidence = Math.min(confidence, 0.5);
  return { ...verdict, category, confidence };
}

export async function classifyMessage(
  raw: EmailMessage,
  opts: ClassifierOptions = {},
): Promise<EmailClassification> {
  const msg = EmailMessage.parse(raw);
  const { senderDomain, authenticated, ats, signals } = senderChecks(msg, opts);

  const text = normalizeForRules(`${msg.subject}\n${msg.text}`);
  const cues = findCues(text, linksIn(msg.text));
  const protectedCue = cues.protected !== null;
  const base = { senderDomain, authenticated, trustedAts: ats && authenticated };

  const rule = decideByRules(cues);
  if (rule !== null) {
    return {
      ...base,
      ...rule,
      method: 'rule',
      action: decideAction(rule.category, rule.confidence, { authenticated, protectedCue }),
      signals,
    };
  }

  if (!opts.model || senderDomain === null) {
    signals.push(opts.model ? 'bad_sender' : 'no_model');
    return { ...base, ...UNTOUCHED, method: 'none', ruleId: null, signals: dedupe(signals) };
  }

  let verdict: ModelVerdict;
  try {
    verdict = await opts.model({
      senderDomain,
      senderAuthenticated: authenticated,
      subject: minimizeSubject(msg.subject),
      body: minimizeBody(msg.text),
    });
  } catch {
    signals.push('model_failed');
    return { ...base, ...UNTOUCHED, method: 'none', ruleId: null, signals };
  }

  const { category, confidence } = vetoVerdict(verdict, protectedCue, signals);
  return {
    ...base,
    category,
    confidence,
    method: 'model',
    ruleId: null,
    action: decideAction(category, confidence, { authenticated, protectedCue }),
    signals,
  };
}

function dedupe<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

/** The production model: the gateway's `classifyEmail` route, run as the mailbox owner. */
export function createGatewayEmailModel(gateway: Gateway, userId: string): EmailModel {
  return async (input) => {
    const res = await gateway.run(classifyEmail, { userId }, input);
    return res.output;
  };
}
