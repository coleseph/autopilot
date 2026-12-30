# ADR-0039 — Some messages and posts may go out in a person's name without a press for each

- **Status:** Accepted, amends ADR-0015
- **Date:** 2026-12-30
- **Deciders:** cole
- **Source:** D-33

## Context

ADR-0015 lets agents only draft: every message and post needs its own approval. On 2026-12-30 cole asked for services that promote a candidate by themselves: messages to their network before or after applying, a blog that keeps going, and LinkedIn. Applications already work under one standing approval (ADR-0033).

## Options

1. Keep ADR-0015 for everything.
2. A standing approval for email to people the user knows and for the user's own blog; a press for each LinkedIn post.
3. Option 2, and email to people we find as well.

## Decision

Option 3, in steps. cole answered three cards on 2026-12-30.

- **Email to people the user typed in** may go out under one versioned approval with an end date: fixed words, named people, set moments and limits. Turning it on or changing it needs step-up, and stopping never does (T-749, T-750).
- **Email to people we found** ("Yes, and to strangers too") is built with its own approval and switch, and stays off until a lawyer and Google have accepted it in writing, the first kind has run for 30 days, and cole has accepted the risk below (T-751). Until then the user sends each one.
- **The user's own blog** may publish a post a day after telling them, unless they stop it. A post about their current job always waits for a yes (T-746).
- **LinkedIn** gets one press for each post, through its official permission, because its API terms forbid automated posting (section 3.1, read 2026-12-30). Messages and connection requests are written by us and sent by the user (T-747, T-748). ADR-0011 stays.

## Consequences

- ADR-0015 holds for everything not named here: follow-ups, first notes to new people, and any text a model wrote that nobody has read. Its caps, opt-out list and kill switches hold here too.
- An automatic email carries no model text. A blog post does, so each sentence cites a public fact.
- Our text for Google's Gmail review says that nothing is sent. It must change, and Google must accept it, before the first automatic email.
- Risk of email to strangers: Google's policy bars unsolicited commercial mail and lets it restrict our access. That would also stop the inbox feature for every user.
- Our reading of these terms is not legal advice.

## Unblocks

T-746, T-747, T-749, T-750, T-751.
