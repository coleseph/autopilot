/** Test helpers: an in-memory tracer so tests can run spans without initTracing(). */
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import type { it as vitestIt } from 'vitest';
import { withSystemTrace } from './origin.js';

let installed: InMemorySpanExporter | undefined;

/**
 * Installs one in-memory tracer per test file and returns its exporter. The global provider can be
 * set only once, so a later call (a test after tools/test/otel-setup.ts) clears and reuses it.
 */
export function installTestTracer(): InMemorySpanExporter {
  if (installed !== undefined) {
    installed.reset();
    return installed;
  }
  const exporter = new InMemorySpanExporter();
  installed = exporter;
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  return exporter;
}

export function captureLogs(): {
  lines: () => Record<string, unknown>[];
  raw: () => string;
  stream: { write(s: string): void };
} {
  let buf = '';
  return {
    stream: { write: (s: string) => void (buf += s) },
    raw: () => buf,
    lines: () =>
      buf
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

/**
 * Runs `fn` with a `system` origin in scope (T-805), for tests that call a service or workflow step
 * directly instead of through the API or a workflow wrapper, which would have started one.
 */
export function withTestOrigin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemTrace('ops_script', () => fn());
}

/** `it.each` over rows (spread into the arguments, as vitest does) or single values. */
export interface Each {
  <T extends readonly unknown[] | [unknown]>(
    cases: readonly T[],
  ): (name: string, fn: (...args: T) => unknown, timeout?: number) => void;
  <T>(cases: readonly T[]): (name: string, fn: (...args: T[]) => unknown, timeout?: number) => void;
}

/** A hook body (`beforeAll(originHook(async () => {...}))`) that runs under `withTestOrigin`. */
export function originHook(fn: () => unknown): () => Promise<void> {
  return () =>
    withTestOrigin(async () => {
      await fn();
    });
}

/**
 * `it` that runs each test body under `withTestOrigin`: `const it = originIt(vitestIt)` in a test
 * file whose subject needs an origin.
 */
export function originIt(base: typeof vitestIt) {
  const wrapped = (name: string, fn: () => unknown, timeout?: number): void => {
    base(
      name,
      () =>
        withTestOrigin(async () => {
          await fn();
        }),
      ...(timeout === undefined ? [] : [timeout]),
    );
  };
  /** `it.each` over rows (spread into the arguments, as vitest does) or single values. */
  const each: Each =
    (cases: readonly unknown[]) =>
    (name: string, fn: (...args: never[]) => unknown, timeout?: number): void => {
      base.each(cases)(
        name,
        (...args: unknown[]) =>
          withTestOrigin(async () => {
            await (fn as (...a: unknown[]) => unknown)(...args);
          }),
        timeout,
      );
    };
  return Object.assign(wrapped, { each });
}
