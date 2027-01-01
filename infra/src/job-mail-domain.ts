/**
 * The job mail domain: apart from the product's and the notifications', in both directions, so that
 * trouble with one does not reach the others and a change of the product's name does not touch it.
 */
export function jobMailDomainOf(
  value: string | undefined,
  region: string,
  others: Record<string, string | undefined>,
): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (!/^(?=.{4,120}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(value))
    throw new Error(`JobMailDomain "${value}" must be a lowercase domain such as replies.example`);
  if (region !== 'us-east-1')
    throw new Error(
      'JobMailDomain needs us-east-1: DNSSEC keys live there, and SES receives there',
    );
  for (const [key, other] of Object.entries(others)) {
    if (other === undefined || other === '') continue;
    if (value === other || value.endsWith(`.${other}`) || other.endsWith(`.${value}`))
      throw new Error(`JobMailDomain must be apart from ${key}, not the same domain or below it`);
  }
  return value;
}
