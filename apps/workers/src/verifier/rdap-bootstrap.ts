/**
 * IANA RDAP bootstrap (RFC 9224) in the file's own shape, checked in as a seed. Refresh it from
 * https://data.iana.org/rdap/dns.json in a reviewed change: every host named here must also be in
 * `RDAP_HOSTS` and `WORKER_EGRESS_HOSTS` (a test pins that). A suffix that is not listed has no
 * RDAP, which the rules treat as a `new_domain` flag.
 */
export const RDAP_BOOTSTRAP: {
  readonly services: readonly (readonly [readonly string[], readonly string[]])[];
} = {
  services: [
    [['com'], ['https://rdap.verisign.com/com/v1/']],
    [['net'], ['https://rdap.verisign.com/net/v1/']],
    [['org'], ['https://rdap.publicinterestregistry.org/rdap/']],
  ],
};
