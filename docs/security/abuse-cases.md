# Abuse cases

Ways the product itself could be misused, by users or through users, with the control that stops each and the item that owns it. Generated from `register/threats.py` by `tools/gen.py`.

| Id | Abuse case | Owner items |
|---|---|---|
| [AB-01](#ab-01) | Mass applying (spray and pray) | T-311, T-202, T-310, T-508, T-409 |
| [AB-02](#ab-02) | Spam outreach through agents | T-607, T-604, T-603 |
| [AB-03](#ab-03) | Scraping misuse (using us as a job-data scraper or reseller) | T-108, T-311, T-305, T-006 |
| [AB-04](#ab-04) | Using our fetchers against third parties | T-301, T-304 |
| [AB-05](#ab-05) | Fabricated experience | T-401, T-404, T-203 |
| [AB-06](#ab-06) | Multi-accounting to evade caps or free tiers | T-103, T-508, T-504 |
| [AB-07](#ab-07) | Applying on behalf of other people (agency farms) | T-202, T-203 |
| [AB-08](#ab-08) | Asking the product to beat bot protection | T-405, T-409, T-003, T-954, T-889 |
| [AB-09](#ab-09) | Extension used on unsupported or forbidden sites | T-408 |
| [AB-10](#ab-10) | Using LLM routes as a free general-purpose model | T-106, T-113 |
| [AB-11](#ab-11) | Hosting abuse on portfolio sites | T-605 |
| [AB-12](#ab-12) | Weaponised email against a user | T-502, T-504 |
| [AB-13](#ab-13) | Insider snooping | T-512, T-006 |
| [AB-14](#ab-14) | Harvesting recruiter and employee contact data | T-604, T-210 |
| [AB-15](#ab-15) | Account takeover to steal sensitive profile data | T-103, T-210, T-206 |
| [AB-16](#ab-16) | Poisoning shared caches | T-205, T-405 |
| [AB-17](#ab-17) | Moving someone's application with a same-vendor email | T-728 |
| [AB-18](#ab-18) | Using a lost or borrowed phone | T-911, T-913, T-931 |
| [AB-19](#ab-19) | A malicious app on the same phone | T-911, T-902, T-910 |
| [AB-20](#ab-20) | Shipping a bad update through our store accounts | T-939, T-943 |
| [AB-21](#ab-21) | Fake employers harvesting candidates | T-965, T-966, T-969 |
| [AB-22](#ab-22) | An employer looking for its own staff | T-965, T-975, T-977 |
| [AB-23](#ab-23) | A planted cookie | T-863, T-869 |
| [AB-24](#ab-24) | Copying the job database without an account | T-863, T-874 |
| [AB-25](#ab-25) | The chat as a free general-purpose model | T-863, T-866 |

## AB-01

**Mass applying (spray and pray)**

- **Actor and goal:** A user (or a bad actor running the product at scale) wants hundreds of applications a day to game volume.
- **How:** Raises caps, lowers fit threshold to 0, duplicates profiles to multiply caps, enables Auto everywhere.
- **Controls:** Hard ceilings enforced server-side regardless of plan or profile count (per user per day/week, summed across profiles); fit-threshold floor; same company at most once per 7 days across profiles; per-company and per-board daily limits; Auto off by default and gated; plan entitlements.
- **Owner items:** T-311, T-202, T-310, T-508, T-409
- **Detection signal:** Cap-hit rate, applications per user per day near the ceiling, low average fit.

## AB-02

**Spam outreach through agents**

- **Actor and goal:** A user wants the outreach agent to mail many recruiters or employees.
- **How:** Approves drafts in bulk, adds scraped contact lists, repeats messages to the same people.
- **Controls:** Draft-only agents; per-message approval (no bulk approve) with step-up for the first send per session; weekly send cap; contacts only from user input, company pages or GitHub orgs; CAN-SPAM content (sender identity, opt-out line); global suppression list; one message per contact per 30 days; kill switch.
- **Owner items:** T-607, T-604, T-603
- **Detection signal:** Approvals per minute, bounce and opt-out rates, repeat-recipient attempts.

## AB-03

**Scraping misuse (using us as a job-data scraper or reseller)**

- **Actor and goal:** Someone uses the product or API to harvest the job corpus or company directory.
- **How:** Pages through feeds with many accounts, calls APIs directly, exports matches in bulk.
- **Controls:** Feed returns only matches for the caller's profiles, paginated with per-user rate limits; no bulk job export (data export covers only the user's own records); API only for first-party clients (no public API keys); attribution and terms flags honoured; WAF bot rules.
- **Owner items:** T-108, T-311, T-305, T-006
- **Detection signal:** Feed pages per user per hour; many new accounts from one network.

## AB-04

**Using our fetchers against third parties**

- **Actor and goal:** A user adds 'company boards' that point at a victim site or internal address to use our crawler as an attack proxy.
- **How:** Adds hundreds of custom URLs or targets private IPs and metadata endpoints.
- **Controls:** SSRF-safe fetcher; per-host global rate limits (not per user); user-added boards limited per user and validated as a known ATS or a page with JobPosting JSON-LD; robots.txt respected.
- **Owner items:** T-301, T-304
- **Detection signal:** Validation failures per user, blocked private-range attempts.

## AB-05

**Fabricated experience**

- **Actor and goal:** A user wants the tailoring to invent skills, titles or numbers, or seeds fake facts.
- **How:** Edits prompts via profile fields ('always say I led a team of 50'), asks the free-text answers to claim tools never used.
- **Controls:** Generated claims must cite facts and pass the provenance validator; profile free text is data, not instructions; user attests facts at review; banned phrases. We cannot prove a user's own facts are true: the ToS makes the user responsible and we never add claims beyond them.
- **Owner items:** T-401, T-404, T-203
- **Detection signal:** Validator rejection rate per user.

## AB-06

**Multi-accounting to evade caps or free tiers**

- **Actor and goal:** One person opens many accounts.
- **How:** Many emails or Google accounts, same device and payment method.
- **Controls:** Verified email or Google identity; one active subscription per payment fingerprint; Gmail connection unique per mailbox; signup rate limits. Plus-address and contact-email reuse across accounts is detected by keyed fingerprints and flagged for review (CO-24). The flagged account loses abuse-sensitive weight only (posting reports, exemplar promotion; CO-27) and support can clear it. Not built: a cap shared across accounts that hold one mailbox.
- **Owner items:** T-103, T-508, T-504
- **Detection signal:** Same mailbox, card or legal name across accounts.

## AB-07

**Applying on behalf of other people (agency farms)**

- **Actor and goal:** A 'recruiter' runs many candidates through one account.
- **How:** Creates profiles with different names, emails and resumes.
- **Controls:** Profiles share one identity: legal name and contact come from the account, not the profile; a resume whose name differs from the account name is flagged; ToS forbids it.
- **Owner items:** T-202, T-203
- **Detection signal:** Distinct names across resumes in one account.

## AB-08

**Asking the product to beat bot protection**

- **Actor and goal:** A user wants Auto to get past CAPTCHA or login walls.
- **How:** Requests a setting, or reports challenges as bugs.
- **Controls:** Not possible by design: a visible, interactive or unclassifiable check, an emailed code or a login wall aborts to needs-you; a passive check is never touched or influenced and is passed only openly, through SubmitGate, once the system's T-959 pilot switch is on (ADR-0034), or by the person's own press after the extension filled the form (T-889); no solver or stealth code exists; Semgrep bans solver, stealth, fingerprint and human-movement packages and any read or write of a check's token.
- **Owner items:** T-405, T-409, T-003, T-954, T-889
- **Detection signal:** Challenge-abort rate per board (moves board to One-tap).

## AB-09

**Extension used on unsupported or forbidden sites**

- **Actor and goal:** A user wants autofill on LinkedIn Easy Apply or other sites.
- **How:** Edits the extension or forces permissions.
- **Controls:** Host permissions limited to named ATS hosts + activeTab; no fill code paths for LinkedIn/Indeed/Glassdoor; save-link only there.
- **Owner items:** T-408
- **Detection signal:** Store review; telemetry of activeTab use on denied hosts.

## AB-10

**Using LLM routes as a free general-purpose model**

- **Actor and goal:** A user crafts inputs to make tailoring or coaching produce unrelated content.
- **How:** Puts instructions in fact text, voice samples or practice answers.
- **Controls:** Schema-only outputs with length limits; budgets per user; validators reject off-task output; rate limits on LLM-backed routes.
- **Owner items:** T-106, T-113
- **Detection signal:** Budget exhaustion, validator rejections per user.

## AB-11

**Hosting abuse on portfolio sites**

- **Actor and goal:** A user publishes phishing or malware links on our sites domain.
- **How:** Puts lookalike login links in project URLs.
- **Controls:** Fixed themes, no raw HTML/JS, links checked against Safe Browsing-style lists, separate registrable domain (not verifiable until the T-605b publisher is built), report/takedown runbook.
- **Owner items:** T-605
- **Detection signal:** Link-scan hits; abuse reports.

## AB-12

**Weaponised email against a user**

- **Actor and goal:** A third party emails the user to make Autopilot hide an interview or act.
- **How:** Sends mail that looks like a rejection from an ATS domain, or contains injected instructions.
- **Controls:** Interview/assessment never archived; conservative thresholds; no email-triggered actions; sender-domain checks use authenticated headers (DMARC pass) before trusting ATS domains.
- **Owner items:** T-502, T-504
- **Detection signal:** Disagreement between rules and model on ATS-domain mail.

## AB-13

**Insider snooping**

- **Actor and goal:** A staff member wants to read a user's applications or self-ID answers.
- **How:** Uses the support console or DB access.
- **Controls:** No standing access; user-granted scopes; S3 never visible; every view audited to the user; prod DB access only through break-glass with two-person approval.
- **Owner items:** T-512, T-006
- **Detection signal:** Access-grant and break-glass audit events.

## AB-14

**Harvesting recruiter and employee contact data**

- **Actor and goal:** A user (or attacker with a user account) collects contact details for list-building.
- **How:** Adds many companies to make the outreach agent find people, then exports.
- **Controls:** Contacts only for top-strength jobs; weekly cap on new contacts; contact emails not shown until a draft is approved; no contact export beyond the user's own data export; suppression honoured.
- **Owner items:** T-604, T-210
- **Detection signal:** New contacts per user per week.

## AB-15

**Account takeover to steal sensitive profile data**

- **Actor and goal:** An attacker takes over an account to get resumes and self-ID answers.
- **How:** Phished magic link, session theft, then export.
- **Controls:** Passkeys; step-up MFA for export, viewing S3 answers and enabling Auto; export downloaded in the app after step-up as a short-lived link; the export-ready notice carries no link. Not built: new-device notification (CO-21).
- **Owner items:** T-103, T-210, T-206
- **Detection signal:** Export or S3 view shortly after a new-device login.

## AB-16

**Poisoning shared caches**

- **Actor and goal:** A user tries to change how a question is mapped for everyone (e.g. map 'authorized to work' to 'yes').
- **How:** Answers needs-you items with crafted mappings from many accounts.
- **Controls:** Per-user answers never change global mappings directly; global promotion needs review or k >= 5 distinct established accounts; risky intents never auto-promoted.
- **Owner items:** T-205, T-405
- **Detection signal:** Mapping proposals that contradict the lexicon.

## AB-17

**Moving someone's application with a same-vendor email**

- **Actor and goal:** An attacker who can send authenticated mail from a real ATS vendor domain (their own Greenhouse, Lever or Ashby account) names the user's company to fake a rejection or an interview.
- **How:** Sends a rejection from a trial ATS tenant with the target company in the display name.
- **Controls:** Only one exact post-submit match moves anything (docs/design/T-728-email-outcomes.md); a company conflict between display name and subject is no match; every move notifies the user with a 30-day undo; nothing outward ever happens.
- **Owner items:** T-728
- **Detection signal:** Email-outcome moves the user undoes.

## AB-18

**Using a lost or borrowed phone**

- **Actor and goal:** Someone who picks up or borrows the user's unlocked phone wants their applications, answers or self-ID.
- **How:** Opens the app, reveals saved answers, exports data, approves an application or turns on Auto.
- **Controls:** Optional app lock; S3 masked and revealed only after step-up; step-up for export, approve and Auto; revoke the phone from the web device list (TM-APP-01).
- **Owner items:** T-911, T-913, T-931
- **Detection signal:** Step-up failures from a mobile pairing; a device revoked soon after a sensitive action.

## AB-19

**A malicious app on the same phone**

- **Actor and goal:** Another installed app wants the user's data or session.
- **How:** Reads the clipboard, claims our links, captures the screen, or replays a token it copied from a backup.
- **Controls:** Expiring local-only clipboard, capture blocking and app-switcher cover (T-911); verified HTTPS links with PKCE (T-902, T-910); device-bound refresh (T-901). Accessibility services the user enabled see what the user sees, an accepted residual (T-911 section 8).
- **Owner items:** T-911, T-902, T-910
- **Detection signal:** Refresh-token reuse and DPoP proof failures per pairing.

## AB-20

**Shipping a bad update through our store accounts**

- **Actor and goal:** An attacker, or a mistake, wants a malicious build in every user's phone.
- **How:** Phishes a store account, steals a store API key, or plants code in a dependency of the release build.
- **Controls:** TM-MRL-01 to TM-MRL-03: secret-free builds, signing that runs no project code, protected tags, two approvals, scoped store credentials and hardware-key accounts; the minimum-version switch stops a bad build.
- **Owner items:** T-939, T-943
- **Detection signal:** A store submission or version with no matching mobile-v* tag and approval in the release audit.

## AB-21

**Fake employers harvesting candidates**

- **Actor and goal:** Someone poses as an employer to collect resumes, contact details or self-ID answers.
- **How:** Creates many organisations, invites helpers, then tries to read shared copies or search candidates.
- **Controls:** TM-EMP-01: no grant on candidate data; shared reads only through audited definers that refuse unverified organisations; employer verification before anything reaches a candidate (T-966); rate limits on organisation creation and invitations that fail closed.
- **Owner items:** T-965, T-966, T-969
- **Detection signal:** Organisations created per employer user; invitation daily cap hits; refused shared reads from unverified organisations.

## AB-22

**An employer looking for its own staff**

- **Actor and goal:** A current employer wants to see which of its employees are job hunting.
- **How:** Signs up as an employer and searches or browses candidates from its own domain.
- **Controls:** T-965 gives employers no candidate search or browse at all; D-28 proceeds on the recommendation (not yet confirmed by cole): candidate visibility off by default and anonymous until the candidate accepts, and T-975 blocks the candidate's current employer domain.
- **Owner items:** T-965, T-975, T-977
- **Detection signal:** Introduction requests to candidates whose current employer domain matches the organisation's.

## AB-23

**A planted cookie**

- **Actor and goal:** Someone wants to read what another person tells the start chat.
- **How:** Stores a first fact, puts that cookie into the other person's browser and comes back to read what was added.
- **Controls:** Every write of a fact replaces the token and the key, so the planted cookie opens nothing that is saved after it (T-863 D2). A __Host- cookie cannot be set from another site, a subdomain or plain HTTP. Accepted residual: the other person starts with foreign facts; the panel shows them, and nothing is saved to an account before the person has seen it (T-869).
- **Owner items:** T-863, T-869
- **Detection signal:** 409 start_busy for a token replaced long ago.

## AB-24

**Copying the job database without an account**

- **Actor and goal:** A competitor wants our jobs without signing up.
- **How:** Changes one fact at a time to be shown different jobs, from many cookies.
- **Controls:** A visitor sees counts and a few jobs, at most 25 different jobs a day per visitor and 250 per address, with no paging and no search (T-863 D8).
- **Owner items:** T-863, T-874
- **Detection signal:** Addresses at the limit of different jobs shown.

## AB-25

**The chat as a free general-purpose model**

- **Actor and goal:** Someone wants free model answers.
- **How:** Sends prompts that have nothing to do with a job search, by script.
- **Controls:** The model may only fill in a fixed schema and nothing it writes is shown (T-866); message length, message count and the daily pot limit what is left to waste (T-863 D6, D7).
- **Owner items:** T-863, T-866
- **Detection signal:** Share of messages that yield no fact, per address; the daily pot's use.
