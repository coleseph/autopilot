# 02 — Feature research

Research run 2026-12-18 against the brief's table-stakes list (§4.1) and cole's expanded vision. Each section gives what was found, how sure we are, and what it changes in the build. Tags: **[Verified]** primary source read today, **[Vendor]** vendor or third-party claim, **[Estimate]** my estimate.

---

## R-1. Job discovery: where postings come from

### Company ATS boards (the core channel)
| ATS | Public read endpoint | Auth | Notes |
|---|---|---|---|
| Greenhouse | `boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true`; per job `/jobs/{id}?questions=true&pay_transparency=true` | none for GET | **[Verified]** `questions=true` returns the full application form: field types (`input_file`, `input_text`, `textarea`, `multi_value_single_select`, `multi_value_multi_select`, `input_hidden`), location questions, EEOC compliance questions (gov contractors), demographic questions (Greenhouse Inclusion) and GDPR data-compliance flags. The application POST endpoint needs the *employer's* API key, so it is not usable by us. Greenhouse does not validate required fields server-side. |
| Lever | `api.lever.co/v0/postings/{site}?mode=json` | none for GET | **[Vendor]** apply POST needs an employer key (2 POST/s limit). Sometimes returns HTML instead of JSON, check Content-Type. `workplaceType` enum. |
| Ashby | `api.ashbyhq.com/posting-api/job-board/{board}?includeCompensation=true` | none | **[Verified]** `workplaceType` OnSite/Remote/Hybrid, structured compensation tiers, `applyUrl`. No public submit API. |
| SmartRecruiters | `api.smartrecruiters.com/v1/companies/{co}/postings` | none | **[Vendor]** paginated (limit ≤100); descriptions need a second call; unknown company returns 200 with 0 results. |
| Recruitee | `{co}.recruitee.com/api/offers/` | none | **[Vendor]** wrong slug fails at DNS. |
| Workday | undocumented `cxs` JSON behind `myworkdayjobs.com` | none for read | **[Vendor]** widely scraped but undocumented; applying requires a per-company candidate account. Read-only discovery is a ToS question; applying goes to the Manual lane. |

**Which companies use which ATS.** A CC BY 4.0 directory (LastRound AI, Aug 2026) maps 9,935 companies to board slugs: Greenhouse 4,966, Ashby 2,856, Lever 2,113 **[Vendor]**. Good enough to seed; must be refreshed by our own crawler (boards disappear).

**Company career pages.** Sites that want Google for Jobs placement embed schema.org `JobPosting` JSON-LD, which a polite crawler (robots.txt, rate limits) can read to discover more boards and postings.

### Aggregators and other legal feeds
| Source | Status | Terms that matter |
|---|---|---|
| USAJOBS API | free key **[Vendor]** | licensed to the registering company; no resale or derivative works without written approval → needs a check before commercial use |
| The Muse | free, key optional | link back; no cloning; delete on termination |
| Arbeitnow | free | link back requested; EU-heavy |
| Adzuna | free dev key | commercial use = 14-day trial then a license; attribution logo |
| Remotive | free feed | no reposting, ≤4 calls/day, small feed → **skip** |
| HN "Who is hiring" | Algolia HN API | posts are user content; link to the thread; parse for ATS links |
| JSearch / Apify actors | paid scrapers | they scrape LinkedIn/Indeed/Google; using them inherits that risk → **skip** |
| Indeed Publisher API | gone | n/a |

**LinkedIn / Indeed / Glassdoor.** Keep the brief's rule: no automation. Compliant ways to still cover those jobs: (1) the user pastes or "saves" a URL, and we resolve the same job on the company's own ATS board; (2) once inbox access exists (Phase 3 of R-7), parse the user's own job-alert emails for company + title, then resolve to the ATS posting.

**Build implications.** A connector framework with per-source terms flags (attribution, redistribution, rate limit) stored on every job record; a company registry seeded from the directory and grown by crawl; a resolver that maps any URL to a canonical ATS posting. Discovery is cheap (no LLM) except per-job requirement extraction, which is cached once per posting, not per user.

## R-2. Matching and match score
Competitors all show a match score (Jobright "Match Score" + "Orion" gap explanation, Simplify resume score) **[Vendor]**. The brief's ATS survey says knockout questions are the real automated filter and scores mostly sort, not reject **[Vendor, small sample]**.

**Implication.** Score = hard filters (preferences) → knockout check (auth, clearance, licence, location, sponsorship) → vector recall → feature score (requirement coverage *by the user's actual facts*, seniority delta, comp fit, location fit, recency) → small-model rerank with a written reason. Embeddings: Voyage 4-lite is $0.02 per million tokens with 200M free tokens **[Verified]**, so embedding every posting is close to free.

## R-3. Resume tailoring and ATS-friendly output
Table stakes everywhere (Jobright, Simplify, AIApply). Employer backlash is real: Greenhouse's "Real Talent" (2025, updated 2026) detects "bots, fake job applicants, mass applications" and offers CLEAR identity verification **[Verified]**. Surveys in the brief: 62% of employers reject resumes lacking a personal touch.

**Implication.** The brief's provenance design is the moat: every bullet references experience-fact IDs, a validator rejects claims (including numbers) not backed by a fact, banned-phrase and voice checks, single-column text PDF, and a round-trip test that extracts text from our own PDF and checks it parses.

## R-4. Application form filling: the most important finding
- Greenhouse puts **invisible reCAPTCHA** on hosted application forms by default (integration options 1–4); it scores mouse and typing behaviour and sometimes asks the applicant for a code emailed to them; admins can raise the strictness **[Verified]**.
- Greenhouse Real Talent flags bots and mass applications **[Verified]**.
- Cloud browser vendors sell "auto captcha solving" (Browserbase Developer plan and up) **[Verified]**, which our hard rules forbid.

**Implication.** A headless cloud browser submitting on a user's behalf will be scored as a bot on many boards, risking silent spam-flagging of the *user's* application. The safest high-volume surface is the **user's own browser via an extension** (how Simplify Copilot and Jobright Autofill work), where the user is present and clicks submit. A cloud runner still has value for the narrow cases that pass with no challenge; it must stop on any challenge. This drives decision D-02 and reshapes cole's three lanes (doc 04 §5).

Cost reference if we run cloud browsers: Browserbase $0.10–0.12 per browser hour **[Verified]**; a 3-minute fill is well under a cent. Self-hosting Playwright on containers is cheaper at scale but more ops.

## R-5. The application profile: standard questions
- **Work authorization and sponsorship**: universal, risky → user-confirmed answers only.
- **EEO race/ethnicity and gender**: voluntary; Greenhouse returns them as compliance/demographic questions. Default to "I don't wish to answer", user may change.
- **Veteran status (VEVRAA)**: still required for federal contractors to *ask* **[Verified, Orrick 2026-09]**.
- **Disability (CC-305)**: OFCCP's final rule (published 2026-08-21, effective 2026-09-21) **removed** the contractor requirement and retired Form CC-305 **[Verified]**. Employers may still ask voluntarily; many forms will keep asking for a while. Default "I don't wish to answer".
- **Criminal history**: ban-the-box laws vary by state and city; always pause for the user.
- Others: relocation, start date and notice, salary expectation (per profile), previously employed here, references, how did you hear, GDPR consent, AI-use attestation (always pause).

**Implication.** A *Question Intent Library*: every form question is normalized to a canonical intent (deterministic lexicon first, embeddings second, small model last), each intent has a risk class, an answer type and an inheritance rule (user-level vs profile-level). This is what makes "answer once, apply many" work and is the basis for cole's title-specific question packs.

## R-6. Pre-seeded job titles
O*NET 31.1 (CC BY 4.0, attribution required) ships `job_titles` with 54,295 lay/alternate titles linked to 1,016 occupations, plus 8,189 "reported titles" **[Verified]**. That is broad but thin on modern tech titles (e.g. "Staff ML Engineer", "Solutions Engineer", "RevOps"). **Implication:** seed from O*NET, add a curated overlay of modern titles and a seniority vocabulary (Intern → Principal/Distinguished, IC vs manager tracks), and keep `title → occupation → title family` links so a title family can carry its question pack.

## R-7. The Gmail filtering problem
- `gmail.modify`, `gmail.readonly`, `gmail.metadata`, `gmail.settings.basic` and IMAP are **restricted** scopes; server-side use needs a CASA assessment every 12 months (brief).
- CASA has moved to assurance levels AL0–AL2; Google picks the level. Lab list prices found today: ~$540–$1,800/yr (one claim), $675–$855 one-time AL1, $5,400 AL2 (TAC Security) **[Vendor]**. That is far below the brief's $15k–$75k figure and makes the OAuth route viable much earlier than the brief assumed.
- Unverified apps that use sensitive or restricted scopes show a warning and are capped at **100 new users in total** **[Verified]**.
- Apps Script: the only documented exemption from verification is same-Workspace-domain use **[Verified]**; a script a consumer copies into their own Gmail account shows the "unverified app" warning to that user. Because each copy is its own project, the 100-user cap applies per copy, not to us **[Estimate, verify in T-503]**.
- Gmail filters are importable XML (`apps:property` hasTheWord, label, shouldSkipInbox, etc.); `gmailctl` documents the format.

**New idea for Phase 1: plus-addressing.** Apply with `you+jobs@gmail.com` (the user's own address, not an alias on our domain, so it respects the brief's rule). One filter `to:(you+jobs@gmail.com)` then scopes all job mail exactly, and a second filter with rejection phrases (from the ATS sender domains) can label it and skip the inbox. No scopes, no CASA, no content leaves Gmail. Trade-off: some employers will see the `+jobs` tag; a few forms reject `+`.

**Implication.** Phase 1 = plus-address + generated filter XML. Phase 2 = user-owned Apps Script with label/archive only and an undo log. Phase 3 = OAuth `gmail.modify` beta (≤100 users) then CASA. Decision D-04.

## R-8. Tracking dashboard, statuses and the action queue
Table stakes. Simplify's extension tracks submissions; Jobright has a separate tracker **[Vendor]**. Our differentiator is that statuses after "submitted" are fed by inbox triage (acknowledged, assessment, interview request, rejection, offer), so the dashboard updates itself and the interview action queue fills automatically.

## R-9. Caps, plans, free tier, billing
Competitors: Sonara $2.95 trial then $23.95/4 weeks; others $6–30/month, free tiers, credit packs **[Vendor, from brief]**. Stripe supports usage-based billing with Meters and a credits-based model **[Verified, docs exist]**. Rough COGS per application with our design **[Estimate]**: tailoring on Sonnet 5.5 ≈ 8k in / 2k out ≈ $0.04 before caching; question answering ≈ $0.01; matching and classification on Sonnet 5.5 at low effort ≈ $0.005–0.01 (D-08: no Haiku); embeddings ≈ $0.00002; cloud browser (if used) < $0.01. Under $0.10 per application, so caps are a quality lever more than a cost lever.

## R-10. ATS scoring (Jobscan-style)
Keep a requirement-coverage view ("which posting requirements your facts cover, which they don't") instead of a keyword-stuffing score. It doubles as the match explanation and a resume-gap suggestion list.

## R-11. Interview coach (cole's expansion)
STAR = **Situation, Task, Action, Result** (cole's memory is right). Practice guidance converges on: build a *story bank* of 8–12 real stories mapped to competencies, predict likely behavioural and role questions, practise out loud with feedback on structure, specificity, measurable result and length, and spend less time on company deep-dives. **Implication:** the experience bank already holds the raw material; a prep pack can map stories to the posting's competencies with provenance, predict questions from the role's question pack + the posting, and run practice with a rubric. Text first, voice later.

## R-12. Agents (cole's expansion)
- **Follow-ups and outreach**: drafting is safe; *sending* needs a send channel. `gmail.send` is a sensitive (not restricted) scope, so it needs OAuth verification but not CASA **[Estimate from Google's scope tiers, verify in T-607]**. Start with drafts + mailto links.
- **Networking contacts**: no LinkedIn scraping; use public company team pages, engineering blogs, GitHub orgs, and contacts the user supplies.
- **LinkedIn posting**: LinkedIn offers an official "Share on LinkedIn" member-posting API **[Estimate, verify in T-606]**; if unavailable, copy-paste drafts.
- **Portfolio / personal site**: generate a static site from facts and projects; host on our CDN or export to the user's GitHub Pages.
- Competitors already ship "Insider Connections" (Jobright) and "Network Copilot" (Simplify) **[Vendor]**.

## R-13. Law and compliance
- Colorado's AI Act was repealed and replaced by SB 26-189 (signed 2026-05-14, effective **2027-01-01**); obligations fall on *deployers* making consequential employment decisions (employers), and tools that only draft or organise for human review are excluded **[Verified via Proskauer]**. A job-seeker tool does not appear covered, but legal review is still needed before launch.
- NYC LL144 and California ADMT rules are also employer-side. Privacy law (CCPA/CPRA, state laws) applies to us as a holder of resumes, EEO answers and email metadata.

## R-14. Security baseline
OWASP ASVS 5.0 (released 2025) is the target verification standard; Level 2 is appropriate for an app holding sensitive PII. Doc 05 maps controls to items.

---

### Sources
- Greenhouse Job Board API: https://docs.greenhouse.io/job-board.html
- Greenhouse reCAPTCHA on application forms: https://support.greenhouse.io/hc/en-us/articles/115005448066
- Greenhouse Real Talent: https://www.greenhouse.com/blog/introducing-greenhouse-real-talent
- Ashby posting API: https://developers.ashbyhq.com/docs/public-job-posting-api
- Lever API notes: https://100hires.com/lever-api.html
- ATS API comparison (2026): https://dev.to/chaazee/comparing-the-job-posting-apis-of-greenhouse-lever-ashby-smartrecruiters-and-recruitee-2026-4b60
- ATS company directory (CC BY 4.0): https://datahub.io/lastroundai-hiring-data/lastroundai-hiring-data/ats-directory
- Free job APIs survey: https://jobspipe.dev/blog/free-job-api
- USAJOBS API: https://developer.usajobs.gov/
- Google JobPosting structured data: https://developers.google.com/search/docs/data-types/job-posting
- O*NET 31.1 database and license: https://www.onetcenter.org/database.html
- OFCCP disability self-ID rule: https://www.orrick.com/en/Insights/2026/09/OFCCP-Eliminates-Disability-Self-ID-and-Utilization-Goals-for-Federal-Contractors-Key-Takeaways
- Google unverified apps: https://support.google.com/cloud/answer/7454865
- Apps Script client verification: https://developers.google.com/apps-script/guides/client-verification
- CASA assurance levels and costs: https://deepstrike.io/blog/google-casa-security-assessment-2025 and https://bright-softwares.com/blog/en/google-workspace/the-50000-gmail-add-on-myth-what-google-s-casa-certification-really-costs
- Gmail filter XML (gmailctl): https://github.com/mbrt/gmailctl
- Browserbase pricing: https://browserbase.com/pricing
- Voyage pricing: https://docs.voyageai.com/pricing
- Stripe usage-based billing: https://docs.stripe.com/billing/subscriptions/usage-based/how-it-works
- Durable workflow engines compared: https://upstash.com/blog/durable-workflow-engines-compared-every-major-option-in-2026 and https://docs.dbos.dev/explanations/comparing-temporal
- Colorado AI law rewrite: https://www.proskauer.com/blog/colorados-ai-law-gets-major-rewrite-what-now-for-employers
- Jobright vs Simplify features: https://jobright.ai/compare/simplify
- OWASP ASVS: https://owasp.org/www-project-application-security-verification-standard/
