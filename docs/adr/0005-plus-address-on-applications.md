# ADR-0005 — Plus address on applications by default

- **Status:** Accepted, amended by ADR-0043
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-04b

## Context

Applying with `you+jobs@gmail.com` lets the inbox worker and the fallback filter scope job mail precisely without reading unrelated mail. Employers will see the tag.

## Options

1. Use the plus address by default; user can change the tag or turn it off.
2. Use the plain address; scope mail by sender domains only.

## Decision

Option 1. Profile contact email defaults to the user's address with `+jobs`; the tag is editable per user and can be turned off.

## Consequences

- T-202/T-206 store the tag as a user setting and use it when building fill plans.
- T-504 uses the tag as the first scoping signal, then ATS sender domains; with the tag off, it relies on domains and classifier confidence alone.
- Non-Gmail addresses are validated for plus-address support before the default applies.

## Unblocks

T-202, T-206, T-504.
