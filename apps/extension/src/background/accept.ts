/**
 * The background's message guard (T-408 §5, S1, TM-EXT-01). Pure: given who sent a message and
 * what it says, decide whether the background will act on it. Every rejection has a reason so
 * the exhaustive table in accept-message.test.ts can pin it.
 */
import type { AtsKind } from '@autopilot/ats-core';
import { adapterForUrl, isBlockedHost, type BuildTarget } from '../hosts.js';
import { ContentMessage, MAX_INBOUND_BYTES, PanelMessage, messageSize } from '../messages.js';
import type { MessageSender } from './chrome.js';

export interface AcceptContext {
  readonly extensionId: string;
  readonly target: BuildTarget;
  /** `chrome.runtime.getURL('sidepanel.html')`. */
  readonly panelUrl: string;
}

export type RejectReason =
  | 'foreign_sender'
  | 'too_large'
  | 'no_tab'
  | 'no_document'
  | 'blocked_site'
  | 'host_not_allowed'
  | 'unknown_page'
  | 'invalid';

export type Accepted =
  | {
      readonly ok: true;
      readonly from: 'content';
      readonly msg: ContentMessage;
      readonly tabId: number;
      /** 0 for the top frame. Embedded frames are judged by `checkEmbed` in the controller. */
      readonly frameId: number;
      /** Identifies the sender's current document; a navigated frame gets a new one. */
      readonly documentId: string;
      /** Taken from the sender, never from the message body. */
      readonly url: string;
      readonly ats: AtsKind;
    }
  | { readonly ok: true; readonly from: 'panel'; readonly msg: PanelMessage }
  | { readonly ok: false; readonly reason: RejectReason };

const reject = (reason: RejectReason): Accepted => ({ ok: false, reason });

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export function acceptMessage(ctx: AcceptContext, sender: MessageSender, raw: unknown): Accepted {
  if (sender.id !== ctx.extensionId) return reject('foreign_sender');
  if (messageSize(raw) > MAX_INBOUND_BYTES) return reject('too_large');

  // Extension pages (the side panel) have no tab; content scripts always do.
  if (sender.tab === undefined) {
    if (sender.url !== ctx.panelUrl) return reject('unknown_page');
    const msg = PanelMessage.safeParse(raw);
    return msg.success ? { ok: true, from: 'panel', msg: msg.data } : reject('invalid');
  }

  const tabId = sender.tab.id;
  const url = sender.url;
  if (tabId === undefined || tabId < 0 || url === undefined) return reject('no_tab');
  const frameId = sender.frameId;
  if (frameId === undefined || !Number.isInteger(frameId) || frameId < 0) return reject('no_tab');
  const documentId = sender.documentId;
  if (documentId === undefined || documentId === '') return reject('no_document');
  const host = hostOf(url);
  if (host === null) return reject('host_not_allowed');
  if (isBlockedHost(host)) return reject('blocked_site');
  const ats = adapterForUrl(url, ctx.target);
  if (ats === null) return reject('host_not_allowed');
  const msg = ContentMessage.safeParse(raw);
  if (!msg.success) return reject('invalid');
  if (msg.data.type === 'page.ready') {
    if (msg.data.ats !== ats) return reject('invalid');
    // A subframe must say where it sits; the top frame has nothing to report.
    if ((frameId === 0) !== (msg.data.embed === undefined)) return reject('invalid');
  }
  return { ok: true, from: 'content', msg: msg.data, tabId, frameId, documentId, url, ats };
}
