/**
 * Rules first (T-502). A rule decides only when it is certain; anything else goes to the model route
 * (or stays untouched when no model is configured). Order matters: verification codes are decided
 * before anything else and never reach a model (TM-INB-05).
 */
import type { EmailCategory } from '@autopilot/llm-gateway';
import type { Cues } from './cues.js';

export interface RuleDecision {
  readonly category: EmailCategory;
  readonly confidence: number;
  readonly ruleId: string;
}

export function decideByRules(c: Cues): RuleDecision | null {
  if (c.verification !== null)
    return { category: 'verification_code', confidence: 1, ruleId: 'verification' };
  // Mixed signals ("not this role, but let's talk about another") go to the model, guarded by the veto.
  if (c.rejection === null) {
    if (c.assessment !== null)
      return { category: 'assessment_action', confidence: 1, ruleId: 'assessment' };
    if (c.interview !== null)
      return { category: 'interview_scheduling', confidence: 1, ruleId: 'interview' };
  }
  if (c.protected !== null) return null;
  if (c.rejection !== null) return { category: 'rejection', confidence: 0.95, ruleId: 'rejection' };
  if (c.autoAck !== null) return { category: 'auto_ack', confidence: 0.95, ruleId: 'auto_ack' };
  return null;
}
