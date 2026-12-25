# Runbooks

One per worker or operational procedure.

- [restore.md](restore.md): after a database restore, re-apply completed account deletions before taking traffic (T-210).
- [incident-response.md](incident-response.md): severity, roles, first hour, containment playbooks, evidence, notification and post-incident review (T-510 G6).
- [billing.md](billing.md): duplicate-card blocks and the support path, K_billing rotation, nightly reconcile (T-508).
- [extension-release.md](extension-release.md): one-time store and environment setup, and each browser extension release (T-408).
- [mobile-release.md](mobile-release.md): one-time store, signing and environment setup, each phone app release, staged rollout, halt, key loss and rotation (T-939).
- [api-process.md](api-process.md): building and running the API process, every environment variable and its dev fallback (T-701).
- [workers-process.md](workers-process.md): the two worker roles, their variables, fallbacks, health endpoint and shutdown (T-701).
- [slo.md](slo.md): the SLOs, the burn-rate and threshold alarms on the EMF metrics, and what to do for each alarm (T-718).
- [mobile-health.md](mobile-health.md): the phone app's crash, start-time and failed-call reports, symbolicating a crash, native crash reports and fixing a crash loop (T-936).
- [admin-process.md](admin-process.md): the support console process, its variables, break-glass broker, egress and shutdown (T-701).
- [notify-mail.md](notify-mail.md): sending domain, DNS records, VAPID key pair, the SES sandbox live test, the bounce queue and its alarm (T-717).
- [native-push.md](native-push.md): how phone push (APNs, FCM) is wired, the `notify.native_push.kill` switch, the egress pin and the audit events (T-934).
