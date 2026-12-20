/**
 * Calls whose failures carry the API's field issues, so a form can show each message next to its
 * field (T-721, docs/plan/07_UX_SPEC.md). Everything else is `call()` in support-api.ts: the
 * visitor's own cookies and CSRF token, a closed set of failure reasons, no API text shown.
 */
import { ApiError, type FieldIssue, type callRoute } from '@autopilot/contracts';
import { call, type FailureReason, type SupportApiDeps } from './support-api.js';

export type FormOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly reason: FailureReason;
      /** The API's `details` for an invalid request; empty for every other failure. */
      readonly issues: readonly FieldIssue[];
    };

export async function callForm<T>(
  deps: SupportApiDeps,
  run: (opts: Parameters<typeof callRoute>[2]) => Promise<T>,
): Promise<FormOutcome<T>> {
  let issues: readonly FieldIssue[] = [];
  const out = await call(deps, async (opts) => {
    try {
      return await run(opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'invalid_request') {
        issues = err.body.error.details ?? [];
      }
      throw err;
    }
  });
  return out.ok ? out : { ok: false, reason: out.reason, issues };
}
