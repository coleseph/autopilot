import { clientBucket } from '@autopilot/contracts';
import type { ClientInfo } from './client';

/** 32 random bytes in base64url: the only shape the API ever issues. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** What a guest route knows about its caller (T-863 D9). Neither field proves anything by itself. */
export interface GuestCaller {
  /** The cookie's value, when it has the shape of one of ours. Only the key store says if it is one. */
  readonly token: string | null;
  /**
   * The bucket that the limits count: one IPv4 address or one IPv6 /64. Null unless the web signed
   * the address (T-802), because the load balancer's view is shared by everybody behind the web.
   */
  readonly address: string | null;
}

/** The start cookie, when it has the shape of one of ours. */
export const startToken = (cookie: string | undefined): string | null =>
  cookie !== undefined && TOKEN.test(cookie) ? cookie : null;

export function guestCaller(cookie: string | undefined, client: ClientInfo): GuestCaller {
  return {
    token: startToken(cookie),
    address: client.source === 'assertion' && client.ip !== null ? clientBucket(client.ip) : null,
  };
}
