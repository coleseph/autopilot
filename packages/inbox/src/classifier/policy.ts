/**
 * From a category to what T-504 may do with the message (T-502). Only labels and archive exist; mail
 * is never deleted. Interview and assessment mail is never archived; verification codes are never
 * touched (TM-INB-05); unauthenticated senders are never archived (AB-12); low confidence leaves
 * the message untouched (AC 3).
 */
import type { EmailCategory } from '@autopilot/llm-gateway';

export type EmailAction = 'none' | 'label' | 'label_archive';

export const THRESHOLDS = {
  /** rejection and auto_ack: archive at or above this, when the sender is authenticated. */
  archive: 0.9,
  /** rejection and auto_ack: label only, at or above this. */
  label: 0.7,
  /** interview and assessment: label at or above this (labels never hide mail, so this is low). */
  protectedLabel: 0.5,
  recruiterLabel: 0.8,
} as const;

export function decideAction(
  category: EmailCategory,
  confidence: number,
  opts: { authenticated: boolean; protectedCue: boolean },
): EmailAction {
  switch (category) {
    case 'verification_code':
    case 'other':
      return 'none';
    case 'interview_scheduling':
    case 'assessment_action':
      return confidence >= THRESHOLDS.protectedLabel ? 'label' : 'none';
    case 'recruiter_outreach':
      return confidence >= THRESHOLDS.recruiterLabel ? 'label' : 'none';
    case 'rejection':
    case 'auto_ack':
      if (opts.protectedCue) return 'none';
      if (confidence >= THRESHOLDS.archive && opts.authenticated) return 'label_archive';
      return confidence >= THRESHOLDS.label ? 'label' : 'none';
  }
}
