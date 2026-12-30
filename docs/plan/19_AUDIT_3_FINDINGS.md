# 19 — Audit 3 findings (job database, events, interview preparation, journeys; 2026-12-28)

**Asked for by cole on 2026-12-28.** Scope: the code and the plan at commit `fa69299`, with the crawler that builds and keeps a database of hundreds of thousands of jobs as the first priority; then job fairs and networking for students and employers, interview preparation, and the experience of every kind of user. **Output:** 44 findings (F-46 to F-89, continuing doc 14) and the 42 W11 items in doc 08 that close them (T-821 to T-862). Hit lists are in doc 20.

**How it was done.**

- **Measured.** A cold start of 9,000 boards was simulated on a real Postgres 16 with the T-950 simulated clock and the real worker code, using realistic numbers of postings per board. A second probe put one bad posting among good ones through `refreshBoard` for each case below. The pay overflow was reproduced in psql. The nightly load failure was read from its job log (run 52101366943).
- **Read.** The source framework, connectors, scheduler, pipelines, coach, onboarding, jobs feed, employer app, operator console, and the T-976 fair design.
- **Researched.** Career fair, candidate and hiring-technology studies (section 8).
- **Not done.** Nothing was fetched from a real hiring system and nothing is deployed. No real users were interviewed: the stories in section 5 rest on published studies and the product itself, and T-859 includes a script for sessions with real people. Findings marked *read* come from the code and were not reproduced.

## 1. The headline

**The first full crawl would never load Greenhouse, the largest source we have.** In the simulation, after two hours none of 4,500 Greenhouse boards had saved a job. 2,912 of them were marked failing, 12,000 requests had been spent on them, and SmartRecruiters and Workable had not been tried at all. 67,000 of about 311,000 jobs were stored.

| Hiring system | Boards | Loaded after 2 h | Failing | Jobs stored |
|---|---|---|---|---|
| Greenhouse | 4,500 | 0 | 2,912 | 0 |
| Lever | 2,000 | 2,000 | 0 | 50,000 |
| SmartRecruiters | 600 | 0 (never tried) | 0 | 0 |
| Ashby | 1,200 | 500 | 0 | 15,000 |
| Workable | 500 | 0 (never tried) | 0 | 0 |
| Recruitee | 200 | 200 | 0 | 2,000 |

The cause is that one refresh must finish every posting's detail call, one after another at two requests a second shared by the host, inside a 90 second deadline (the lease is 120), and it saves nothing if it does not. No test saw it because every crawler test used one posting per board and no detail calls.

Three more headlines:

- **One bad posting blocks an employer for ever** (F-47), and after loading, matching duplicates would need about 62 days for 300,000 jobs (F-50).
- **Events exist only as a design for one shape**, a staff-run video fair, while 94% of career centres run fairs in person and 33% online. No school, student or organiser exists in the product.
- **Preparation and resumes ignore projects, education and volunteering** (F-71), so the coach has nothing to work with for most students.

## 2. Findings

Severity: **Critical** breaks the product or the plan's main goal; **High** is a real defect or a missing part people need; **Medium** is a clear cost.

### The job database

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-46 | Critical | A board is saved only if every detail call finishes inside one refresh deadline, so large boards never save anything and restart from zero after a backoff. | Cold-start probe above; `packages/sources/src/core/lanes.ts`, `CRAWL_LANES.ats_feed` (`deadlineSeconds` 90, `leaseSeconds` 120). Greenhouse's list already returns full text with `content=true` | T-821 |
| F-47 | Critical | One posting that does not parse fails the whole board, on every try. | Probe: 99 good postings and one with an `http://` link, an empty title, a 301-character title, or one detail of an unknown shape: 0 stored, status failed. Same for an http apply link on Ashby and careers link on Recruitee. Whole-list `parse` in the connectors, no isolation in `toJobRecord` | T-822 |
| F-48 | High | Pay is a 32-bit integer; a yearly salary above 2,147,483,647 (normal in rupiah or dong) fails the insert and with it the board. | psql: "out of range for type integer"; `packages/db/src/schema/discovery.ts` (`comp_min`, `comp_max`) | T-822 |
| F-49 | Critical | The 16 slots of a lane are shared by all hosts, so the busiest host starves the rest. A host pause longer than the refresh deadline counts as a failure; an aborted refresh keeps its place in the limiter's line; `hasDemand` is hard-coded false, so the 6 hour cadence never applies. | Cold-start probe (two systems never tried); `DEFAULT_MAX_PAUSE_WAIT_MS` (5 min) against 90 s and 240 s deadlines; `claimBoards` | T-823 |
| F-50 | High | Duplicate matching runs hourly over 200 jobs, one query per job, in one transaction. Roles, and so search, wait for it: 4,800 a day, about 62 days for 300,000. *(read)* | `runDedupePass` default limit and its schedule | T-824 |
| F-51 | High | Rule-based cleaning (title, place, level) shares the model budget: 50 jobs every 5 minutes, none when the budget is spent (about 21 days for 300,000). Embedding does 256 every 5 minutes (about 4 days). *(read)* | `pacedClaimLimit`, `apps/workers/src/enrich/pass.ts` | T-824 |
| F-52 | High | A response over 5 MB fails for good, and three systems return a whole board with text in one response. SmartRecruiters listings stop at 5,000. *(read; how many employers are affected is not known)* | `DEFAULT_LIMITS.maxBytes` | T-825 |
| F-53 | High | When one posting changes on Lever, Ashby, Workable or Recruitee, every row of the board is rewritten with its text; every last-seen mark rewrites a row with about 17 indexes. *(read)* | upsert in `packages/db/src/discovery.ts` | T-826 |
| F-54 | High | Closed jobs keep their full text for two years in the live table, and the sweep of `job_enrichments` is marked but not built. *(read)* | `packages/core/src/privacy/retention-rules.ts` | T-827 |
| F-55 | High | Nothing measures how complete or fresh the database is, and the reason a board failed is dropped before it is stored. | `toBoardCheck` in `apps/workers/src/discovery/tick.ts` returns `{ status: 'failed' }` and discards `error`; no crawler page in `apps/admin` | T-828 |
| F-56 | High | The health check covers 200 boards a day (45 days for one pass) and three of six hiring systems. A 404 seen by the crawl does not retire a board. *(read)* | `runHealthPass`, `probeUrl` | T-829 |
| F-57 | Medium | Lever keeps one location and Ashby drops secondary ones; hourly and monthly pay is dropped; Lever's EU host is not read. *(read)* | `packages/sources/src/ats/lever.ts:61`, `ashby.ts` | T-830 |
| F-58 | High | Vector matching takes 800 jobs from all open ones and then drops those not fully enriched; it filters neither duplicates nor place. The 500,000-job benchmark was never run. *(read)* | `recallJobs` in `packages/db/src/match-repo.ts`; T-308 AC 1 | T-831 |
| F-59 | Critical | No test runs the crawler at a realistic size, and the capacity document's headroom leaves out the lease, serial details and every step after the crawl. | T-950 AC 1 test (one posting a board, no details); `docs/runbooks/capacity.md` | T-832 |
| F-60 | High | The nightly load run is red for a reason that has nothing to do with load: the outbox part calls `currentOrigin()` outside a trace, after all route budgets passed. | Run 52101366943: `NoActiveSpanError` at `apps/api/load/harness.ts:72`; issue #681 | T-833 |
| F-61 | High | There is no way to go from an empty database to a full one in safe stages, and the real directory has never been imported. The import command waits in an open pull request (#819). | `package.json` scripts; #819 | T-834 |

### Job fairs and networking

Nothing is built. The T-976 design is sound on sharing, slots, queue and video, and its rules stay.

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-62 | High | One event shape only: staff-run, online, one-to-one, 10 to 15 employers. No kinds, places, hosts or life cycle to grow into. | `docs/design/T-976.md` sections 1 and 2 | T-835 |
| F-63 | High | No school, student organisation or organiser exists, and no one but staff can create an event. | same; `apps/employer/src/app` | T-836 |
| F-64 | High | No reminders, calendar, time zones, waitlist, or rule for filling empty slots near the day, although 34% of registrants came on the last day or the one before. | same; Handshake report | T-837 |
| F-65 | High | No preparation for an event: who to meet, what to say, what to ask, whether the camera works. | same; University of Hawai'i study | T-838 |
| F-66 | Medium | No networking: information sessions, panels, coffee chats with employees, alumni or mentors. | same | T-839 |
| F-67 | High | Nothing for in-person fairs, which is where students are. | same; NACE benchmarks | T-840 |
| F-68 | High | After the event the employer gets a list and the candidate gets nothing; no outcomes are measured for anyone. | same | T-841 |
| F-69 | Medium | No event screens in the phone app. | same; parity tables | T-842 |
| F-70 | Medium | No plan for an absent recruiter, access needs, an interpreter as third person, or a provider outage. | same, section 7 | T-843 |

### Interview preparation

Built and good: a pack per interview, stories from real facts, gaps, questions to ask, a sourced company brief, spoken practice with a rubric and spaced repetition.

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-71 | High | Only facts from jobs count, for the coach and for the resume writer. | `packages/db/src/tailoring.ts:68,73` (`kind = 'role'`); `storyItems` in `apps/workers/src/coach/prep.ts`; the `projects` table is not read | T-844 |
| F-72 | High | Four stages only. Nothing for AI or one-way video, assessments, take-homes, coding, design, case or panel. | `STAGES` in `packages/core/src/coach/questions.ts` | T-845 |
| F-73 | High | No help with "tell me about yourself", "why us", a gap or a change. | no such part in `packages/core/src/coach` | T-846 |
| F-74 | High | An interview found in email that is not surely matched has no application, starts no preparation and cannot be linked by hand. Reply deadlines end at midnight UTC. No calendar, place, format or interviewer. | `packages/inbox/src/gmail/worker.ts` (`applicationId: ... : null`), no UPDATE of `interview_items.application_id` in the code; `packages/core/src/interviews/queue.ts` (`T23:59:59Z`) | T-847 |
| F-75 | High | Practice is one question at a time; there is no full interview with follow-ups. | `packages/core/src/coach/practice` | T-848 |
| F-76 | Medium | Nothing after the interview but a "send thank you" reminder; what was asked is lost before the next round. | `reminderFor` | T-849 |
| F-77 | Medium | The journey ends at "offer": no comparison, ranges or negotiation practice. | no such module | T-850 |
| F-78 | Medium | The 20 question packs are for experienced people in and near tech; nothing for interns, new graduates, career changers or other fields. | `packages/intents/interview-packs`; `FAMILIES` | T-851 |

### Journeys and screens

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-79 | High | The job card shows a fit score but not place, pay, remote or office, work type or the posting's link; there is no save, sort or filter. | `QueueItem` in `packages/contracts/src/routes/queue.ts`; `apps/web/src/app/(app)/jobs/page.tsx` | T-852 |
| F-80 | High | Onboarding puts nine steps that cannot be skipped before the one that shows jobs, sends people to other pages, and trusts "I have finished this step". | `packages/core/src/onboarding/steps.ts`; `apps/web/src/app/(app)/onboarding/page.tsx` | T-853 |
| F-81 | High | The product does not know what a student is: no graduation date in the profile, no internship or first-job path. The only trace is a level key and a form answer. | search for graduation, student, enrolled: `packages/intents/src/taxonomy/experience.ts:102` only | T-854 |
| F-82 | Medium | People who need sponsorship get a warning only when a posting refuses it. | `knockouts` in `QueueItem` | T-855 |
| F-83 | Medium | Career changers and people who need work soon get the same flow as someone browsing. | profiles and Today pages | T-856 |
| F-84 | High | A signed-out visitor sees only a sign-in page. | `apps/web/src/app` has no public page besides sign-in and hand-off pages | T-857 |
| F-85 | High | The employer app has organisations and members but no next step, no path for a small business, no hiring-manager role and no applicant view. Designs exist for jobs and sending, not for the journey. | `apps/employer/src/app` | T-858 |
| F-86 | High | Doc 07 names no users. No test follows one kind of person from start to finish, and no real person has tried the product in a planned session. | `docs/plan/07_UX_SPEC.md`; `tools/system-test` | T-859 |
| F-87 | Medium | Staff have separate pages and no list of what waits for a person. | `apps/admin/src/routes` | T-860 |

### Technical debt

| ID | Severity | Finding | Evidence | Item |
|---|---|---|---|---|
| F-88 | High | Generated files committed in several copies collide between lanes. #822, #820 and #819 are approved or nearly so and all stopped there. | `git merge-tree` against main: `_journal.json`, the 0116 snapshot, `register.generated.ts` (two packages), `classification.generated.ts` | T-861 |
| F-89 | Medium | The status tool shows an item as merged after its first part. T-961, T-966, T-968 and T-969 look finished and are not usable. | `tools/plan/status.py`; designs list 2 to 5 parts | T-862 |

Noted without an item: large files are down from audit 2 but `infra/src/constructs/compute.ts` (980 lines) and `packages/db/src/schema/platform.ts` (971) are the next to split when touched. Three TODOs remain in the code, and all name an item.

## 3. Targets for the job database

These are what "building and maintaining" means. T-828 measures them, T-832 proves them nightly.

| Measure | Target |
|---|---|
| Open jobs held after the first full crawl of the seed directory | 300,000 or more, in 24 hours |
| Coverage: postings stored against postings listed, per hiring system | 95% |
| Boards checked inside their cadence | 95% |
| New posting to searchable | 2 hours at the median once its board is read |
| Removed posting to closed | next successful check, at most 24 hours |
| Requests over a host's budget | none |
| Processing backlog at 300,000 jobs | cleared in 2 hours, with no model calls needed for search |

Growth beyond the seed (about 9,900 companies) comes from items already planned: the aggregator feeds (T-951), the source finder (T-971), careers-page markup (T-972) and more hiring systems (T-973). They wait for T-821 to T-823, because adding boards to a crawler that cannot finish them makes it worse. As a yardstick, one commercial feed claims 320,000 career sites on 106 hiring systems and 3.5 million jobs a month (vendor claim).

## 4. The people we design for

| Persona | What they want | What goes wrong today |
|---|---|---|
| **New graduate or student.** Little paid work, nervous, on a phone | a first job or internship; someone to talk to; to know what to say | F-71, F-73, F-78, F-81, all events findings |
| **Working person looking quietly** | good matches only; nobody finds out | F-79; D-28 rules are planned, not built |
| **Laid-off person, needs work soon** | speed, structure, replies | F-80, F-83 |
| **Career changer** | to be seen for what carries over | F-71, F-78, F-83 |
| **Person who needs sponsorship** | not to waste weeks on closed doors | F-82 |
| **Person using a screen reader or needing adjustments** | to do every step alone; to ask for a change without telling why | F-70, F-86 |
| **Recruiter at a mid-size company** | fewer, better applicants; no second system to update | F-85; T-970 and T-974 are planned |
| **Shop owner without a hiring system** | one form, one link, honest applicants | F-85 |
| **Career centre staff or student organiser** (one per 1,381 students) | an event that runs itself and numbers to show for it | F-62, F-63, F-68 |
| **Operator (staff)** | to see what is broken and what waits | F-55, F-87 |

## 5. User stories and the journey each belongs to

**Finding and applying**

- J-1 As a new person I see real jobs that fit before I hand over my resume. (T-853)
- J-2 As anyone I can tell from the card whether a job is worth a minute: place, pay, type, age. (T-852)
- J-3 As a student I see internships and first jobs that match my graduation, and "entry level" means it. (T-854)
- J-4 As someone who needs a sponsor I see the employer's record before I spend an evening. (T-855)
- J-5 As a changer I see what carries over and the two gaps that matter. (T-856)
- J-6 As someone laid off I get a weekly plan and the freshest postings first. (T-856)
- J-7 As a person with projects and no job history I get a resume that is honest and not empty. (T-844)
- J-8 As anyone I can trust that a job shown is open and that jobs at my employers are not missing. (T-821 to T-834)

**Interviewing**

- P-1 When an interview email arrives, it is on my list with the right job, time and zone. (T-847)
- P-2 I know what kind of interview it is, what is judged, and what to do in the days I have. (T-845)
- P-3 I can say who I am in 30 seconds without sounding rehearsed. (T-846)
- P-4 I can go through a whole interview, with follow-ups, before the real one. (T-848)
- P-5 When a machine interviews me I know it, and I know what I may ask for. (T-845)
- P-6 Afterwards I note what they asked, thank them, and the next round builds on it. (T-849)
- P-7 With an offer in hand I can compare and ask for more. (T-850)

**Events**

- E-1 As a student I can see who will be there, for which roles, and whether they would hire someone like me. (T-837)
- E-2 I register in a minute and do not forget. (T-837)
- E-3 I arrive knowing the five employers I want and my first sentence to each. (T-838)
- E-4 At a table I share my resume by letting them scan my code, and I choose what they get. (T-840)
- E-5 Online, I know my place in the line and what happens if my call drops. (T-976, T-843)
- E-6 I can come to learn, not to be judged: a talk, a panel, a coffee chat. (T-839)
- E-7 I can ask for an interpreter or a written chat in private. (T-843)
- E-8 The day after, I know who I met, and my thank-you notes are ready for me to send. (T-841)
- E-9 As school staff I can set up a fair, invite employers and see it fill without a spreadsheet. (T-836)
- E-10 As school staff I can report attendance and outcomes without reading students' private data. (T-836, T-841)
- E-11 As a recruiter I can note who I liked in ten seconds, even with no signal. (T-840)
- E-12 As a recruiter I leave with the people who agreed to share, in my order, and next steps sent. (T-841)
- E-13 As a host I see a missing recruiter at once and the line is taken care of. (T-843)
- E-14 As an alum or mentor I offer an hour a month and stay in control of who contacts me. (T-839)

**Hiring**

- H-1 As a recruiter I start with my existing postings and see the first applicant without training. (T-858)
- H-2 As a shop owner I post a job in ten minutes with no careers page. (T-858)
- H-3 As a hiring manager I see my own jobs only and what is waiting for me. (T-858)
- H-4 As an applicant I hear back by a date I was told, even if it is a no. (T-858)

**Running it**

- O-1 As an operator I can say how many jobs we have, how fresh they are, and why a board fails. (T-828)
- O-2 I have one list of what waits for me and what is late. (T-860)

## 6. Where each journey breaks

| Stage | Seeker | Student at an event | Employer |
|---|---|---|---|
| Discover the product | sign-in page only (F-84) | no public event page (F-64) | nothing public (F-84) |
| First value | after nine steps (F-80) | nothing before the day (F-65) | none after creating the organisation (F-85) |
| Decide | card lacks the facts (F-79) | no view of who fits (F-65) | no applicant view (F-85) |
| Act | works, one tap or automatic | booked calls only (F-62, F-66, F-67) | designed, not built (T-968, T-969) |
| Recover from trouble | good: Needs you | weak: absent recruiter (F-70) | none |
| Follow through | ends at the interview (F-76, F-77) | nothing (F-68) | nothing (F-68) |

## 7. Rules that shaped the items

- Nobody's words are invented: a class project stays a class project (T-844), a career gap has only the reason the person gives (T-846).
- Autopilot does not sit an assessment or an interview for anyone, and does not touch a bot check (T-845).
- Schools and employers get what each person chooses to share, by that person's own action (T-835, T-840).
- No model ranks people for an employer (T-858), as decided for T-977.
- The crawler stays inside every host's budget, robots rules and pauses while it gets faster. LinkedIn, Indeed and Glassdoor stay out.

## 8. Sources

- Student fair attendance and results: [NACE 2024 student survey](https://naceweb.org/talent-acquisition/student-attitudes/more-than-half-of-students-attended-a-career-fair-in-the-past-12-months) (20,482 students; over half attended a fair, more than 45% of attendees were offered an interview, nearly a quarter a job).
- In person against online: [NACE Career Services Benchmarks](https://naceweb.org/career-development/trends-and-predictions/employers-students-favor-in-person-career-fairs) (551 centres; 93.9% in person, 33.2% virtual; median students per virtual fair fell from 295 to 93, in person rose from 419 to 700; 1,381 students per professional).
- Online fair behaviour: [Handshake fall 2021 benchmark report](https://go.joinhandshake.com/rs/390-ZTF-353/images/Handshake-Fall-2021-Virtual-Fair-Benchmark-Report.pdf) (69% of registrants booked, 77% of those attended, 34% registered on the day or the day before).
- What goes wrong online: [Tufts virtual fair help page](https://careers.tufts.edu/resources/virtual-career-fair-troubleshooting-and-faqs/).
- Preparation and follow-up at one fair: [Lee et al. 2025, University of Hawai'i](https://arxiv.org/html/2509.10717v1) (86 computer science students; 45% prepared little or not at all, median five of 29 employers visited, 49% slightly or not at all confident of hearing back). One school, one fair.
- First-generation students: [Hiration guide](https://www.hiration.com/blog/preparing-first-generation-students-career-fairs-higher-ed/) (practice advice; its figures have no linked source and are not used here).
- Why networking matters: [Ashby referrals report](https://www.ashbyhq.com/talent-trends-report/reports/referrals) (38 million applications, 2021 to 2024: 40% of referred applicants reach an interview against 3% of inbound).
- AI interviews: [Greenhouse 2026 candidate report](https://www.greenhouse.com/blog/2026-candidate-ai-interview-report) (2,950 seekers; 63% of US seekers had one, 70% were not clearly told, 51% never got an outcome).
- Silence and missing pay: [Resume Genius 2026 survey](https://www.cpapracticeadvisor.com/2026/05/13/what-is-job-seekers-no-1-hiring-frustration/183319/) (1,000 US seekers; 55% no reply after applying, 44% after an interview, 31% no salary shown).
- Seed directory and postings per company: [LastRound AI data on DataHub](https://datahub.io/lastroundai-hiring-data/lastroundai-hiring-data) (9,935 companies; 101,432 postings at 2,704 companies; CC BY 4.0).
- Hiring system interfaces: [Greenhouse Job Board API](https://docs.greenhouse.io/job-board.html) ("Requests may be rate limited for security and traffic reasons"; no number given), [comparison of five posting APIs](https://dev.to/chaazee/comparing-the-job-posting-apis-of-greenhouse-lever-ashby-smartrecruiters-and-recruitee-2026-4b60).
- Yardstick for size: [Fantastic.jobs listing API](https://apify.com/fantastic-jobs/career-site-job-listing-api) (vendor claim).

The probe code and its output are kept outside the repository, in the project's files under `audit-3/`; T-832 turns the probe into a permanent test.
