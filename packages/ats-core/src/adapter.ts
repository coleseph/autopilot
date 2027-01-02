/**
 * The ATS adapter interface (doc 04 section 6). An adapter supplies the vendor-specific parts
 * (URL detection, API schema, DOM parsing, navigation and confirmation markers); planning,
 * executing, verifying and submitting are shared, so every adapter gets the same safety rules.
 */
import type { DomSnapshot } from './dom/snapshot.js';
import type { BrowserDriver } from './driver/types.js';
import { adapterKindOf } from './form/host.js';
import type { AtsKind, AtsMatch, FormSchema } from './form/schema.js';
import type { SubmitGate } from './guard/submit-gate.js';
import { buildFillPlan } from './plan/build.js';
import type { FillContext, FillPlan } from './plan/types.js';
import { executeFillPlan, type ExecuteDeps, type FillResult } from './run/execute.js';
import type { Issue } from './run/issues.js';
import {
  submitForm,
  verifyPage,
  type SubmitRequestInput,
  type SubmitResult,
  type SubmitSpec,
} from './run/submit.js';

export interface JsonResponse {
  readonly status: number;
  readonly json: unknown;
}

/** GET a JSON document. Workers pass a fetcher behind the egress allowlist; tests the fixture. */
export type JsonFetcher = (url: string) => Promise<JsonResponse>;

export interface AtsAdapter {
  readonly ats: AtsKind;
  detect(url: URL): AtsMatch | null;
  /** API-first schema; null when the vendor has none or the job is gone. */
  fetchSchema(job: AtsMatch, http: JsonFetcher): Promise<FormSchema | null>;
  /** DOM fallback, pure over a snapshot. */
  parseForm(dom: DomSnapshot): FormSchema;
  /** Deterministic; unknowns become needs-you. */
  plan(schema: FormSchema, ctx: FillContext): FillPlan;
  fill(driver: BrowserDriver, plan: FillPlan, deps: ExecuteDeps): Promise<FillResult>;
  /**
   * `passiveChecksOpen` (T-1022): the page may carry an invisible check and still be gone on with.
   * Default closed: every check is an issue.
   */
  verify(driver: BrowserDriver, opts?: { readonly passiveChecksOpen?: boolean }): Promise<Issue[]>;
  submit(driver: BrowserDriver, gate: SubmitGate, req: SubmitRequestInput): Promise<SubmitResult>;
}

export interface AdapterSpec extends SubmitSpec {
  readonly ats: AtsKind;
  detect(url: URL): AtsMatch | null;
  fetchSchema(job: AtsMatch, http: JsonFetcher): Promise<FormSchema | null>;
}

export function createAdapter(spec: AdapterSpec): AtsAdapter {
  return Object.freeze({
    ats: spec.ats,
    detect: (url: URL) => spec.detect(url),
    fetchSchema: (job: AtsMatch, http: JsonFetcher) => spec.fetchSchema(job, http),
    parseForm: (dom: DomSnapshot) => spec.parseForm(dom),
    // A native form (T-968, `ats: 'autopilot'`) is delivered in the app (T-969 D3); no adapter plans
    // or fills one. `adapterKindOf` throws for it.
    plan: (schema: FormSchema, ctx: FillContext) => {
      adapterKindOf(schema.ats);
      return buildFillPlan(schema, ctx);
    },
    fill: (driver: BrowserDriver, plan: FillPlan, deps: ExecuteDeps) => {
      adapterKindOf(plan.ats);
      return executeFillPlan(driver, plan, spec, deps);
    },
    verify: (driver: BrowserDriver, opts?: { readonly passiveChecksOpen?: boolean }) =>
      verifyPage(driver, spec, opts?.passiveChecksOpen === true),
    submit: (driver: BrowserDriver, gate: SubmitGate, req: SubmitRequestInput) =>
      submitForm(driver, gate, spec, req),
  });
}
