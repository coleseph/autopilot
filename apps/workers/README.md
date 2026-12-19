# @autopilot/workers

Worker entrypoints, one per queue/workflow family.

Status: empty skeleton (T-002). See docs/plan/04_ARCHITECTURE.md section 2.

## Egress guard (T-008)

Call `installEgressGuard({ extraAllowedHosts })` at worker start-up before any I/O. Outside prod it wraps `fetch` and `node:http`/`node:https` so only loopback fixtures and listed hosts are reachable; real employer and job-board domains are refused even if listed. In prod it is a no-op (infra egress rules from T-006 apply).
