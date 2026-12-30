/**
 * What a posting says about visa sponsorship (T-961 D4), from a fixed list of phrases. No model
 * call. A negated or refusing phrase always wins over an offer, and anything else is `unknown`,
 * so sponsorship is never claimed that was not stated.
 */
export type SponsorshipStatement = 'stated_yes' | 'stated_no' | 'unknown';

const NEGATIVE: readonly RegExp[] = [
  /\b(?:will|can|does|do|would)\s*(?:not|n['’]t)\s+(?:be\s+able\s+to\s+)?(?:provide\s+|offer\s+)?(?:visa\s+|work\s+visa\s+|immigration\s+)?sponsor/i,
  /\b(?:cannot|can['’]t|won['’]t)\s+(?:provide\s+|offer\s+)?(?:visa\s+)?sponsor/i,
  /\bunable\s+to\s+(?:provide\s+|offer\s+)?(?:visa\s+|immigration\s+)?sponsor/i,
  /\bnot\s+(?:currently\s+)?(?:able|eligible|in\s+a\s+position)\s+to\s+(?:provide\s+|offer\s+)?(?:visa\s+)?sponsor/i,
  /\bno\s+(?:visa\s+|work\s+visa\s+|immigration\s+)?sponsorship\b/i,
  /\bsponsorship\s+(?:is\s+)?(?:not\s+(?:available|offered|provided)|unavailable)\b/i,
  /\bwithout\s+(?:the\s+need\s+for\s+)?(?:current\s+or\s+future\s+)?(?:visa\s+)?sponsorship\b/i,
];

const POSITIVE: readonly RegExp[] = [
  /\b(?:we\s+)?(?:will|can|do)\s+sponsor\b/i,
  /\bvisa\s+sponsorship\s+(?:is\s+)?(?:available|offered|provided)\b/i,
  /\bsponsorship\s+(?:is\s+)?(?:available|offered|provided)\b/i,
  /\b(?:we\s+)?offer\s+visa\s+sponsorship\b/i,
  /\bh-?1b\s+sponsorship\s+(?:is\s+)?(?:available|offered|provided)\b/i,
];

export function sponsorshipStatement(
  description: string,
  refusesSponsorship: boolean,
): SponsorshipStatement {
  if (refusesSponsorship || NEGATIVE.some((r) => r.test(description))) return 'stated_no';
  return POSITIVE.some((r) => r.test(description)) ? 'stated_yes' : 'unknown';
}
