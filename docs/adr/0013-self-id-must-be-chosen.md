# ADR-0013 — Voluntary self-ID answers must be chosen at onboarding

- **Status:** Accepted (differs from the recommendation)
- **Date:** 2026-12-19
- **Deciders:** cole
- **Source:** D-13

## Context

Forms ask for EEO (gender, race/ethnicity), veteran and disability status. These are S3 special-category data. The plan recommended defaulting every answer to "I don't wish to answer".

## Options

1. Default each answer to "I don't wish to answer"; the user can change it.
2. No default: the user must pick each answer at onboarding, with "I don't wish to answer" offered as a choice.

## Decision

Option 2. Onboarding cannot complete until each self-ID question has an explicit choice; nothing is pre-selected. A short explanation accompanies each (for example, that disability form CC-305 was retired on 2026-09-21 but employers may still ask, and federal contractors still ask veteran status).

## Consequences

- Answers are field-encrypted with the user's DEK, marked `never_llm`, never logged, and decrypted only inside the fill-plan builder (doc 05 §1).
- Viewing or changing them writes an audit event.
- An onboarding test asserts no option is pre-selected and that completion is blocked until each is answered.

Downstream amendments already applied: T-206 delivers and acceptance criteria, doc 07 §1 step 4.

## Unblocks

T-206.
