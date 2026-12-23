-- T-717 part 2b: the public unsubscribe redeem runs in the API's subjectless system transaction
-- (scope notification_unsubscribe, role autopilot_worker, like the recipient opt-out), so the
-- definer is executable by that role and no longer by the user-session role. The function is
-- unchanged: it still resolves the token inside itself and always answers true.
REVOKE EXECUTE ON FUNCTION notify_unsubscribe(bytea, text) FROM autopilot_app;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION notify_unsubscribe(bytea, text) TO autopilot_worker;
