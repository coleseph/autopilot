/**
 * Route definitions. A route is the only unit the gateway can run: a routing-table entry, a
 * prompt file, declared input fields with their data sources, and a Zod output schema.
 * Registration-time checks make the unsafe shapes unrepresentable rather than caught later.
 */
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import * as z from 'zod/v4';
import { LlmGatewayError } from './errors.js';
import { assertLlmSafe, type FieldSource, type ResolvedField } from './fields.js';
import type { GuestCallKind } from './guest.js';
import type { Effort, ModelId } from './models.js';
import type { Prompt } from './prompts.js';
import { ROUTING_TABLE, isRouteName, type RouteName } from './routing.js';
import { UNTRUSTED_NOTICE, type Delimiter } from './untrusted.js';

/** none: never cached (required when any input is S2). per_user: cached for the same user only. shared: across users (S0 inputs only). */
export type CachePolicy = 'none' | 'per_user' | 'shared';

export interface FieldSpec {
  readonly schema: z.ZodType;
  readonly source: FieldSource;
}

export interface LlmRouteSpec<O> {
  readonly name: RouteName;
  readonly prompt: Prompt;
  readonly fields: Readonly<Record<string, FieldSpec>>;
  readonly output: z.ZodType<O>;
  readonly cache: CachePolicy;
  /** Lower than the routing table's ceiling only. */
  readonly maxTokens?: number;
  /** Required when any field is untrusted (U): path of the injection eval set under evals/injection. */
  readonly injectionSet?: string;
  /**
   * T-863: this route serves visitors without an account and nobody else. `message` reads the words
   * picked from what they typed, `resume` the one file they gave.
   */
  readonly guest?: GuestCallKind;
}

export interface LlmRoute<O> {
  readonly name: RouteName;
  readonly model: ModelId;
  readonly effort: Effort;
  readonly maxTokens: number;
  readonly prompt: Prompt;
  readonly system: string;
  readonly input: z.ZodObject;
  readonly output: z.ZodType<O>;
  readonly outputJsonSchema: Record<string, unknown>;
  readonly fields: Readonly<Record<string, ResolvedField>>;
  readonly fieldOrder: readonly string[];
  readonly readsUntrusted: boolean;
  readonly allS0: boolean;
  readonly cache: CachePolicy;
  readonly injectionSet: string | undefined;
  readonly guest: GuestCallKind | undefined;
  render(input: Record<string, unknown>, delimiter: Delimiter): string;
}

function fail(route: string, message: string): never {
  throw new LlmGatewayError('route_invalid', `route ${route}: ${message}`, route);
}

function resolveFields(spec: LlmRouteSpec<unknown>): Record<string, ResolvedField> {
  const names = Object.keys(spec.fields);
  if (names.length === 0) fail(spec.name, 'declares no input fields');
  const out: Record<string, ResolvedField> = {};
  for (const name of names) {
    if (!/^[a-z][a-zA-Z0-9]{0,40}$/.test(name)) fail(spec.name, `invalid field name ${name}`);
    out[name] = assertLlmSafe(spec.name, name, (spec.fields[name] as FieldSpec).source);
  }
  return out;
}

/**
 * T-863 section 3: the S3 screen misses some phrasings, so a message route can only be built from
 * selected words and values that are about no one. A field that takes a whole message is refused.
 */
function checkGuestPolicy(
  spec: LlmRouteSpec<unknown>,
  fields: Record<string, ResolvedField>,
): void {
  const words = Object.entries(spec.fields).filter(([, f]) => 'guestWords' in f.source);
  if (spec.guest === undefined) {
    if (words.length > 0) fail(spec.name, 'reads guest words, so it must be a guest route');
    return;
  }
  if (spec.cache !== 'none') fail(spec.name, 'a guest route is never cached (cache: none)');
  if (spec.guest === 'resume') return;
  for (const [name, f] of Object.entries(fields)) {
    if (words.some(([w]) => w === name)) continue;
    if (f.cls !== 'S0' || f.untrusted)
      fail(spec.name, `field ${name} must be guest words or a trusted S0 value`);
  }
}

function checkPolicy(spec: LlmRouteSpec<unknown>, fields: Record<string, ResolvedField>): void {
  const values = Object.values(fields);
  const allS0 = values.every((f) => f.cls === 'S0');
  if (spec.cache === 'shared' && !allS0) {
    fail(spec.name, 'a cross-user cache needs every input field to be S0 (TM-LLM-05)');
  }
  if (spec.cache !== 'none' && values.some((f) => f.cls === 'S2')) {
    fail(spec.name, 'reads an S2 field, so its responses must never be cached (cache: none)');
  }
  checkGuestPolicy(spec, fields);
  const untrusted = values.some((f) => f.untrusted);
  if (untrusted && spec.injectionSet === undefined) {
    fail(spec.name, 'reads untrusted text, so it must name an injection eval set (TM-LLM-01)');
  }
  const ceiling = ROUTING_TABLE[spec.name].maxTokens;
  if (spec.maxTokens !== undefined && (spec.maxTokens < 256 || spec.maxTokens > ceiling)) {
    fail(spec.name, `maxTokens must be between 256 and the routing ceiling ${String(ceiling)}`);
  }
}

function renderValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function makeRenderer(order: readonly string[], fields: Record<string, ResolvedField>) {
  return (input: Record<string, unknown>, delimiter: Delimiter): string =>
    order
      .filter((name) => input[name] !== undefined && input[name] !== null)
      .map((name) => {
        const text = renderValue(input[name]);
        if ((fields[name] as ResolvedField).untrusted) return delimiter.wrap(name, text);
        return `<field name="${name}">\n${text}\n</field>`;
      })
      .join('\n\n');
}

export function defineLlmRoute<O>(spec: LlmRouteSpec<O>): LlmRoute<O> {
  if (!isRouteName(spec.name)) fail(String(spec.name), 'is not in the routing table');
  const entry = ROUTING_TABLE[spec.name];
  const fields = resolveFields(spec);
  checkPolicy(spec, fields);
  const shape = Object.fromEntries(Object.entries(spec.fields).map(([k, f]) => [k, f.schema]));
  const readsUntrusted = Object.values(fields).some((f) => f.untrusted);
  const system = readsUntrusted
    ? `${spec.prompt.text.trim()}\n\n${UNTRUSTED_NOTICE}`
    : spec.prompt.text.trim();
  const order = Object.keys(spec.fields);
  return {
    name: spec.name,
    model: entry.model,
    effort: entry.effort,
    maxTokens: spec.maxTokens ?? entry.maxTokens,
    prompt: spec.prompt,
    system,
    input: z.strictObject(shape),
    output: spec.output,
    outputJsonSchema: zodOutputFormat(spec.output).schema,
    fields,
    fieldOrder: order,
    readsUntrusted,
    allS0: Object.values(fields).every((f) => f.cls === 'S0'),
    cache: spec.cache,
    injectionSet: spec.injectionSet,
    guest: spec.guest,
    render: makeRenderer(order, fields),
  };
}
