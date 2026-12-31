/**
 * The hiring systems of the terms register (the contracts enum, T-953), passed on for packages
 * that may import only core: SubmitGate in ats-core names systems by this list (T-956), so the
 * gate, the T-959 switch and the register cannot name a system differently.
 */
export {
  HIRING_SYSTEMS as REGISTERED_HIRING_SYSTEMS,
  TERMS_HOSTS as REGISTERED_TERMS_HOSTS,
  type HiringSystem as RegisteredHiringSystem,
} from '@autopilot/contracts';
