/**
 * Receives the client error beacon (T-817). Same-origin only, 512 bytes at most, one fixed window
 * per process; the line holds the error class and the route and nothing else.
 */
import { NextResponse } from 'next/server';
import { sameOrigin } from '../../../lib/api-origin.js';
import {
  CLIENT_ERROR_MAX_BYTES,
  CLIENT_ERROR_PER_MINUTE,
  createWindow,
  isReportableRoute,
  parseClientError,
} from '../../../lib/client-error.js';
import { logClientError } from '../../../lib/web-observability.js';

const allow = createWindow(CLIENT_ERROR_PER_MINUTE);

export async function POST(request: Request): Promise<NextResponse> {
  if (!sameOrigin(request)) return new NextResponse(null, { status: 403 });
  const length = Number(request.headers.get('content-length') ?? '0');
  if (length > CLIENT_ERROR_MAX_BYTES) return new NextResponse(null, { status: 413 });
  const report = parseClientError(await request.text());
  if (report === undefined) return new NextResponse(null, { status: 400 });
  if (isReportableRoute(report.route) && allow()) logClientError(report);
  return new NextResponse(null, { status: 204 });
}
