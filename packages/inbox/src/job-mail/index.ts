/**
 * Employers' replies that come to an address of ours (T-1013, T-1014). A subpath of its own: the
 * gate Lambda bundles it, and must not carry the classifier, the gateway or the database along.
 */
export {
  canonicalMailbox,
  forwardingHost,
  jobMailHash,
  wayOfAddress,
  type Way,
} from './address.js';
export {
  judge,
  judgeWithoutRecord,
  PROVEN_FORWARDERS,
  type AddressRecord,
  type GateMail,
  type Verdict,
} from './gate.js';
export { bounceLimitKey, bounceWanted, type BounceRequest } from './bounce.js';
