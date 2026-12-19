/**
 * The AWS side of the scheduled break-glass review (T-512, CO-15): the Lambda call to the review
 * function, the CloudWatch Logs reads of the database's pgaudit group, and the page and heartbeat lines
 * that infra alarms on. Clients are injected so tests never reach AWS; the privacy worker's `build`
 * passes real `LambdaClient` and `CloudWatchLogsClient` instances (its task role carries exactly these
 * permissions, infra/src/constructs/breakglass.ts `grantReviewJob`).
 */
import { InvokeCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import {
  DescribeLogStreamsCommand,
  FilterLogEventsCommand,
  type CloudWatchLogsClient,
} from '@aws-sdk/client-cloudwatch-logs';
import type { PgauditSource } from './review.js';
import {
  createCloudWatchPgauditSource,
  createLambdaReviewBroker,
  type DbLogs,
  type ReviewBroker,
  type ReviewInvoke,
  type ScheduleSummary,
} from './schedule.js';

type Sender<C extends { send: unknown }> = Pick<C, 'send'>;

/** Events the infra alarms match on (`Breakglass` construct): one per run, and one per page. */
export const REVIEW_RUN_EVENT = 'breakglass.review.run';
export const REVIEW_PAGE_EVENT = 'breakglass.review.page';

export function createLambdaInvoke(
  client: Sender<LambdaClient>,
  functionName: string,
): ReviewInvoke {
  return async (payload) => {
    const out = await client.send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'RequestResponse',
        Payload: new TextEncoder().encode(JSON.stringify(payload)),
      }),
    );
    if (out.FunctionError !== undefined) throw new Error('break-glass review function failed');
    if (out.Payload === undefined) throw new Error('break-glass review function sent no answer');
    return JSON.parse(new TextDecoder().decode(out.Payload)) as unknown;
  };
}

export function createCloudWatchDbLogs(
  client: Sender<CloudWatchLogsClient>,
  logGroupName: string,
): DbLogs {
  return {
    async filterEvents(query) {
      const events: { message: string; timestamp: number }[] = [];
      let nextToken: string | undefined;
      do {
        const out = await client.send(
          new FilterLogEventsCommand({
            logGroupName,
            startTime: query.startTime,
            endTime: query.endTime,
            filterPattern: query.filterPattern,
            ...(nextToken === undefined ? {} : { nextToken }),
          }),
        );
        for (const e of out.events ?? [])
          if (e.message !== undefined && e.timestamp !== undefined)
            events.push({ message: e.message, timestamp: e.timestamp });
        nextToken = out.nextToken;
      } while (nextToken !== undefined);
      return events;
    },
    async newestEventTime() {
      const out = await client.send(
        new DescribeLogStreamsCommand({
          logGroupName,
          orderBy: 'LastEventTime',
          descending: true,
          limit: 1,
        }),
      );
      return out.logStreams?.[0]?.lastEventTimestamp ?? null;
    },
  };
}

/** The slice of the logger the review needs; the worker's logger fits it. */
export interface ReviewLog {
  info(msg: 'break-glass review ran', fields: { event: string; count: number }): void;
  error(msg: 'break-glass review needs a person', fields: { event: string }): void;
}

export interface ReviewWiring {
  readonly broker: ReviewBroker;
  readonly source: PgauditSource;
  readonly page: (message: string) => void;
  readonly onRun: (summary: ScheduleSummary) => void;
}

/**
 * Builds the job's collaborators from the environment: `BREAKGLASS_REVIEW_FUNCTION` and
 * `BREAKGLASS_DB_LOG_GROUP`. Either one missing is a boot error, not a silent no-op, because a review
 * that is not wired must show up as a failed start (and as the missing-heartbeat alarm).
 */
export function createReviewWiring(opts: {
  env: Readonly<Record<string, string | undefined>>;
  lambda: Sender<LambdaClient>;
  logs: Sender<CloudWatchLogsClient>;
  log: ReviewLog;
}): ReviewWiring {
  const fn = opts.env['BREAKGLASS_REVIEW_FUNCTION'];
  const group = opts.env['BREAKGLASS_DB_LOG_GROUP'];
  if (!fn || !group)
    throw new Error('BREAKGLASS_REVIEW_FUNCTION and BREAKGLASS_DB_LOG_GROUP are required');
  return {
    broker: createLambdaReviewBroker(createLambdaInvoke(opts.lambda, fn)),
    source: createCloudWatchPgauditSource(createCloudWatchDbLogs(opts.logs, group)),
    // The message names request and incident ids; the log line carries none of it (the alarm only
    // needs the event, and on-call lists the due sessions from the review function).
    page: () => {
      opts.log.error('break-glass review needs a person', { event: REVIEW_PAGE_EVENT });
    },
    onRun: (summary) => {
      opts.log.info('break-glass review ran', { event: REVIEW_RUN_EVENT, count: summary.due });
    },
  };
}
