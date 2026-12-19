// Public surface of @autopilot/agents: the agent runner and guardrails (T-607, ADR-0015).
export {
  ApproveRequest,
  cooldownStart,
  decideApproval,
  weekStart,
  type ApprovalDecision,
  type ApprovalDenial,
  type ApprovalFacts,
} from './approval.js';
export { DraftSpec, draftTarget } from './drafts.js';
export {
  createDbKillSwitch,
  createTxKillSwitch,
  createFlagKillSwitch,
  KILL_ALL_AGENTS,
  killFlagKey,
  type KillSwitch,
} from './kill-switch.js';
export {
  runAgent,
  type AgentPlan,
  type AgentStep,
  type RunOutcome,
  type RunStore,
  type CreatedRun,
  type StepContext,
  type StepResult,
  type UserStart,
} from './runner.js';
export {
  approveAction,
  createDbRunStore,
  executeAction,
  mailtoUrl,
  rejectAction,
  type AgentServiceDeps,
  type ApproveResult,
  type ExecuteResult,
  type Handoff,
  type Session,
} from './service.js';
export { ACTION_TRANSITIONS, canTransition } from './transitions.js';
export * from './types.js';
export * from './content/index.js';
export * from './outreach/index.js';
export * from './followup/index.js';
