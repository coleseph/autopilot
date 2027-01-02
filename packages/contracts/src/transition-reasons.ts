/**
 * The reason codes of an application's transitions. They live in their own file because
 * `applications.ts` is at the length limit; import them from `applications.ts` as before.
 */
/** Reason codes for application_events.reason: a closed enum, never free text. */
export const TRANSITION_REASONS = [
  'user_action',
  'lane_policy',
  'captcha_or_login_wall',
  'unmapped_required_field',
  'missing_answer',
  'knockout_question',
  'ats_error',
  'network_error',
  'retries_exhausted',
  'email_signal',
  'no_response_timeout',
  'job_closed',
  /** The extension saw the user submit (T-408): a page could fake it, so the user can undo it. */
  'extension_observed',
  /**
   * T-754 D17, on a system where the person sends: the site's last page was seen after the person's
   * own press.
   */
  'site_confirmed',
  /**
   * T-1021: the person says they sent it themselves, from the app. Shown as "sent, you told me",
   * never as confirmed by the site, and never counted in how well a way of sending works (T-959).
   */
  'user_reported',
  /** The Auto runner may have clicked submit but never reported back (T-409 section 11). */
  'outcome_unknown',
  /** The Auto runner clicked submit and then met a challenge: it may already have been submitted. */
  'submit_interrupted',
  /** T-708: why the user skipped an application from review (a closed set, never free text). */
  'skip_not_a_fit',
  'skip_location',
  'skip_compensation',
  'skip_company',
  'skip_already_applied',
  'skip_other',
  /** T-708: the draft or the answers changed after the user approved. */
  'draft_edited',
  'answers_changed',
  /** T-704: the draft workflow could not write a validated draft; the needs-you item names why. */
  'draft_failed',
  /** T-955 D9: the person withdrew their send approval, so a queued send went back to review. */
  'send_approval_withdrawn',
  /** T-956: why the system skipped a drafted or Auto application (with `job_closed`). */
  'weak_match',
  'company_excluded',
  'duplicate_applied',
  'scam_flag',
  /** T-956: today's sending limit is reached (`defer_send`). */
  'daily_limit',
  /**
   * T-956 part 4: the draft step found questions only the person can answer. They are asked once
   * (needs-you field items); when the last one closes the application is placed again.
   */
  'answers_needed',
  /**
   * T-959 AC 3: the health monitor closed automatic sending on this hiring system, so a queued send
   * went back to one click. Placement counts it under the T-956 `rollout` category, not a legal one.
   */
  'send_route_closed',
] as const;
