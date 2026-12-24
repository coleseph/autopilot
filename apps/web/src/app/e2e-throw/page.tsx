import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

/**
 * A page that throws, for the production-build observability test (T-817). Only a test build
 * (AUTOPILOT_E2E_BUILD=1, inlined at build time) keeps the throw; every other build answers 404.
 * The error message holds a planted secret so the test can prove it never reaches a log line.
 */
export default function ThrowPage(): never {
  if (process.env.AUTOPILOT_E2E_BUILD !== '1') notFound();
  throw new Error(
    'planted failure sk-ant-api03-PLANTEDSECRETPLANTEDSECRETPLANTED jane.doe@example.com',
  );
}
