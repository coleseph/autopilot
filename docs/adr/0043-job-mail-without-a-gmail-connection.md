# ADR-0043 — Employers' replies without a Gmail connection

- **Status:** Accepted, amends ADR-0004 and ADR-0005
- **Date:** 2026-12-31
- **Deciders:** cole
- **Source:** D-37

## Context

ADR-0004 made the Gmail connection the way we read employers' replies and a condition of the launch. It needs Google's restricted-scope approval and a yearly lab check, neither of which has started, and until then at most 100 people can ever connect. Google's Workspace AI Tools Addendum, in effect from 2027-02-01, probably covers our sorting as it is built. The project brief had ruled out addresses on our own domain. On 2026-12-31 cole reversed that.

## Options

1. An application address for each person on our domain; Gmail later.
2. The Gmail connection only, as in ADR-0004.
3. The person's own address, with a rule that forwards a copy to us.

## Decision

Options 1 and 3 together, and Gmail later. cole: "We're gonna have to build both. We cant delay launch waiting for google approval. We'll match the tablestakes demand now for users that dont want to apply with our domain and want to use their own, and those users will need to set up rules or other things for enabling rejection filtering (can we solve this problem somehow with the browser extension?). And then hopefully one day we get the gmail connector approved and we can simplify" (message `cmsg_012TUKQvKZnsendvkXPtrai9TNQXXQnjaD35z6t6TgFvE3`).

**What cole decided:**

- **Our address:** we receive, sort and forward. Nothing to set up.
- **Their own address:** +jobs as in ADR-0005, and the person's own rule forwards a copy of that mail to a private address with us. We send nothing back. Rejections leave their inbox only by their own filter, which we help to make.
- **The Gmail connection** stays in the code, switched off in production until Google has approved it and the question about the addendum is answered.
- **One address per person for forwarded mail,** not one central address. cole asked about a central one and answered "Okay approved" to one hard-to-guess address per person (message `cmsg_012TUKQvKZnsendvkXPtrai99yRBTddUyoN3C87ywDzxri`).
- **Gmail's own forwarding code is shown, once.** This is the one exception to the rule that we never handle an emailed code. The card asked "Let us show people Gmail's own code when they set up forwarding to us?" and cole chose "Yes, show it once" on 2026-12-31: "Gmail emails us a code to confirm forwarding. We show it once to the person who started the setup, then delete it. They enter it in Gmail themselves." (card `cmsg_012TUKQvKZnsendvkXPtrai9KNo7FUwvLaT6kr5FbnZTy1`).

**Limits set by Security:**

- **Checks on Gmail's code:** shown only when the message is signed by google.com and names the person's own open set-up. We never enter it, open its link, log it or send it to a model. The matching line in CLAUDE.md is merged before the step ships.
- **Forms with an account** always get the person's plain address, so no password reset reaches us.
- **Codes:** we never extract, use, show or log a sign-in code from an employer.
- **The extension does not read Gmail's page.** That access would cover the whole mailbox, password resets included. This is the answer to cole's question above, and cole was told on 2026-12-31.

**Settled by the design** (`docs/design/T-1013.md`), once Security and the Architect have agreed to it:

- The application address and the forwarding address are two different ones, because employers see the first.
- The resume always shows the person's plain address.
- Raw mail goes as soon as it is sorted or has arrived in the person's inbox. Copies forwarded by a rule go after 7 days at most.
- Mail to our address that we do not send on is held, and goes only 7 days after the person was told of it, with the choice to have it sent on. This is how "never auto-delete user email" holds where ours is the only copy. It is encrypted, nobody can read it with us, and it is normally gone after 14 days, later only when the notice was late. Sign-in codes are no exception.
- Someone who leaves chooses between 12 more months of forwarding and a stop. The first waits for question 40 of the lawyer list.

**Decided by cole on 2026-12-31** (card `cmsg_012TUKQvKZnsendvkXPtrai9NiwyDPWML7RvdNkjcuorpq`): a readable copy of mail to our address for 7 days, encrypted and seen by the person only. D-16 is changed for this one case.

## Consequences

- We become the way an interview invitation reaches a person. A mistake or an outage of ours can cost one, so the app shows every message we received, and waiting mail raises an alarm.
- The mail domain is permanent, because employers keep the address. cole was asked on 2026-12-31 whether to take a neutral one now, and chose to wait for the final product name (card `cmsg_012TUKQvKZnsendvkXPtrai97Uv1brfaiG3wRGkNGcadEN`). So no real mail arrives before the name is chosen. The build does not wait.
- Mail that an employer sends to the address on the resume is not seen by us, unless the design finds a safe answer.
- By our reading, Google's verification, the lab check, the limit of 100 and the addendum do not apply to either way, because we call no Google API. That is not legal advice.
- Automatic messages from the person's Gmail (ADR-0039) still need Google.

## Unblocks

T-1013, T-1014, T-1015, T-1016, T-1017, T-1018, and T-510 (the launch gate no longer waits for Google).
