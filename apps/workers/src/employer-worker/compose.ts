/**
 * What the employer worker runs (T-968 part 4c, T-966 part 2b): the checks between "published" and
 * "listed", and the checks that a company owns its domain. Each has its own database login, which can become
 * one narrow role; nothing here can open a candidate's row, a candidate's key or the job engine's database.
 */
import { Resolver } from 'node:dns/promises';
import {
  createEmployerWorkerDataAccess,
  listingRecordEmbedding,
  poolAuthFromEnv,
  type EmployerWorkerDataAccess,
} from '@autopilot/db';
import { createEmbedder, selectEmbeddingTransport, type LedgerStore } from '@autopilot/llm-gateway';
import { currentOrigin } from '@autopilot/observability';
import { crawlerUserAgent } from '@autopilot/sources';
import { questionVectors } from '../employer-listing/checks.js';
import { runListingTick } from '../employer-listing/tick.js';
import { fileFetcherFor } from '../employer-verification/control.js';
import { createRdapLookup } from '../employer-verification/rdap.js';
import { runVerifierTick } from '../employer-verification/tick.js';
import type { EmployerWorkerConfig } from './config.js';
import type { EmployerLoop } from './loops.js';

/** An employer waits for the listing on the page, so its loop is short; a domain check is re-run daily. */
const LISTING_EVERY_MS = 15_000;
const VERIFIER_EVERY_MS = 15 * 60_000;

const traceId = () => currentOrigin().traceId;

/** This process embeds what an employer publishes. A person's text has no place in it. */
class PersonalTextRefusedError extends Error {
  constructor() {
    super('the employer worker embeds no text of a user');
    this.name = 'PersonalTextRefusedError';
  }
}
const refuse = (): Promise<never> => Promise.reject(new PersonalTextRefusedError());

function listingLedger(data: EmployerWorkerDataAccess): LedgerStore {
  return {
    record: (row) =>
      row.userId !== null || row.route !== 'embed'
        ? refuse()
        : data.withTx((tx) =>
            listingRecordEmbedding(tx, {
              model: row.model,
              tokens: row.inputTokens,
              costUsdMicros: row.costUsdMicros,
              outcome: row.outcome,
              transport: row.transport ?? 'live',
              traceId: row.traceId,
            }),
          ),
    userSpendSince: refuse,
  };
}

/** The checks between "published" and "listed". */
function listingLoop(cfg: EmployerWorkerConfig, data: EmployerWorkerDataAccess): EmployerLoop {
  const { transport } = selectEmbeddingTransport({
    LLM_MODE: cfg.LLM_MODE,
    LLM_ALLOW_LIVE: cfg.LLM_ALLOW_LIVE,
    CI: cfg.CI,
    VOYAGE_API_KEY: cfg.VOYAGE_API_KEY,
  });
  const vectors = questionVectors(
    createEmbedder({ transport, ledger: listingLedger(data), consent: { isGranted: refuse } }),
  );
  return {
    task: 'employer_listing',
    everyMs: LISTING_EVERY_MS,
    round: async () => {
      const n = await runListingTick({ traceId, withTx: data.withTx, vectors });
      return Object.values(n).reduce((sum, x) => sum + x, 0);
    },
  };
}

export interface ComposedEmployerWorker {
  readonly loops: readonly EmployerLoop[];
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function composeEmployerWorker(cfg: EmployerWorkerConfig): ComposedEmployerWorker {
  const auth = poolAuthFromEnv({
    DB_IAM_AUTH: cfg.DB_IAM_AUTH,
    DB_SSL_CA_FILE: cfg.DB_SSL_CA_FILE,
    AWS_REGION: cfg.AWS_REGION,
  });
  const open = (role: 'listing' | 'verifier', connectionString: string) =>
    createEmployerWorkerDataAccess(role, {
      connectionString,
      // One loop, one transaction at a time; the second is for the health probe.
      max: 2,
      applicationName: `autopilot-employer-${role}`,
      auth,
    });
  const listing = open('listing', cfg.LISTING_DATABASE_URL);
  const verifier = open('verifier', cfg.VERIFIER_DATABASE_URL);
  const userAgent = crawlerUserAgent(cfg.WEB_ORIGIN);
  const dns = new Resolver({ timeout: 5000, tries: 2 });
  const verifierPorts = {
    now: () => new Date(),
    traceId,
    withTx: verifier.withTx,
    resolveTxt: (name: string) => dns.resolveTxt(name),
    fileFetcherFor: fileFetcherFor({ userAgent }),
    rdap: createRdapLookup({ userAgent }),
  };
  return {
    loops: [
      ...(cfg.EMPLOYER_LISTING === undefined ? [] : [listingLoop(cfg, listing)]),
      {
        task: 'employer_verification',
        everyMs: VERIFIER_EVERY_MS,
        round: async () => (await runVerifierTick(verifierPorts)).examined,
      },
    ],
    ping: async () => {
      await Promise.all([listing.ping(), verifier.ping()]);
    },
    close: async () => {
      await Promise.all([listing.close(), verifier.close()]);
    },
  };
}
