-- T-894 part 2c (docs/design/T-894.md, Employer verification): the verifier treats a company with
-- a live board as a real business (E3). A board somebody typed in and nobody confirmed must not
-- count, so the verifier role may read whether a board is confirmed. Expand-only: one column.
GRANT SELECT ("confirmed_via") ON "company_boards" TO autopilot_verifier;
