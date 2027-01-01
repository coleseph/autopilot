# Board confirmation (T-894)

A careers page a person adds becomes a board with a company of its own. Its jobs are shown only to
the people who added it until the board is confirmed (design: docs/design/T-894.md D2, D7).

## Who confirms

- **Import**: the directory import confirms a board it lists.
- **domain_link**: the worker pass (`runBoardConfirmation`, a step of the crawl role's company pages
  loop) walks from `https://<domain>/` of a registry company whose name equals the board's slug, and
  confirms the board when that page, or one careers page on the same domain, links to exactly this
  board and to at most three boards. The address a user typed is never asked. The check runs when
  the board is added (the next pass, minutes), then every 7 days; a `domain_link` board loses the
  confirmation only when the page definitely does not link to it (a refusal, bot check or error
  proves nothing). `staff` and `import` confirmations are never removed by the check.
- **Staff**: Console, "Unconfirmed boards" (`/boards`, admin role). _Confirm_ joins the board to its
  own company; _Withdraw_ hides it at once, sets `confirm_blocked_at` (neither the import nor the
  weekly check confirms it again) and a worker then gives it a company of its own and clears the
  copy groups. Each needs a ticket reference (20 decisions an hour per person) and is audited as
  `board.confirmed` / `board.unconfirmed`. The list shows how many people added a board, never who.

## Staff decision that seems stuck

`company_boards.confirm_pending_at` is set until the worker has moved the jobs. Hiding does not wait
for it. If it stays set for more than a few minutes, look at the crawl role's logs for
`board confirmation pass failed`.

## Unclaimed boards

A user-added, unconfirmed board that nobody has any more is retired after 7 days
(`retired_reason = 'unclaimed'`). No job is deleted; adding the board again brings it back.
