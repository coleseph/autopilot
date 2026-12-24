/**
 * The gmail role's wiring (CO-18, TM-INB-01): mailbox sync, undo, disconnect and the poll. Its task
 * role (`GmailWorkers`) is the only one that opens a Gmail refresh token in normal operation, so a
 * crawler, ATS or resume compromise in the general service does not reach the tokens.
 *
 * This role still parses hostile email. Gmail returns the message already split into JSON parts;
 * `@autopilot/inbox` decodes them in pure JS with size and depth caps (gmail/mime.ts), with no
 * native parser and no subprocess. A boundary rule keeps this file away from the crawler, ATS,
 * resume and sources code (`.dependency-cruiser.cjs`, gmail-role-imports-no-hostile-web-parsers).
 */
import { CredentialCipher } from '@autopilot/crypto';
import type { DataAccess } from '@autopilot/db';
import {
  createGatewayEmailModel,
  createGmailApi,
  createGmailWorker,
  createGoogleOAuth,
  type GmailWorker,
} from '@autopilot/inbox';
import { buildGateway, kmsFor, WorkerCompositionError, type WorkerCtx } from './boot-context.js';
import { workerGroupEnabled } from './config.js';

/**
 * Everything this role runs: the Gmail worker and nothing else. A narrow type on purpose, so this
 * file never imports the full composition (and through it the crawler and ATS code).
 */
export interface GmailRoleWiring {
  readonly data: DataAccess;
  readonly gmail: GmailWorker;
}

export function buildGmailRole(ctx: WorkerCtx): GmailRoleWiring {
  const { cfg } = ctx;
  // A gmail service with no Gmail settings would drain nothing; refuse to boot rather than idle.
  if (!workerGroupEnabled(cfg, 'gmail'))
    throw new WorkerCompositionError('the gmail role needs the Gmail settings');
  const { kms, keyId } = kmsFor(
    ctx,
    cfg.KMS_CREDENTIALS_KEY_ID,
    'Gmail credentials',
    'credentials',
  );
  const gateway = buildGateway(ctx);
  return {
    data: ctx.data,
    gmail: createGmailWorker({
      data: ctx.data,
      oauth: createGoogleOAuth(ctx.fetch, {
        clientId: cfg.GOOGLE_OAUTH_CLIENT_ID ?? '',
        clientSecret: cfg.GOOGLE_OAUTH_CLIENT_SECRET ?? '',
        redirectUri: cfg.GMAIL_REDIRECT_URI ?? '',
      }),
      gmail: createGmailApi(ctx.fetch),
      opener: new CredentialCipher(kms, keyId),
      topicName: cfg.GMAIL_PUSH_TOPIC ?? '',
      model: (userId) => createGatewayEmailModel(gateway, userId),
      logger: ctx.log,
    }),
  };
}
