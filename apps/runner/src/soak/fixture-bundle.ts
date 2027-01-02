/**
 * Fixture helpers shared by the runner's e2e tests and the go-live soak (T-409 part 4): a bundle
 * for a fake Greenhouse variant and an in-memory attempt API. Dev tooling only: nothing in the
 * container's entrypoint imports this file.
 */
import { greenhouse } from '@autopilot/ats-adapters';
import { contextFor, PDF_BYTES } from '@autopilot/ats-adapters/testing';
import type { FormSchema } from '@autopilot/ats-core';
import type { AutoAttemptResultBody, AutoBundle, AutoCheckClass } from '@autopilot/contracts';
import type { FixtureServer } from '@autopilot/fixtures-ats';
import type { AttemptApi, IntentDecision } from '../api.js';

const http = async (url: string) => {
  const res = await fetch(url);
  return { status: res.status, json: res.status === 200 ? ((await res.json()) as unknown) : null };
};

export async function bundleFor(
  server: FixtureServer,
  variant: string,
  qs = '',
): Promise<AutoBundle> {
  const url = server.applyUrl('greenhouse', variant);
  const match = greenhouse.detect(new URL(url));
  if (match === null) throw new Error('fixture URL is not a Greenhouse URL');
  const schema = (await greenhouse.fetchSchema(match, http)) as FormSchema;
  const plan = greenhouse.plan(schema, contextFor(schema));
  const files = plan.ops.flatMap((op) =>
    op.kind === 'attach'
      ? [
          {
            ref: op.signature,
            name: op.file.name,
            mimeType: op.file.mimeType,
            contentBase64: Buffer.from(PDF_BYTES).toString('base64'),
          },
        ]
      : [],
  );
  const applyUrl = url + qs;
  return {
    attemptId: '01a29056-4fd9-71e7-93c9-bf0b9ef80c77',
    applicationId: '01a29056-4fc9-7437-af0a-45c8c0514497',
    ats: 'greenhouse',
    applyUrl,
    targetHost: new URL(applyUrl).host,
    traceId: 'trace-fixture',
    plan: plan as unknown as Record<string, unknown>,
    files,
    // Closed, as every system's switch is until an operator opens it (T-1022).
    passiveChecks: false,
  };
}

/** `intent` may answer by the class the runner reports (T-1022), as the server does. */
export function fakeApi(
  bundle: AutoBundle,
  intent: IntentDecision | ((checkClass: AutoCheckClass) => IntentDecision),
) {
  const log: string[] = [];
  const classes: AutoCheckClass[] = [];
  let reported: AutoAttemptResultBody | null = null;
  const api: AttemptApi = {
    bundle: () => {
      log.push('bundle');
      return Promise.resolve(bundle);
    },
    submitIntent: (checkClass) => {
      log.push('intent');
      classes.push(checkClass);
      return Promise.resolve(typeof intent === 'function' ? intent(checkClass) : intent);
    },
    result: (body) => {
      log.push('result');
      reported = body;
      return Promise.resolve();
    },
  };
  return { api, log, classes, reported: () => reported };
}
