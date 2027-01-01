import { NextResponse } from 'next/server';
import { loadFilterFile } from '../../../../../lib/job-mail-api.js';
import { serverDeps } from '../../../../../lib/server-api.js';
import { requireSession } from '../../../../../lib/session.js';

/**
 * The Gmail filter file of T-501, made for the signed-in person's +jobs address. It holds no mail and
 * needs no access to any: the person imports it in Gmail themselves.
 */
export async function GET(): Promise<NextResponse> {
  await requireSession();
  const res = await loadFilterFile(await serverDeps());
  if (!res.ok) return new NextResponse(null, { status: res.reason === 'unavailable' ? 503 : 404 });
  return new NextResponse(res.value.xml, {
    headers: {
      'content-type': 'application/xml; charset=utf-8',
      'content-disposition': `attachment; filename="${res.value.fileName}"`,
      'cache-control': 'no-store',
    },
  });
}
