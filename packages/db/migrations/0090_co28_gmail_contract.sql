-- CO-28 contract (TM-INB-01): the Gmail login leaves autopilot_worker and keeps only autopilot_gmail.
-- The expand migration (0089_co28_gmail_group) created the narrow group role and moved the Gmail
-- fleet's transactions onto it; this lands only after that has deployed and the fleet has run on it
-- (docs/design/CO-28.md). The 0086 login migration granted autopilot_worker nothing for the Gmail
-- fleet, so there is no worker grant to drop. After this the login can no longer SET ROLE
-- autopilot_worker, so no worker-only policy (outbox, scope-gated) and no worker grant reaches it.
-- Rolling back means re-granting `GRANT autopilot_worker TO autopilot_gmail_login`.
REVOKE autopilot_worker FROM autopilot_gmail_login;
