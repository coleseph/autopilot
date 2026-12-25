/**
 * FCM HTTP v1 sender, Android only (T-934 D5, D6, section 3). The URL is built from a fixed host
 * and a project id that passed a shape check; the device token travels in the body, never in a URL
 * or a log line. The OAuth access token comes from a provider handed in by the composition root
 * (Google workload identity federation from the workers' AWS role, or a service-account grant),
 * is cached by that provider, and is dropped here when Google answers 401 or 403.
 */
import { fcmMessage, FcmMessage } from './native-payload.js';
import {
  SenderUnavailableError,
  type PushMessage,
  type PushResult,
  type PushSender,
  type PushTarget,
} from './senders.js';

export const FCM_HOST = 'fcm.googleapis.com';
const PROJECT_ID = /^[a-z][a-z0-9-]{4,29}$/;

export interface FcmRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly timeoutMs: number;
}
export interface FcmResponse {
  readonly status: number;
  /** The parsed JSON error body, when there is one. */
  readonly body?: unknown;
}
/** One request to Google; replaceable, so CI never reaches Google. */
export type FcmTransport = (request: FcmRequest) => Promise<FcmResponse>;

export interface FcmAccessTokens {
  get(): Promise<string>;
  /** Forget the cached token: Google refused it. */
  drop(): void;
}

export interface FcmConfig {
  readonly transport: FcmTransport;
  readonly projectId: string;
  readonly accessTokens: FcmAccessTokens;
}

export const FCM_TIMEOUT_MS = 5000;

interface ErrorDetail {
  readonly errorCode?: unknown;
  readonly fieldViolations?: readonly { readonly field?: unknown }[];
}

function detailsOf(body: unknown): readonly ErrorDetail[] {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details;
  return Array.isArray(details) ? (details as ErrorDetail[]) : [];
}

export function createFcmSender(config: FcmConfig): PushSender {
  if (!PROJECT_ID.test(config.projectId)) throw new Error('FCM project id is not well formed');
  const url = `https://${FCM_HOST}/v1/projects/${config.projectId}/messages:send`;
  return {
    async send(target: PushTarget, message: PushMessage): Promise<PushResult> {
      if (target.provider !== 'fcm') return 'rejected';
      if (message.kind === undefined) return 'rejected';
      let body: string;
      try {
        body = JSON.stringify(
          fcmMessage(
            target.token,
            message.kind,
            message.idempotencyKey,
            message.urgency === 'high',
          ),
        );
      } catch {
        // A token that does not fit the schema is not a token Google issued.
        return 'gone';
      }
      FcmMessage.parse(JSON.parse(body));
      const accessToken = await config.accessTokens.get();
      const response = await config.transport({
        url,
        headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
        body,
        timeoutMs: FCM_TIMEOUT_MS,
      });
      return answer(response, () => {
        config.accessTokens.drop();
      });
    },
  };
}

function answer(response: FcmResponse, dropAccessToken: () => void): PushResult {
  const { status } = response;
  if (status === 200) return 'sent';
  const details = detailsOf(response.body);
  const codes = details.map((d) => d.errorCode);
  // Google answers a dead token with 404 (UNREGISTERED) and a token from another project with 403
  // (SENDER_ID_MISMATCH): read the error code before the status, so neither looks like our own
  // credentials failing.
  if (codes.includes('UNREGISTERED') || codes.includes('SENDER_ID_MISMATCH')) return 'gone';
  if (status === 401 || status === 403) {
    dropAccessToken();
    throw new SenderUnavailableError('FCM refused our access token', 'fcm_access_token');
  }
  if (status === 400 || codes.includes('INVALID_ARGUMENT')) {
    const namesToken = details.some((d) =>
      (d.fieldViolations ?? []).some((v) => v.field === 'message.token'),
    );
    return namesToken ? 'gone' : 'rejected';
  }
  // QUOTA_EXCEEDED, UNAVAILABLE, INTERNAL and anything else: the outbox retries.
  throw new Error(`FCM answered ${String(status)}`);
}
