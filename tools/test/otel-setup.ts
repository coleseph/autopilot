/**
 * T-805: every process creates its span before application code runs, so a test that exercises a
 * workflow, a scheduled job or a request needs a tracer provider and a context manager, the way
 * `initTracing` gives a real process. Tests that read the exported spans install their own.
 */
import { installTestTracer } from '../../packages/observability/src/test-support';

installTestTracer();
