/**
 * Rules for an application form embedded in another site's page (T-726 §2.3). Pure and
 * table-tested. The report comes from the content script in the frame, so it is untrusted input,
 * but `ancestorOrigins` is filled in by the browser and the page cannot set it; the only thing a
 * page can do is hide its origin (an empty or "null" entry, from `referrerpolicy`), and that is
 * refused here, not allowed.
 */
import { adapterForHost } from '@autopilot/ats-adapters';
import { LOOPBACK_HOSTS, isBlockedHost, type BuildTarget } from '../hosts.js';
import type { EmbedReport } from '../messages.js';

/** A smaller frame is a clickjacking tell (1-pixel and hidden frames). */
export const MIN_FRAME_PX = 320;

export type EmbedReason =
  | 'nested_frame'
  | 'hidden_embedder'
  | 'insecure_embedder'
  | 'blocked_embedder'
  | 'adapter_in_adapter'
  | 'frame_too_small'
  | 'not_visible';

export type EmbedVerdict =
  | { readonly ok: true; readonly embedderHost: string }
  | { readonly ok: false; readonly reason: EmbedReason };

const no = (reason: EmbedReason): EmbedVerdict => ({ ok: false, reason });

/**
 * `requireVisible` is true at `fill.start`: the frame must be on screen and uncovered, as reported
 * by Intersection Observer v2. A browser without v2 (or a report without the flag) is refused,
 * never allowed.
 */
export function checkEmbed(
  report: EmbedReport,
  target: BuildTarget,
  requireVisible: boolean,
): EmbedVerdict {
  if (report.depth > 1) return no('nested_frame');
  // Depth 0 for a subframe, an empty, "null" or unparseable origin: the embedder hid itself.
  if (report.depth !== 1 || report.topOrigin === null) return no('hidden_embedder');
  let top: URL;
  try {
    top = new URL(report.topOrigin);
  } catch {
    return no('hidden_embedder');
  }
  if (top.origin === 'null' || top.hostname === '' || top.origin !== report.topOrigin) {
    return no('hidden_embedder');
  }
  const host = top.hostname.toLowerCase();
  if (isBlockedHost(host)) return no('blocked_embedder');
  const loopback = (LOOPBACK_HOSTS as readonly string[]).includes(host);
  const secure = top.protocol === 'https:' && !(target === 'prod' && loopback);
  const fixture = top.protocol === 'http:' && loopback && target !== 'prod';
  if (!secure && !fixture) return no('insecure_embedder');
  // The top frame of an adapter host has its own copy of the script; a second one would double-fill.
  if (top.protocol === 'https:' && adapterForHost(host) !== null) return no('adapter_in_adapter');
  if (report.width < MIN_FRAME_PX || report.height < MIN_FRAME_PX) return no('frame_too_small');
  if (requireVisible && report.visible !== true) return no('not_visible');
  return { ok: true, embedderHost: host };
}
