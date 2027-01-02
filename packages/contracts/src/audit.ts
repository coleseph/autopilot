/** Audit catalog (T-105, docs/design/T-105.md section 4). Closed enums: no free text reaches audit_events. */
export const AUDIT_ACTIONS = [
  'auth.sign_in.success',
  'auth.sign_in.failure',
  'auth.step_up.success',
  'auth.step_up.failure',
  'auth.session.revoke',
  'auth.factor.change',
  'auth.email.change',
  /** CO-24 (AB-06): another account holds the same mailbox. Kinds and a count bucket only. */
  'abuse.email_reuse',
  /** CO-27: the account that raised the signal lost abuse-sensitive weight. No address, no hash. */
  'abuse.account_flagged',
  /** CO-27: support cleared the flag (grant, ticket, staff). */
  'support.flag_clear',
  'extension.pair',
  'extension.revoke',
  'authz.denied',
  'answers.s3.view',
  'self_id.update',
  'export.request',
  'export.download',
  'account.delete.request',
  'account.delete.cancel',
  'account.delete.complete',
  'account.delete.hook',
  'data.delete',
  'auto.enable',
  'auto.disable',
  /** CO-17: an Auto attempt's target host is not one of its vendor's exact targets; no task ran. */
  'auto.launch_refused',
  'lane_policy.change',
  'application.submit.auto',
  /** T-704: an Auto application whose first cover letter is unapproved goes to the user's review. */
  'application.lane_demoted',
  /** T-969: the last check refused an in-app send; the reason codes are on the application. */
  'application.send_refused',
  /** T-956 part 4: the draft step wrote the lane the rules gave a drafted application. */
  'application.lane_placed',
  /** T-704 part 2: a resume file was rendered and sealed (ids and hash only). */
  'artifact.rendered',
  /** T-704 part 2: the owner downloaded a rendered resume. */
  'artifact.downloaded',
  /** T-741 part 2: the owner downloaded the first resume made from confirmed facts (no ids, no text). */
  'resume.base_downloaded',
  /** T-741 part 1c: the person confirmed the lines read from their note (counts only, no text). */
  'experience.note_confirmed',
  /** CO-16: a user reported a posting (job id only; the reason and note stay in posting_reports). */
  'posting.reported',
  /** The Auto runner reported a submit it never passed the click gate for (T-409 review). */
  'application.submit.anomaly',
  /** T-957: the server refused a send permit or its redemption; the reason is a closed code. */
  'application.send_permit.refused',
  'agent.action.approve',
  'insights.accept',
  'insights.dismiss',
  'agent.action.reject',
  'agent.action.execute',
  'agent.kill_switch',
  'gmail.connect',
  'gmail.disconnect',
  /** T-926: the phone's Gmail connect started, was refused (reason names the check), or was declined. */
  'inbox.gmail_connect_started',
  'inbox.gmail_connect_mismatch',
  'inbox.gmail_connect_declined',
  'consent.grant',
  'consent.revoke',
  'support.grant.create',
  'support.grant.revoke',
  'support.data.view',
  'support.sessions.revoke',
  'breakglass.use',
  'guard.never_llm.hit',
  'guard.real_employer.block',
  'rls.violation',
  'validation.rejected_bypass',
  'resume.import',
  'resume.name_mismatch',
  'resume.source_view',
  'answers.s3_fill_read',
  'application.submit.observed',
  'application.submit.self_reported',
  'application.submit.undo',
  'extension.file_read',
  'extension.fill_embedded',
  'contact.add',
  'contact.mark_suppressed',
  'outreach.optout',
  'agent.outreach.contacts_found',
  'agent.run.request',
  'ops.switch',
  'billing.entitlements_changed',
  'billing.duplicate_blocked',
  'billing.portal_opened',
  /** T-933: the app opened Stripe Checkout; the target names the client and product, never a token. */
  'billing.link_out',
  'billing.usage_credit_needed',
  'billing.usage_credit_cancelled',
  'support.billing.allow_card',
  /** T-716: an upload failed the type, size or content rules and was discarded. */
  'file.rejected',
  /** T-716: the scanner flagged an upload; it moved to the review prefix and is never served. */
  'file.quarantined',
  'notify.push_subscribed',
  'notify.push_unsubscribed',
  /** T-934: a phone registered, removed or moved its native push token. Provider in the reason, never the token. */
  'notify.push_native_registered',
  'notify.push_native_removed',
  /** The same device token was claimed by another account; the old account's row is gone. No subject named. */
  'notify.push_token_moved',
  /** The provider said the token is gone and the row was deleted. */
  'notify.push_gone',
  'notify.prefs_changed',
  'support.outbox.requeue',
  /**
   * T-810: a dead `workflow.draft` delivery moved its application to needs_you. Ids and codes only:
   * target is the application, never the payload.
   */
  'outbox.dead.raised',
  /** T-708: the user edited the tailored resume or cover letter on the review screen. */
  'application.review.edit',
  'application.cover_template.approve',
  'application.approve',
  /** T-1011: the person pressed Send in our app. Target is the application; no statement text. */
  'application.send_press',
  /** T-998 AC 9: approved by hand after the warning that the job is at an excluded employer. */
  'application.approve_excluded_employer',
  'application.skip',
  /** T-728 email outcomes (E5): an employer email moved the application. Target is the email event. */
  'application.email_outcome',
  /** T-969: an employer's hiring stage moved the application, or could not. Target is the application. */
  'application.employer_stage',
  'employer_stage.ignored',
  /** T-924: the user's answer to the AI disclosure. Target is the disclosure version, the reason names the client. */
  'ai_consent.grant',
  'ai_consent.decline',
  'ai_consent.withdraw',
  /** T-998: the current-employer answers. Target is the answer count by kind (`never:1,usual:0`), never a name. */
  'employer_answers.set',
  'employer_answers.loosen',
  /** T-962: a person's saved or hidden job role. Target is the role id, never anything the person typed. */
  'role_mark.set',
  'role_mark.clear',
  /** T-963: saved searches. Target is the search's own id, never its name or filters. */
  'saved_search.create',
  'saved_search.update',
  'saved_search.delete',
  /** T-955: the send approval. Target is `v<text version>` plus field names or counts, never text, companies or answers. */
  'send_approval.grant',
  'send_approval.widen',
  'send_approval.narrow',
  'send_approval.withdraw',
  /** T-951: the user asked to add a company page. Target is the request id; the address is never in audit. */
  'company_page.request',
  /** T-951: a worker decided it. Target is the request id; the outcome is the state, never page content. */
  'company_page.decided',
  /** T-863: a visitor without an account pressed "Clear everything". No visitor id, address or fact. */
  'guest.cleared',
  /** T-869: a person saved what their browser's visitor had said. Target is the new profile, the reason the names of what was saved, never a value. */
  'guest.claimed',
  /** T-869: a signed-in person discarded it. */
  'guest.discarded',
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Which roadmap item emits each action (checked by the catalog test). */
export const AUDIT_EMITTERS: Readonly<Record<AuditAction, string>> = {
  'auth.sign_in.success': 'T-103',
  'auth.sign_in.failure': 'T-103',
  'auth.step_up.success': 'T-103',
  'auth.step_up.failure': 'T-103',
  'auth.session.revoke': 'T-103',
  'auth.factor.change': 'T-103',
  'auth.email.change': 'T-103',
  'abuse.email_reuse': 'T-510',
  'abuse.account_flagged': 'T-510',
  'support.flag_clear': 'T-510',
  'extension.pair': 'T-103',
  'extension.revoke': 'T-103',
  'authz.denied': 'T-108',
  'answers.s3.view': 'T-206',
  'self_id.update': 'T-202',
  'export.request': 'T-210',
  'export.download': 'T-210',
  'account.delete.request': 'T-210',
  'account.delete.cancel': 'T-210',
  'account.delete.complete': 'T-210',
  'account.delete.hook': 'T-701',
  'data.delete': 'T-210',
  'auto.enable': 'T-310',
  'auto.disable': 'T-310',
  'auto.launch_refused': 'T-409',
  'lane_policy.change': 'T-310',
  'application.submit.auto': 'T-409',
  'application.lane_demoted': 'T-704',
  'application.lane_placed': 'T-956',
  'application.send_refused': 'T-969',
  'artifact.rendered': 'T-704',
  'artifact.downloaded': 'T-704',
  'resume.base_downloaded': 'T-741',
  'experience.note_confirmed': 'T-741',
  'posting.reported': 'T-301',
  'application.submit.anomaly': 'T-409',
  'application.send_permit.refused': 'T-957',
  'agent.action.approve': 'T-607',
  'insights.accept': 'T-724',
  'insights.dismiss': 'T-724',
  'agent.action.reject': 'T-607',
  'agent.action.execute': 'T-607',
  'agent.kill_switch': 'T-607',
  'gmail.connect': 'T-504',
  'gmail.disconnect': 'T-504',
  'inbox.gmail_connect_started': 'T-926',
  'inbox.gmail_connect_mismatch': 'T-926',
  'inbox.gmail_connect_declined': 'T-926',
  'consent.grant': 'T-210',
  'consent.revoke': 'T-210',
  'support.grant.create': 'T-512',
  'support.grant.revoke': 'T-512',
  'support.data.view': 'T-512',
  'support.sessions.revoke': 'T-512',
  'breakglass.use': 'T-512',
  'guard.never_llm.hit': 'T-106',
  'guard.real_employer.block': 'T-008',
  'rls.violation': 'T-101',
  'validation.rejected_bypass': 'T-108',
  'resume.import': 'T-203',
  'resume.name_mismatch': 'T-203',
  'resume.source_view': 'T-203',
  'answers.s3_fill_read': 'T-408',
  'application.submit.observed': 'T-408',
  'application.submit.self_reported': 'T-1021',
  'application.submit.undo': 'T-408',
  'extension.file_read': 'T-408',
  'extension.fill_embedded': 'T-726',
  'contact.add': 'T-604',
  'contact.mark_suppressed': 'T-604',
  'outreach.optout': 'T-604',
  'agent.outreach.contacts_found': 'T-604',
  'agent.run.request': 'T-604',
  'ops.switch': 'T-510',
  'billing.entitlements_changed': 'T-508',
  'billing.duplicate_blocked': 'T-508',
  'billing.portal_opened': 'T-508',
  'billing.link_out': 'T-933',
  'billing.usage_credit_needed': 'T-508',
  'billing.usage_credit_cancelled': 'T-508',
  'support.billing.allow_card': 'T-508',
  'file.rejected': 'T-716',
  'file.quarantined': 'T-716',
  'notify.push_subscribed': 'T-717',
  'notify.push_unsubscribed': 'T-717',
  'notify.push_native_registered': 'T-934',
  'notify.push_native_removed': 'T-934',
  'notify.push_token_moved': 'T-934',
  'notify.push_gone': 'T-934',
  'notify.prefs_changed': 'T-717',
  'support.outbox.requeue': 'T-711',
  'outbox.dead.raised': 'T-810',
  'application.review.edit': 'T-708',
  'application.cover_template.approve': 'T-708',
  'application.approve': 'T-708',
  'application.send_press': 'T-1011',
  'application.approve_excluded_employer': 'T-998',
  'application.skip': 'T-708',
  'application.email_outcome': 'T-728',
  'application.employer_stage': 'T-969',
  'employer_stage.ignored': 'T-969',
  'ai_consent.grant': 'T-924',
  'ai_consent.decline': 'T-924',
  'ai_consent.withdraw': 'T-924',
  'employer_answers.set': 'T-998',
  'employer_answers.loosen': 'T-998',
  'role_mark.set': 'T-962',
  'role_mark.clear': 'T-962',
  'saved_search.create': 'T-963',
  'saved_search.update': 'T-963',
  'saved_search.delete': 'T-963',
  'company_page.request': 'T-951',
  'company_page.decided': 'T-951',
  'guest.cleared': 'T-863',
  'guest.claimed': 'T-869',
  'guest.discarded': 'T-869',
  'send_approval.grant': 'T-955',
  'send_approval.widen': 'T-955',
  'send_approval.narrow': 'T-955',
  'send_approval.withdraw': 'T-955',
};

export const AUDIT_TARGET_TYPES = [
  'user',
  'session',
  'application',
  'job',
  'profile',
  'answer',
  'file',
  'export',
  'consent',
  'integration',
  'agent_run',
  'agent_action',
  'support_grant',
  'route',
  'system_scope',
  'resume_import',
  /** T-741: a confirmed note; the id is the new experience item's (the note itself is deleted). */
  'experience_note',
  'contact',
  'recommendation',
  'push_subscription',
  /** CO-24: `<own kind>~<other kind>:<bucket>`, never a hash or an address. */
  'email_reuse',
  /** T-933: `<ios|android>:<product>`; never a token. */
  'billing_link_out',
  'outbox',
  /** T-728 email outcomes: our own email_events uuid, never Gmail's message id. */
  'email_event',
  /** T-924: `v<disclosure version>`; never the disclosure text. */
  'ai_consent',
  /** T-955: `v<text version>[:<field names or counts>]`; never the text, a company or an answer. */
  'send_approval',
  /** T-957: our own auto_attempts uuid. */
  'send_attempt',
  /** T-962: the job role's own id. */
  'job_role',
  /** T-963: the saved search's own id; never its name or filters. */
  'saved_search',
  /** T-998: `<kind>:<count>` pairs, never an employer name. */
  'employer_answers',
  /** T-951: the company page request's own id; never the address. */
  'company_page',
] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

/** Reason codes: closed enum so no S2/S3 value can enter `audit_events.reason` (TM-OBS-01). */
export const AUDIT_REASONS = [
  'user_request',
  'policy',
  'step_up_required',
  'not_owner',
  'bad_credentials',
  'consent_given',
  'consent_withdrawn',
  'support_ticket',
  'incident',
  'retention',
  'guard',
  /** The extension read a file to fill a form (T-704 §8): tells extension reads from web ones. */
  'extension_fill',
  /** T-924: which client showed the AI disclosure. */
  'client_web',
  'client_ios',
  'client_android',
  /** T-955: a send approval stopped or narrowed from the browser extension (named from the auth audience). */
  'client_extension',
  /** T-934: the push provider of a native token. */
  'push_apns',
  'push_fcm',
  /** T-926: a phone's Gmail connect started, and which binding refused it. */
  'client_mobile',
  'mismatch_user',
  'mismatch_pairing',
  'mismatch_verifier',
  'mismatch_flow_cookie',
  'mismatch_return',
  /** T-957: why a send permit or its redemption was refused (EXTENSION_SEND_REFUSALS, PERMIT_DEFECTS). */
  'not_ready',
  'kill_switch',
  'route_closed',
  'page_changed',
  'interactive_check',
  'passive_check_closed',
  'account_signed_in',
  'page_not_ready',
  'approval_not_covered',
  'lane_not_auto',
  'target_refused',
  'attempt_not_live',
  'permit_unknown',
  'permit_other_attempt',
  'permit_other_browser',
  'permit_used',
  'permit_revoked',
  'permit_expired',
  'permit_other_page',
  'permit_other_env',
] as const;
export type AuditReason = (typeof AUDIT_REASONS)[number];

/** `user:<uuid>`, `system:<component>`, `support:<staffId>` or `agent:<runId>`. */
export const ACTOR_PATTERN =
  /^(user|support|agent):[0-9a-f-]{8,40}$|^system:[a-z][a-z0-9_.-]{0,63}$/;
