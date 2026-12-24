// An opaque step-up proof (T-904 D6). The package passes a grant to the transport for one call and
// never looks inside it. Each transport keeps the secret part in its own store, so a grant it did
// not issue is refused.
declare const grantBrand: unique symbol;
export type StepUpGrant = { readonly [grantBrand]: true };

export class ForeignGrantError extends Error {
  constructor() {
    super('step-up grant was not issued by this transport');
    this.name = 'ForeignGrantError';
  }
}

export interface GrantStore<T> {
  /** A fresh grant holding `secret`; the grant itself is a frozen empty object. */
  issue(secret: T): StepUpGrant;
  /** The secret for a grant this store issued; throws ForeignGrantError for any other value. */
  redeem(grant: StepUpGrant): T;
}

export function createGrantStore<T>(): GrantStore<T> {
  const secrets = new WeakMap<object, T>();
  return {
    issue(secret) {
      const grant = Object.freeze({}) as StepUpGrant;
      secrets.set(grant, secret);
      return grant;
    },
    redeem(grant) {
      const found = typeof grant === 'object' ? secrets.get(grant) : undefined;
      if (found === undefined) throw new ForeignGrantError();
      return found;
    },
  };
}
