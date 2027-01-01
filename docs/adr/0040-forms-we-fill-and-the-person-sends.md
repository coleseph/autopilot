# ADR-0040 — On more hiring systems we fill the form and the person sends it

- **Status:** Accepted, amends ADR-0003
- **Date:** 2026-12-30
- **Deciders:** cole
- **Source:** D-34

## Context

The extension fills Greenhouse, Lever and Ashby forms. ADR-0003 puts Workday, iCIMS and Taleo in the Manual lane, where the person types everything. In our sample of 18 searches, most jobs outside software sit on systems we cannot fill. cole asked on 2026-12-30 why this is so, and for a path for each system.

## Options

1. SmartRecruiters, Workable and Paylocity.
2. Option 1 and Workday.
3. Option 2, then Taleo with Oracle Recruiting, and iCIMS.

## Decision

Option 3, "All six, in order". The person presses submit on all six. Workday, Taleo with Oracle Recruiting, and iCIMS start only after a lawyer's written yes for that system, and a no drops only that system. SmartRecruiters and Workable may be built now; the Security specialist asks that a lawyer clears them too before users get them, and the terms register already marks both for a lawyer. Paylocity waits until its terms are read.

These limits bind every one of the six:

1. **The person sends.** No code can press, focus or dispatch Next, Save or Submit there. They never resolve to automatic or one-tap sending.
2. **One press, one step.** Filling starts on the person's press, in the tab they opened, and covers the visible step only. The first time, we say that the site may save answers with the employer before Submit. An application counts as confirmed only on the site's final confirmation. When we miss it and the person says they sent it, it is marked as told by them: that blocks a second application and does not count as confirmed.
3. **Accounts are the person's.** We never create one, and never read or fill a password, a code, or anything on a sign-up or sign-in page.
4. **Sensitive answers are the person's to type** on these six: race, gender, disability, veteran status, criminal record and birth date. A site may save an answer before Submit, and we cannot prevent it. Security asked for cole's answer on this before a fill switch opens, and the card asked "Fill forms on sites that may save answers before the person presses Submit?" cole chose "Yes, but not the sensitive answers" on 2027-01-01 (card `cmsg_012TUKQvKZnsendvkXPtrai977PjuZ3ZTnoqQj2RK2Eaqc`). This replaces the earlier limit, which allowed them in an exact reviewed field. ID numbers, signatures and certifications are never filled either.
5. **What is on the page stays there.** The code may check whether a field is empty, and nothing more: existing values are never read, changed or uploaded. A form layout taken from a page holds labels and types only.
6. **Hosts.** Only tenants on the vendor's own domains, checked at each fill, and only the tenant of the job the person opened.
7. **Permission per system,** optional and asked when first needed. If this needs Chrome's `scripting` permission, the manifest test pins it for these hosts. Removing the permission stops filling at once.
8. **A switch per system.** One that cannot be read counts as off.
9. **Bot checks.** A visible check stops filling for good in that form, and filling is never disguised. A system that blocks or tags filled forms is switched off.
10. **Tests** use saved forms or our own vendor account, never an employer. Looking at a real form means signed out, with nothing typed.

## Consequences

- A job on one of these systems stays in the Manual lane, with filling offered where it is on, and the copy sheet everywhere else.
- The terms register needs a verdict for filling, apart from the one for sending.
- The extension gets a wider reach, so TM-EXT-01, 02, 05 and 06 are rated again in the T-754 design.
- This works on a computer only.
- Our reading of these terms is not legal advice.

## Unblocks

T-754, T-755, T-756, T-757.
