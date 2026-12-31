# ADR-0042 — Our cloud sends first, and nobody has to install anything

- **Status:** Accepted, amends ADR-0002 and ADR-0033
- **Date:** 2026-12-31
- **Deciders:** cole
- **Source:** D-36

## Context

ADR-0002 and ADR-0033 put the extension in the person's own browser before the cloud runner. On 2026-12-30 cole said that users should not have to download an extension, and on 2026-12-31 asked why we could not keep logins and sign in for people. The runner (T-409) is built and has never sent a real application. The extension's own sending (T-957) is designed and not built.

## Options

1. The cloud sends first, the extension is optional, and signing in for people is tested after the launch.
2. The same, and never sign in for people.
3. No extension at all.
4. The extension first, as in ADR-0033.

## Decision

Option 1, "Cloud now, test sign-in after launch".

- **Order of routes:** an employer's job in our app, an employer's connected hiring system, the cloud runner, then the extension.
- **No step before a first send requires the extension.** It is offered on forms where it helps: a visible check on the three systems, and the six systems of ADR-0040.
- **When a person is needed** for a new question or a statement to certify, they answer and press Send in our app, and the runner sends that one application. The press covers what was on the screen and nothing else; a changed form sends nothing.
- **At a visible check, an emailed code or a login** the runner stops, as ADR-0034 says, and the person sends it in their own browser. We never show them the runner's page or pass their clicks to it.
- **A limit per hiring system.** The share of attempts that end at a check from our addresses is unknown. The pilot measures it, and before a system opens to anyone but cole we write down the share above which it stays with the person.
- **Both are built side by side.** cole on 2026-12-31: "Lets build both cloud and extension in parallel. If we can get by on cloud then we can deprecate the extension, if the extension is ever useful we'll have it in our back pocket". So T-957 does not wait for the pilot, and the pilot's results decide whether the extension stays.
- **Signing in for people** on Workday comes after the launch, after a lawyer's written yes, on cole's own account first, and only with accounts and passwords we make for that one employer. It needs its own design and ADR (T-1012). Until that ADR is accepted, "no accounts made for a user" in ADR-0033 and the rule never to act on a login wall stand unchanged.

## Consequences

- **Cost (estimates, not measured):** about $1,050 a month fixed in production with three zones, or about $375 with one, plus 1 to 3 cents an attempt. Each environment that has the runner on pays for the network again. So dev, staging and the production pilot run in one zone, which comes to about $1,100 a month for all three before anyone is served. A zone outage then pauses sending and sends nothing wrongly. Three zones is a named step before a system opens to everyone.
- **The network is sized before the first deploy,** because a later change replaces it. At the cap, attempts wait their turn.
- Some sites trust a server's address less than a person's own browser. We do not disguise ourselves, so some forms will be stopped or marked as spam without a word. Success is counted from employers' confirmations (T-959).
- Unchanged: SubmitGate, the approval, the terms register, the per-system switch and pilot, one attempt per application, and no second click after an unclear result.
- The legal position of sending from our own servers is a question for the lawyer. Our reading of the terms is not legal advice.

## Unblocks

T-759, T-1011, T-1012.
