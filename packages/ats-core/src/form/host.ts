/**
 * The one switch over who hosts a form (T-968 review condition 2, T-969 D3). An outside hiring system's
 * form goes to its adapter; a form an employer wrote in the app (`autopilot`) goes to in-app delivery
 * and to nothing else. The switch is exhaustive, so adding a host without deciding its path fails to
 * compile, and the adapter, runner and extension paths call `adapterKindOf`, which refuses `autopilot`.
 */
import { STEP_SYSTEMS, type StepSystem } from '../step/systems.js';
import type { AtsKind, FormHost } from './schema.js';

export type SendPath =
  { readonly kind: 'adapter'; readonly ats: AtsKind } | { readonly kind: 'in_app' };

export function sendPathFor(host: FormHost): SendPath {
  switch (host) {
    case 'greenhouse':
    case 'lever':
    case 'ashby':
      return { kind: 'adapter', ats: host };
    case 'autopilot':
      return { kind: 'in_app' };
    default: {
      const unknown: never = host;
      throw new NativeFormNotFillableError(String(unknown));
    }
  }
}

/** Thrown when a native form, or any host that is not an outside system, reaches a page-filling path. */
export class NativeFormNotFillableError extends Error {
  constructor(host: string) {
    super(`a form hosted by ${host} is delivered in the app and is never filled on a page`);
    this.name = 'NativeFormNotFillableError';
  }
}

/** The adapter for a form's host. Throws for `autopilot`: there is no page to fill. */
export function adapterKindOf(host: FormHost): AtsKind {
  const path = sendPathFor(host);
  if (path.kind === 'in_app') throw new NativeFormNotFillableError(host);
  return path.ats;
}

/**
 * Who may fill a form on a page, and how (T-754 D1). A system where the person sends gets the step
 * filler and nothing else: it has no adapter, so `sendPathFor` and `adapterKindOf` above throw for
 * it, and no plan, runner, sender or submit gate ever receives one. The switch is exhaustive: a new
 * host or system does not compile until its path is decided here.
 */
export type FillHost = FormHost | StepSystem;

export type FillPath = SendPath | { readonly kind: 'person_sends'; readonly system: StepSystem };

export function fillPathFor(host: FillHost): FillPath {
  switch (host) {
    case 'greenhouse':
    case 'lever':
    case 'ashby':
    case 'autopilot':
      return sendPathFor(host);
    case 'smartrecruiters':
    case 'workable':
    case 'paylocity':
    case 'workday':
    case 'taleo':
    case 'oracle_recruiting':
    case 'icims':
      return { kind: 'person_sends', system: host };
    default: {
      const unknown: never = host;
      throw new NativeFormNotFillableError(String(unknown));
    }
  }
}

/** True for a system where we fill and the person sends. */
export function isStepSystem(value: unknown): value is StepSystem {
  return typeof value === 'string' && (STEP_SYSTEMS as readonly string[]).includes(value);
}
