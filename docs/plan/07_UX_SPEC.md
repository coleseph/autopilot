# 07 — UX spec

Autopilot should feel like a personal digital recruiter: it hunts, prepares, applies where it safely can, tells you what needs you, and coaches you once you're interviewing.

The ten kinds of people we design for, their stories and where their journeys break today are in [doc 19](./19_AUDIT_3_FINDINGS.md) sections 4 to 6; T-853 changes the order of section 1 below, and T-859 moves the personas here with a journey test for each.

The website opens with a chat, and a person sees matching jobs before they have an account: [doc 21](./21_START_CHAT_DESIGN.md) (T-863 to T-874). Section 1 below stays for people who sign up another way.

## 1. First-login journey (resumable; progress saved after every step)

1. **Pick your titles.** Search-as-you-type over the title catalog (O*NET + modern overlay), grouped by title family, with "people with this title also target" suggestions. Multi-select. Choose seniority per title (Intern → Principal / Director+), IC vs manager track.
2. **Create your first profile.** Pre-named from the titles ("Senior Backend Engineer"). Explain profiles in one line: "Make another profile later if you're targeting a different kind of role."
3. **Upload your resume.** PDF or DOCX. We parse it into roles and facts; the user reviews a list of facts with source highlights, edits, adds missing ones, marks any as "never use". This builds the experience bank that every application draws from.
4. **Standard application questions** (asked once, reused everywhere): legal name and preferred name, contact, links (LinkedIn URL, GitHub, portfolio), work authorization by country, sponsorship now/future, current location, relocation willingness, earliest start date and notice period, how-did-you-hear default, previously employed lists, references policy. **Voluntary self-identification** on its own screen: gender, race/ethnicity, veteran status, disability; each must be answered before continuing, with "I don't wish to answer" offered as a choice and nothing pre-selected, plus a short explanation of what it's used for and that it's encrypted and never shown to AI.
5. **Title-specific questions.** A short pack per title family (e.g. Software Engineering: years with your main languages, cloud platforms, on-call experience, system design scope, largest team led, security clearance). Answers are reused to answer screener questions without generating text on the fly.
6. **Targets.** Salary floor and target (per profile, currency, base vs total), locations (cities + radius, or anywhere in country), remote / hybrid / on-site acceptance, company size, industries, excluded companies, visa needs.
7. **Autonomy and pace.** Default One-tap. Daily cap (default 10), fit threshold (default 70), Auto lane off (explained, can enable later per profile after MFA).
8. **Connect Gmail** (D-04): Google sign-in for Gmail access with a plain-language explanation (we label and archive job emails, never delete, never store email text, undo anytime), then a dry-run preview of what would move. Users who decline get the filter-file fallback.
9. **Install the extension** with a pairing code.
10. **First results.** The job feed fills within minutes; show the first 10 matches with explanations.

## 2. Information architecture (left nav)

| Section | What it owns |
|---|---|
| **Today** (home) | the action queue: needs-you items, One-tap applications ready to review, interviews to schedule, follow-ups due, weekly insight card |
| **Jobs** | per-profile feed in three tabs: **Auto**, **One-tap**, **Manual**; each job shows fit score, why, knockouts, lane reason, posting age, ghost-risk badge; save/skip/"not interested because…" (feeds tuning) |
| **Applications** | pipeline board and table: queued → drafted → submitted → acknowledged → assessment → interview → offer / rejected / ghosted; each application opens to its timeline, exact submitted artifacts, provenance view, emails linked, strength score |
| **Interviews** | interview action queue (ready to schedule, upcoming, follow-ups) and the **Coach**: prep pack per interview, story bank, practice sessions |
| **Profiles** | list of profiles; each with titles, resume variants, targets, answer overrides, autonomy, caps; duplicate profile |
| **Experience** | the experience bank (roles, facts, projects, skills), voice profile, banned phrases |
| **Answers** | universal answer bank by category, title packs, questions learned from forms ("we saw this question 4 times; answer once") |
| **Inbox** | inbox setup phase, rules, recent classified emails (metadata only), undo, dry-run preview |
| **Insights** | funnel by profile/lane/fit band/source, response rates with confidence ranges, recommendations with "apply this change" buttons |
| **Agents** | follow-ups, outreach to top prospects, portfolio site, content drafts; each shows pending approvals, history, caps, kill switch |
| **Settings** | account, security (passkeys, sessions, MFA), billing, data export/delete, integrations |

## 3. Key screens

- **Review (One-tap):** left = posting with highlighted requirements; right = tailored resume where hovering a bullet shows its source facts; below = every form answer with its source (bank / pack / composed / needs you). Buttons: Edit, Approve and open in extension, Skip.
- **Needs you item:** what's missing and why ("New question: 'Describe a time you disagreed with a PM' — no stored answer"), suggested answer composed from facts with provenance, Save to bank, Use once.
- **Application detail:** timeline (every event with actor and time), artifacts, emails, strength breakdown, notes.
- **Insights recommendation card:** "Applications to postings under 7 days old got replies 2.4× as often (range 1.6–3.5×, 64 applications). Prioritise fresh postings?" [Apply] [Dismiss].
- **Coach prep pack:** likely questions (behavioural, role, company), story bank mapped to each question with STAR outline and source facts, gaps to prepare, questions to ask them, 10-minute company brief with sources; Practice button.

## 4. Extension UX
Side panel on supported ATS pages: "Autopilot has this application ready (fit 84)". Fill → highlights every filled field and any field needing the user → user clicks the site's own Submit → panel confirms and records the submission. On unsupported pages: "Save this job" (URL + title only).

## 5. Accessibility and quality
WCAG 2.2 AA; keyboard-complete; visible focus; reduced motion; all states (empty, loading, error) designed; plain-language copy; no dark patterns around caps or billing.
