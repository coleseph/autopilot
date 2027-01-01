/**
 * Ports and wire schemas for the Gmail integration (T-504). Everything Google returns is parsed with
 * Zod at this boundary; nothing downstream sees an unvalidated field.
 */
import type { GmailMode } from '@autopilot/db';
import * as z from 'zod/v4';

export const GMAIL_MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
/** Unverified Google apps are limited to 100 users; we stop at the same number (D-04, AC 4). */
export const UNVERIFIED_USER_CAP = 100;
export const UNDO_DAYS = 30;

export interface GmailStatusView {
  readonly offered: boolean;
  readonly connected: boolean;
  readonly status: 'not_connected' | 'active' | 'revoked' | 'disconnecting' | 'error';
  readonly mode: GmailMode | null;
  readonly connectedAt: string | null;
  readonly lastSyncAt: string | null;
}

const Digits = z.string().regex(/^[0-9]{1,20}$/);

export const TokenResponse = z.object({
  access_token: z.string().min(10),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().min(10).optional(),
  scope: z.string(),
  token_type: z.literal('Bearer'),
});
export type TokenResponse = z.infer<typeof TokenResponse>;

export const Profile = z.object({ emailAddress: z.email(), historyId: Digits });
export type Profile = z.infer<typeof Profile>;

const Header = z.object({ name: z.string(), value: z.string() });
export interface MessagePart {
  mimeType?: string | undefined;
  headers?: { name: string; value: string }[] | undefined;
  body?: { data?: string | undefined; size?: number | undefined } | undefined;
  parts?: MessagePart[] | undefined;
}
export const MessagePart: z.ZodType<MessagePart> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    headers: z.array(Header).optional(),
    body: z.object({ data: z.string().optional(), size: z.number().optional() }).optional(),
    parts: z.array(MessagePart).max(200).optional(),
  }),
);

export const Message = z.object({
  id: z.string().regex(/^[0-9a-f]{1,32}$/i),
  threadId: z.string().regex(/^[0-9a-f]{1,32}$/i),
  labelIds: z.array(z.string()).default([]),
  internalDate: Digits.optional(),
  payload: MessagePart,
});
export type Message = z.infer<typeof Message>;

export const HistoryPage = z.object({
  historyId: Digits,
  nextPageToken: z.string().optional(),
  history: z
    .array(
      z.object({
        messagesAdded: z
          .array(
            z.object({
              message: z.object({ id: z.string(), labelIds: z.array(z.string()).default([]) }),
            }),
          )
          .optional(),
      }),
    )
    .default([]),
});
export type HistoryPage = z.infer<typeof HistoryPage>;

export const Label = z.object({ id: z.string(), name: z.string() });
export type Label = z.infer<typeof Label>;

export const WatchResponse = z.object({ historyId: Digits, expiration: Digits });

/** Thrown when Google says the stored history id is too old (HTTP 404 on history.list). */
export class HistoryGoneError extends Error {
  constructor() {
    super('gmail history id expired');
    this.name = 'HistoryGoneError';
  }
}

/** Thrown when the grant was revoked or the refresh token is no longer valid (invalid_grant). */
export class GrantRevokedError extends Error {
  constructor() {
    super('gmail grant revoked');
    this.name = 'GrantRevokedError';
  }
}

export interface GoogleOAuth {
  authorizationUrl(input: { state: string; codeChallenge: string; loginHint?: string }): string;
  exchangeCode(code: string, codeVerifier: string): Promise<TokenResponse>;
  refresh(refreshToken: string): Promise<TokenResponse>;
  /** Revokes the grant (refresh token and its access tokens). */
  revoke(token: string): Promise<void>;
}

export interface GmailApi {
  getProfile(accessToken: string): Promise<Profile>;
  listHistory(
    accessToken: string,
    startHistoryId: string,
    pageToken?: string,
  ): Promise<HistoryPage>;
  getMessage(accessToken: string, id: string): Promise<Message>;
  modifyLabels(
    accessToken: string,
    id: string,
    change: { add: readonly string[]; remove: readonly string[] },
  ): Promise<void>;
  listLabels(accessToken: string): Promise<Label[]>;
  createLabel(accessToken: string, name: string): Promise<Label>;
  watch(accessToken: string, topicName: string): Promise<{ historyId: string; expiration: string }>;
  stop(accessToken: string): Promise<void>;
}
