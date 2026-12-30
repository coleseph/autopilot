/**
 * RDAP bootstrap for employer verification (T-966, build condition 4 on #744), in the shape of
 * IANA's dns.json: which RDAP server answers for which top-level domain. Only the hosts named here
 * are ever contacted for RDAP, and the claimed domain is only ever a path parameter. A top-level
 * domain missing here has no RDAP answer, which raises the `new_domain` flag and sends the claim
 * to a person.
 *
 * SEED: published 2026-12-26T00:00:00Z. Refresh it from https://data.iana.org/rdap/dns.json before
 * the first deploy (docs/runbooks/employer-verification.md) and re-read it quarterly.
 */
export const RDAP_BOOTSTRAP_DATA = {
  version: '1.0',
  publication: '2026-12-26T00:00:00Z',
  services: [
    [['com'], ['https://rdap.verisign.com/com/v1/']],
    [['net'], ['https://rdap.verisign.com/net/v1/']],
    [['org'], ['https://rdap.publicinterestregistry.org/rdap/']],
    [['io', 'ai', 'info'], ['https://rdap.identitydigital.services/rdap/']],
    [['dev', 'app'], ['https://pubapi.registry.google/rdap/']],
    [['uk'], ['https://rdap.nominet.uk/uk/']],
    [['de'], ['https://rdap.denic.de/']],
  ],
};
