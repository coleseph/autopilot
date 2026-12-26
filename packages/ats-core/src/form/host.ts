/**
 * The one switch over who hosts a form (T-968 review condition 2, T-969 D3). An outside hiring system's
 * form goes to its adapter; a form an employer wrote in the app (`autopilot`) goes to in-app delivery
 * and to nothing else. The switch is exhaustive, so adding a host without deciding its path fails to
 * compile, and the adapter, runner and extension paths call `adapterKindOf`, which refuses `autopilot`.
 */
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
