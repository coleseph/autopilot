# @autopilot/extension

MV3 extension (WXT): content scripts per ATS, review panel.

Status: empty skeleton (T-002). See docs/plan/04_ARCHITECTURE.md section 2.

## Build flags (T-008)

`BUILD_FLAGS.submitAssistEnabled` is true only when the bundle is built with `__AUTOPILOT_BUILD_TARGET__ = "prod"`. Dev and staging builds never help with the submit step.
