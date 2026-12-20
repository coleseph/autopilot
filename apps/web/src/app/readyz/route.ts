/** Readiness for the load balancer (T-702): 200 only while the API answers /readyz. */
import { webReadiness } from '../../lib/readiness.js';

export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const { ok } = await webReadiness();
  return Response.json(
    { ok },
    { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } },
  );
}
