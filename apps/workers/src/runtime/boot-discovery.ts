/**
 * The crawl's composition (T-301, T-714, T-950): the shared per-host budget and the discovery
 * runtime built on it. The general role uses it for the registry health pass; the crawl role uses
 * it for the lane loops, one runtime per lane so each lane has its own request timeout.
 */
import {
  createValkeyKv,
  createValkeyKvWithIam,
  CRAWL_KEY_PREFIX,
  iamTokenProvider,
  MemoryKv,
} from '@autopilot/kv';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import {
  aggregatorHostPolicies,
  boardConnectors,
  crawlerUserAgent,
  discoveryConnectors,
  type ConnectorRegistry,
  type FetchLimits,
} from '@autopilot/sources';
import {
  createWorkerDiscoveryRuntime,
  deferredCrawlStore,
  type PauseEvent,
} from '../discovery/index.js';
import { fixtureResolver, fixtureTransport } from '../discovery/fixture-transport.js';
import { localOnly, type WorkerCtx } from './boot-context.js';
import type { WorkerWiring } from './compose.js';
import { workerGroupEnabled } from './config.js';

type DiscoveryRuntime = ReturnType<typeof createWorkerDiscoveryRuntime>;

/** IAM over TLS (ElastiCache); a plain local Valkey only in dev and test (config checks the url). */
function connectCrawlStore(ctx: WorkerCtx) {
  const { cfg } = ctx;
  const url = cfg.CRAWL_KV_URL ?? '';
  const keySecret = cfg.CRAWL_KV_KEY_SECRET ?? '';
  if (!url.startsWith('rediss://')) {
    localOnly(ctx, 'a local crawl store without IAM', 'local-crawl-store');
    return Promise.resolve(createValkeyKv({ url, keySecret, keyPrefix: CRAWL_KEY_PREFIX }));
  }
  const user = cfg.CRAWL_KV_USER ?? '';
  return createValkeyKvWithIam({
    url,
    keySecret,
    keyPrefix: CRAWL_KEY_PREFIX,
    username: user,
    token: iamTokenProvider({
      cacheName: cfg.CRAWL_KV_CACHE_NAME ?? '',
      userId: user,
      region: cfg.AWS_REGION ?? '',
    }),
  });
}

/** The counters a lease loss and a pause or resume go out as (T-950 §D3, D5). */
function crawlHooks(ctx: WorkerCtx): {
  onLeaseLost: () => void;
  onPauseEvent: (e: PauseEvent) => void;
} {
  return {
    onLeaseLost: () => {
      ctx.log.warn('crawl lease lost', { event: METRIC_EVENTS.crawlLeaseLost });
    },
    onPauseEvent: (e) => {
      ctx.log.warn(e.kind === 'paused' ? 'crawl board paused' : 'crawl board resumed', {
        event: e.kind === 'paused' ? METRIC_EVENTS.crawlPaused : METRIC_EVENTS.crawlResumed,
        lane: e.lane,
        ...(e.kind === 'paused' ? { outcome: e.hostWide ? `${e.reason}:host` : e.reason } : {}),
      });
    },
  };
}

export interface DiscoveryParts {
  readonly registry: ConnectorRegistry;
  /** A runtime on the shared budget; `limits` lowers the fetch limits (the lane's request timeout). */
  readonly makeRuntime: (limits?: Partial<FetchLimits>) => DiscoveryRuntime;
  readonly onLeaseLost: () => void;
  readonly onPauseEvent: (e: PauseEvent) => void;
}

/**
 * Off (undefined) without the crawl store: N tasks on per-process budgets would multiply the load
 * on each ATS host (AB-04), so it never falls back. `what` names what stays off, for the boot line.
 */
export function discoveryParts(
  ctx: WorkerCtx,
  what: readonly string[],
): DiscoveryParts | undefined {
  const { cfg } = ctx;
  const fixture = cfg.FIXTURE_NETWORK_ORIGIN;
  const hooks = crawlHooks(ctx);
  if (fixture !== undefined && !workerGroupEnabled(cfg, 'crawl')) {
    // T-728 D6 and review condition 6: on the fixture network only (dev/test, loopback, a fixed
    // host list), so a per-process budget cannot add load to any real ATS host (AB-04). With a
    // crawl store configured, the shared budget below is used as everywhere else.
    localOnly(ctx, 'discovery on the fixture network', 'fixture-discovery');
    return {
      registry: boardConnectors(),
      makeRuntime: (limits) =>
        createWorkerDiscoveryRuntime({
          userAgent: crawlerUserAgent(`https://${new URL(cfg.WEB_ORIGIN).host}`),
          budgetStore: new MemoryKv(),
          transport: fixtureTransport(fixture),
          resolve: fixtureResolver,
          log: ctx.log,
          ...(limits === undefined ? {} : { limits }),
        }),
      ...hooks,
    };
  }
  // The crawler names an https contact page on our domain (T-301 honest user agent); a plain-http
  // dev origin has none, so dev crawls only with an https WEB_ORIGIN.
  if (!workerGroupEnabled(cfg, 'crawl') || new URL(cfg.WEB_ORIGIN).protocol !== 'https:') {
    ctx.disabled.push(...what);
    return undefined;
  }
  const crawl = deferredCrawlStore(connectCrawlStore(ctx));
  ctx.closers.push(() => crawl.close());
  return {
    registry: discoveryConnectors(),
    makeRuntime: (limits) =>
      createWorkerDiscoveryRuntime({
        userAgent: crawlerUserAgent(cfg.WEB_ORIGIN),
        hostOverrides: aggregatorHostPolicies(),
        budgetStore: crawl.store,
        log: ctx.log,
        ...(limits === undefined ? {} : { limits }),
      }),
    ...hooks,
  };
}

/** The general role's discovery: the registry health pass (the crawl itself runs in the crawl role). */
export function buildDiscovery(ctx: WorkerCtx): WorkerWiring['discovery'] {
  const parts = discoveryParts(ctx, ['discovery.registry_health']);
  if (parts === undefined) return undefined;
  return {
    registry: parts.registry,
    runtime: parts.makeRuntime(),
  };
}
