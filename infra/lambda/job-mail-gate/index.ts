/**
 * The gate's Lambda entry point: wires `gate-handler.ts` to Postgres and Secrets Manager. The login
 * may run two functions and read no table (T-1014 part 2 creates both).
 */
import { readFileSync } from 'node:fs';
import { SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { openMailGateStore } from '@autopilot/db/mail-gate';
import { PROVEN_FORWARDERS, type BounceRequest } from '@autopilot/inbox/job-mail';
import { z } from 'zod';
import { gateMetric } from './metric.js';
import { createGate } from './gate-handler.js';

const env = z
  .object({
    AWS_REGION: z.string().min(1),
    JOB_MAIL_DOMAIN: z.string().min(1),
    ADDRESS_KEY_SECRET_ID: z.string().min(1),
    // T-1016 section 8: where the request for one bounce goes. Without it no bounce is asked.
    BOUNCE_QUEUE_URL: z.url().optional(),
    DB_HOST: z.string().min(1),
    DB_USER: z.string().min(1),
    // Where the Node.js runtime keeps the certificates of Amazon RDS.
    DB_SSL_CA_FILE: z.string().default('/var/runtime/ca-cert.pem'),
  })
  .parse(process.env);

const BUDGET_MS = 2000;
/** The first message of an instance, while it may still be logging in. Below the function's 20 seconds. */
const FIRST_BUDGET_MS = 12_000;
/** Lambda ends a start of over 10 seconds and begins again. */
const WARM_UP_MS = 8000;

const store = openMailGateStore({
  host: env.DB_HOST,
  user: env.DB_USER,
  region: env.AWS_REGION,
  sslCa: readFileSync(env.DB_SSL_CA_FILE, 'utf8'),
  timeoutMs: BUDGET_MS,
  connectMs: FIRST_BUDGET_MS,
});
const secrets = new SecretsManagerClient({});
const sqs = new SQSClient({});
let addressKey: Promise<Uint8Array> | undefined;

/** Read once for each instance; a failed read is tried again with the next message. */
function key(): Promise<Uint8Array> {
  addressKey ??= secrets
    .send(new GetSecretValueCommand({ SecretId: env.ADDRESS_KEY_SECRET_ID }))
    .then((out) => Buffer.from(z.string().min(43).parse(out.SecretString), 'utf8'))
    .catch((e: unknown) => {
      addressKey = undefined;
      throw e;
    });
  return addressKey;
}

// Key and login before the first message, so that it need not wait for them. A start without either
// goes on: the gate tries again with the message, and judges without the database if it must.
await Promise.race([
  Promise.allSettled([key(), store.ready()]),
  new Promise((resolve) => setTimeout(resolve, WARM_UP_MS).unref()),
]);

export const handler = createGate({
  domain: env.JOB_MAIL_DOMAIN,
  key,
  store,
  proven: PROVEN_FORWARDERS,
  log: (line) => {
    console.log(JSON.stringify(gateMetric(line, Date.now())));
  },
  budgetMs: BUDGET_MS,
  firstBudgetMs: FIRST_BUDGET_MS,
  ...(env.BOUNCE_QUEUE_URL === undefined
    ? {}
    : {
        bounce: async (request: BounceRequest) => {
          await sqs.send(
            new SendMessageCommand({
              QueueUrl: env.BOUNCE_QUEUE_URL,
              MessageBody: JSON.stringify(request),
            }),
          );
        },
      }),
});
