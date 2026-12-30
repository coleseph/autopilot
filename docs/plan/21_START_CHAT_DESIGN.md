# 21 — Landing page chat: from "what jobs are you looking for?" to the first application

**Asked for by cole on 2026-12-30.** The website opens with one question in a chat. The visitor describes the job, the software asks for what is missing, says how many jobs match and what two more answers would add, and then the visitor creates a profile and starts automatic applying. A paywall comes later. **Output:** this design, D-30 to D-32 in doc 03, ADR-0036, and the W12 items T-863 to T-874 in doc 08 (order in doc 22). There is a clickable [mock-up](https://claude.ai/artifact/F3anLFg1Kzq6UeL2wQBYP3), private to cole until shared.

This document sets the product rules. Items marked as an Opus design still write their own `docs/design/T-xxx.md`; where the two differ, that design says why.

## 1. The journey

| Step | The visitor sees | What happens | Account? |
|---|---|---|---|
| 1. Ask | "What jobs are you looking for?", one box, three examples, "Start with my resume" | nothing is stored until they send | no |
| 2. First count | one line back, the number of jobs that fit, the number that depend on answers | message read into facts, facts counted | no |
| 3. Two questions | one question at a time, each with tappable answers, free text and Skip; the count moves after each | the picker (section 4) chooses them | no |
| 4. Jobs and resume | up to five sample jobs with place, pay and age; an offer to add a resume and rank the best first | resume read into a short summary | no |
| 5. Save | "Save this and start applying", Google or email | the facts move to the new account | created here |
| 6. Get ready | the same conversation, one card at a time: resume facts, one job, employer questions, the first application, then how to send the rest | existing consent, self-ID and send-approval rules | yes |
| 7. Start | "Autopilot is on", what is being prepared, what will need a click | the existing pipeline starts | yes |

**Targets.** First count within 60 seconds and at most two messages. From landing to "Autopilot is on" in under 10 minutes for someone with a resume file at hand. Nobody is asked for an email to see a count. T-872 measures these; they are goals, not measurements.

**It looks like a chat and works like a short form.** In one small study of 50 people answering a designer's questions, chat with choices gave clearer answers than chat with free text only, and people disliked choices when none of them fitted ([Exploring conversational AI and response types, 2025](https://arxiv.org/html/2506.11610v1)). So every question has both. A panel, "What I know so far", lists each fact, and every one can be changed or removed there. A link, "Use a form instead", shows the same facts as a plain form.

## 2. The facts

One schema, `StartFacts`, in `packages/contracts`. Each fact has a value, where it came from (`said`, `tapped`, `resume`) and whether the person confirmed it.

| Fact | Class | Needed for | Asked |
|---|---|---|---|
| Kind of work (1 to 5 catalogue titles) | S1 | the first count | always |
| Place, or remote | S1 | the first count | always |
| Level | S1 | a better count | when matching jobs depend on it (section 4) |
| Lowest pay | S2 | a shorter list | when many jobs fit (section 4) |
| Work type (permanent, contract, internship) | S1 | a better count | when matching jobs depend on it |
| Needs visa sponsorship, now or later | S2 | a better count | when matching jobs depend on it |
| US citizen or permanent resident; clearance | S2 | jobs that require it | only when matching jobs state it |
| Resume file | S2 | ranking, and every application | offered at step 4, needed before the first application |
| Legal name, contact, standard questions | S2 | the first application | after the account |
| Veteran, disability, gender, ethnicity | S3 | forms that ask | after the account, on a card |

**Veteran status is not one of the matching facts.** cole listed it among the first questions. It stays in the flow, but it moves to step 6, for three reasons that already bind us: it is S3 and may never reach a model or a log (CLAUDE.md, ADR-0013), a chat message is read by a model, and it must not change which jobs a person is shown. It is a card with its own encrypted save, outside the message stream, with nothing pre-selected and "I don't wish to answer" offered.

**Citizenship is asked narrowly.** The US Department of Justice says employers may generally ask about the right to work and the need for sponsorship, and recommends against asking for citizenship status itself ([IER FAQ](https://www.justice.gov/crt/frequently-asked-questions-faqs)). We are not the employer, but the same care applies: ask about sponsorship in general, and about "US person" status or clearance only when postings the person would otherwise match require it, and say how many. Counsel to confirm the wording.

**What people volunteer.** Someone may type "I'm a disabled veteran" in the first box. A deterministic screen (`redactForModel` and new free-text rules for S3 wording) runs before anything is stored or sent. The S3 words are dropped, and the reply says: "I left out one personal detail. Employers sometimes ask for it, and you can answer privately later." When the screen finds such wording but cannot cut it out cleanly, the message gets no model call and is read by rules only. The screen cannot catch every wording: T-864 allows it to miss 2% of its labelled set, and those words would reach the model. T-863 records that as an accepted risk, and the box's hint asks only for the work, the place and the pay.

## 3. How a message becomes facts

1. **Rules first.** The title catalogue, the place gazetteer, and the pay and remote parsers read the message. "Backend engineer, remote, $150k" needs no model.
2. **Then one model call,** only when words are left over that rules did not use. The route `readStartMessage` (Sonnet 5.5, low effort) returns a patch to `StartFacts` and nothing else. Each value must point at words in the message; code checks this and drops the rest, as resume parsing does.
3. **Code writes the reply.** Every sentence comes from templates in `packages/core/src/start`. Model text is never shown. This keeps counts true, stops the page being used as a free general chatbot (AB-10) and makes a hostile message harmless.
4. **Anything unclear is a question,** not a guess. "Manager" leads to a choice of three titles.
5. **No model, no problem.** If the visitor declines AI, the budget is spent or the provider is down, steps 1, 3 and 4 still work.

The page says plainly that it is software. California law bans misleading people about a bot in order to sell to them, and clear disclosure avoids that ([Bus. & Prof. Code 17941](https://california.public.law/codes/ca_bus_and_prof_code_section_17941)). It has no human name, face or typing delay.

## 4. The two numbers and the two questions

cole's line was "I've matched you to X jobs, but could optimize to Y if you answered these 2 questions". The numbers must be true, so they are defined like this over the open roles in `job_search`:

- **Fits:** the role passes every fact we have, and depends on no fact we do not have.
- **Depends:** the role passes every fact we have, and depends on at least one fact we do not have.

Nearly every role has a level and a work type, so having one is not enough to depend on it. This table is the whole rule. T-864 holds it as code, and both the count and its brute-force test follow it.

| Fact | While we do not know it, a role depends on it when | Once we know it, a role passes when | What an answer rules out |
|---|---|---|---|
| Level | it states a level other than mid or senior (junior, staff and above, any management level) | its level is the person's or one step either side on the same ladder; management counts only if the person said management | every other stated level, mid and senior roles included |
| Lowest pay | never | the top of its stated yearly range is at or above the figure | roles whose whole range is below it |
| Work type | it states contract, temporary or internship | its type is one the person chose | the types not chosen, permanent included |
| Sponsorship | it states that it does not sponsor | the person needs none, or it does not say that it does not sponsor | if they need it, roles that state they do not sponsor |
| US person | it states that it requires one | the person says yes, or it does not require it | if they say no, roles that require it |
| Clearance | it states that it requires one | the person holds one, or it does not require it | if they hold none, roles that require it |

- A role that states nothing about a fact never depends on it and always passes it. Its card says "pay not given" or "level not given". Pay in another currency counts as not given.
- An intern role depends on work type, not on level. The two ladders are junior, mid, senior, staff, principal, distinguished; and manager upwards.
- A role can depend on two facts. It fits when both are answered and it passes both.
- A skipped question leaves the fact unknown.
- Titles and place are always known before the first count, so nothing depends on them.

The reply is "**412 jobs fit that.** Another 236 depend on two answers." After the answers it reports what happened, up or down: "598 fit you now."

The mock-up's numbers are possible under the table. For "Backend engineer, remote, $150k or more", 412 roles are mid, senior or give no level, and do not refuse sponsorship. Of the 236, 171 depend only on level and 65 only on sponsorship. "Senior" lets in the 121 staff roles and rules out the 50 junior, principal and management ones: 412 + 121 = 533. "No visa needed" lets in all 65: 598. "I need a visa" lets in none: 533. "Staff" would rule out the mid roles among the 412, and the reply would say so.

The reply never says that an answer "unlocks" jobs, because an answer can also rule them out.

**Which questions.** For each askable fact, count the *depends* roles it would help settle. Take the pair that settles the most together; ties go to the less personal fact, in the order of the table. Ask none that would settle fewer than 5 roles or 2% of the total (fits plus depends). Nothing depends on lowest pay, so it is asked for another reason: when a question is still free, more than 200 roles fit and at least half of them state pay. The question then says that it makes the list shorter. When nothing useful is left, offer one widening instead, with its real number: "Hybrid jobs in Austin would add 80."

**Few or none.** Under 20 matches, show them all and offer the widening that adds most. At zero, say so, offer the nearest titles, and offer an alert once there is an account (T-963).

**Very many.** Every count stops at 10,000 and then reads "10,000+" (`LIMIT 10001`, T-961 D8). That holds for the two numbers, for each fact and for each pair. The picker treats a stopped count as 10,000, so two stopped counts are a tie and the order of the table decides; the 2% rule uses the stopped total. When the number was stopped both before and after an answer, the reply says "still more than 10,000" and claims no change. A widening is not offered when the count is stopped.

**Speed.** The count returns within 500 ms at the 95th percentile with 500,000 open roles.

## 5. Before there is an account

This is the first time that a person we do not know can store something and cause a model call, so it gets its own small, closed area (T-863).

- **A guest is not a user.** `guest_starts` is a separate table with its own database role. Nothing in `users` exists until sign-up. No other process can read it except the claim step.
- **Contents.** The confirmed facts, sealed, and at most one resume file and its summary. Raw messages are read and dropped, never stored or logged.
- **Lifetime.** Deleted 24 hours after the last action, on "Clear everything", or when claimed. The guest's key lives only in the shared key store (T-709) with a 24 hour expiry, never in the database, in any wrapped form. So a database backup, which can go back 35 days, holds only sealed text without its key. The key store takes no snapshots of these keys; if it loses one, the guest starts over. A restored database drops every guest row and file before it serves traffic, as a step of `docs/runbooks/restore.md`.
- **The cookie** is a `__Host-` cookie: random, `HttpOnly`, `Secure`, `SameSite=Lax`, no data in it. It is set when the first message is sent, not on arrival. The server never accepts an id that it did not issue, and it issues a new id when the first fact is stored, whatever cookie came with the request. Otherwise someone who planted a cookie would know its value and could read what the next person types.
- **Consent** (D-31). The line under the box names the provider and says that sending lets it read the message; the resume button has its own line. The version shown is recorded with the guest. After sign-up the full AI question (T-924) is asked once, because it covers more. The phone app keeps its explicit question first.
- **Limits.** There are two kinds, and they end differently. The numbers are configuration; T-863 sets the first ones and T-874 tests them.

  | Kind | Per guest | Per signed client address (T-802) and hour | For everyone | Past it |
  |---|---|---|---|---|
  | Model | 20 messages, 12 model calls, one resume read | 30 new guests with model calls | a daily guest budget in dollars, separate from the users' budget | the page goes on by rules only, and says so |
  | Counts | 60 | 600 | | no new count: a plain refusal, the last count stays on the page, sign-up is offered |
  | Jobs shown | 25 different jobs | 250 different jobs | | no new sample jobs: a plain refusal, counts go on, sign-up is offered |

  A count is any request that recounts, whether it came from a message, a tapped answer, the panel or the form. Rules-only mode does not lift the count and job limits, because counting needs no model.
- **No cookie, no way round.** A request without a cookie that the server issued is a new guest, and everything it gets is charged to its address as well. So a caller that drops its cookie each time meets the address limits. A request with no valid signed address gets no count and no jobs.
- **Shared addresses.** Many people can share one address (a campus, a career fair, a phone network). The address numbers are ten or more times one guest's for that reason. Past the model limit, the next visitor there still gets answers, by rules only. Past the count limit, they get the refusal and sign-up until the hour is over. T-872 shows how often that happens, so the numbers can be raised.
- **When the counters cannot be read,** the guest budget, the count limit and the job limit all fail closed.
- **No CAPTCHA.** It would load a third party's script, which the page's security policy bans, and add a barrier.
- **Who runs the count.** The guest role reads only `guest_starts`, so it cannot count. The API opens the facts as the guest role, then counts as a separate read-only role, `autopilot_start_count`, that can select from `job_search` and T-964's public projection and nothing else: no user table and no guest table. T-865 creates it.
- **What a signed-out person sees** (D-32). Counts, and at most five jobs per search, as facts only, from the public projection of T-964. No paging and no descriptions. This narrows T-964's "no signed-out search", which was there to stop copying of the job database.

**Cost** [Estimate, from prices in `packages/llm-gateway/src/models.ts` and assumed token counts]. A message that needs the model costs about half a cent (1,500 tokens in, 200 out). A resume summary costs about 1.5 cents (4,000 in, 600 out). A visitor who goes all the way costs 3 to 4 cents before they have an account. A $25 daily guest budget covers about 700 of them. The full resume read runs once, after sign-up.

## 6. Creating the profile

- **Claim** (T-869). Sign-up runs in the same browser. After the person has seen and kept what will be saved, the guest facts move into a new profile in one transaction and the guest is deleted. The claim is tied to the cookie and to that sign-in, and works once.
- **Nothing is used unseen.** A shared computer can hold someone else's guest. After sign-up, a new account also sees what will be saved, resume name included, and can discard it before anything is written or read further.
- **An existing account** never has anything overwritten. The person is shown the new facts and picks "Make a new profile" or "Discard".
- **Facts keep their origin.** Eligibility answers (sponsorship, US person, clearance) become saved answers only after the person confirms them on one summary card, because they are later sent to employers. Resume facts start unverified, as today.
- **Steps already answered are done.** Titles, profile, targets and resume are ticked by the server from what was claimed.

## 7. From profile to automatic applying

Step 6 of the journey uses the rules that exist; it changes only where they are asked.

1. **AI use** (T-924), if not answered at the current version.
2. **Resume facts:** check, fix or remove. Nothing unverified goes into an application.
3. **One job.** The person picks one of the matches and its application is prepared now.
4. **Questions employers may ask,** while it is prepared: standard questions, then self-ID (ADR-0013, T-206). "I don't wish to answer" is a full answer.
5. **The first application.** The person reads it, answers what only they can answer, approves it and sends it.
6. **How to send the rest** (T-955), asked only now: "Send for me, within my limits" or "Show me each one first", equal buttons, the full approval text, step-up for the first. cole chose this order on 2026-12-30, because people can judge automatic sending only after they have seen one application. If the first one cannot be finished (no answer from the pipeline, the job closed, the form needs a computer and the person is on a phone), the card says so, offers another job, and leaves this question for the next visit.

Then the pipeline starts for the rest and the page moves to Today. The closing message is built from the real state: how many applications are being prepared, how many can be sent automatically, how many need a click and why. It never promises automatic sending where T-959 has not opened a hiring system. Gmail and the extension are offered here, when they first help, and are never a condition.

## 8. The paywall, later

One server-side check, `canStart`, sits between step 6 of section 7 and the pipeline (T-871). It is built with the plan rules that exist (T-508) and is **off**. When cole sets a price (ADR-0018), turning it on is configuration. It sits there because the person has then seen their matches and knows what they would pay for, and because it costs us little until then: one finished application (section 7) is prepared before the check, and its cost belongs to the free part. The matches, the resume check and the profile stay free. No countdowns, no price first shown after payment details, and an existing free plan's limits are never lowered without notice.

## 9. How this fits what is already planned

| Item | What changes |
|---|---|
| T-857 (front door) | T-867 owns `/` for signed-out visitors. T-857 keeps every other public page and the shared `(public)` layout, footer and claims file. Whichever is built first creates the layout |
| T-853 (onboarding) | Still built, for people who sign up another way and for the phone. T-870 reuses its server-ticked steps and its cards, so a step has one implementation |
| T-852 (job card) | The sample jobs use its view model in a signed-out variant |
| T-961 (search) | T-865 needs its parts 2 and 3, and adds three columns to the search row: work type, needs a US person, needs a clearance |
| T-964 (public pages) | T-865 reads its projection rules; sample jobs link to its pages once they exist |
| T-925 (phone onboarding) | Unchanged: it builds the whole first run on the phone, step by step, and is what the store listing and phone launch gate (T-942, T-943) wait for. T-873 comes after it and puts the conversation in front, on T-925's screens. The phone launch does not wait for T-873 |
| T-834 (full database) | The page opens to the public only when there are jobs to count (section 10) |

`/` for a signed-in person stays Today. The proxy sends a visitor with no session cookie to the new page under the same address.

## 10. When it opens

The page is behind the flag `start_chat`, off at first; `/` keeps today's sign-in redirect until then. T-874 turns it on when all of these hold: the job database meets doc 19's coverage target (T-828, T-834), the abuse rehearsal passes, counsel has read the consent line, the bot wording and the eligibility questions, and the launch gate allows public sign-up (T-510).

## 11. What is not decided

- **Price, and what is free** (ADR-0018). The check in section 8 waits for it.
- **Languages.** English only at first, as elsewhere.
- **Voice input.** Not in this wave.
- **Employers.** They reach their own pages from the header (T-857); no chat for them here.
