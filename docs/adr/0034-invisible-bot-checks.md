# ADR-0034 — A form with only an invisible bot check may be sent openly, after a pilot

- **Status:** Accepted, amends ADR-0002
- **Date:** 2026-12-25
- **Deciders:** cole
- **Source:** D-26

## Context

Many hosted application forms load a bot check that runs in the background and asks nothing of the visitor. Our detector stops on any check, so most forms on the systems we support could never be sent without a click. cole was asked "Send with zero clicks when a form has only an invisible bot check?" and chose "Yes, openly, after a pilot".

## Options

1. Submit without disguise and let the site judge; stop at any visible check; pilot on cole's own account first.
2. Keep stopping on every check, visible or not.

## Decision

Option 1.

- **Openly** means our software never touches, reads, waits on, replays or influences the check. No solver, stealth plugin, changed user agent or fingerprint, or imitation of human timing or movement.
- **Invisible** means nothing for a person to do. A visible widget, checkbox or puzzle, an emailed code, a login wall, or anything we cannot classify still ends the attempt in needs_you, also when it appears after the click.
- **After a pilot** means a system stays closed to everyone but cole until T-959's record is complete, and is turned off again if employer confirmations fall below those for applications sent by hand.

## Consequences

- The hard rule becomes: never solve, bypass or interact with a CAPTCHA, bot challenge, email code or login wall. Submitting a form that has a passive check is not interacting with the check. `CLAUDE.md` says so; doc 04, doc 05 and the threat register follow in T-954.
- Until T-954 and T-959 merge and a system's switch is on, SubmitGate refuses every page with a check, as today.
- A site may still score an application as spam without telling us, so success is counted from employer confirmations, not from our click.

## Unblocks

T-954, T-957, T-958, T-959, T-889.

## Amendment (2026-12-31): the extension may fill such a form when the person presses Submit

cole was asked "Let the extension fill forms with an invisible bot check, if you press Submit?" and chose "Yes, fill and leave the check alone".

- When a form's only checks are invisible, the extension fills the fields. The person presses Submit, never the extension.
- The rest of this decision holds: the check is never touched, read, waited on or influenced, and anything visible or unclassified stops the fill.
- This filling needs no pilot, because a person sends the form. Sending without a press still waits for T-959's switch.
- Until T-889 merges, the extension stops on every check, as before.
