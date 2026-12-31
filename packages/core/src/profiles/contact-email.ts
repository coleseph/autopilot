const TAG = /^[a-z0-9-]{1,32}$/;

/**
 * A profile may carry a contact email only if it is the account email with a +tag added to the local
 * part (ADR-0005, S2/AB-07). Anything else is rejected.
 */
export function isAccountPlusAddress(accountEmail: string, candidate: string): boolean {
  const acct = splitEmail(accountEmail);
  const cand = splitEmail(candidate);
  if (!acct || !cand) return false;
  if (acct.domain !== cand.domain) return false;
  const base = acct.local.split('+')[0] ?? acct.local;
  const [candBase, ...rest] = cand.local.split('+');
  if (candBase !== base || rest.length !== 1) return false;
  return TAG.test(rest[0] ?? '');
}

/** The account's address with the tag `jobs`, the start setting of ADR-0005. A tag it has goes. */
export function jobsAddress(accountEmail: string): string {
  const at = accountEmail.lastIndexOf('@');
  const local = accountEmail.slice(0, at).split('+')[0] ?? '';
  return `${local}+jobs${accountEmail.slice(at)}`;
}

function splitEmail(email: string): { local: string; domain: string } | null {
  const at = email.lastIndexOf('@');
  if (at < 1 || at === email.length - 1) return null;
  return { local: email.slice(0, at).toLowerCase(), domain: email.slice(at + 1).toLowerCase() };
}
