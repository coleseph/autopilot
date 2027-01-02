import { getEventsSource } from '../../../../../events/source.js';
import { getSession } from '../../../../../lib/session.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

/** The calendar file of a registered person, as a download. Anything else is a plain 404. */
export async function GET(
  _request: Request,
  { params }: { readonly params: Promise<{ eventId: string }> },
): Promise<Response> {
  const { eventId } = await params;
  if ((await getSession()) === null || !ID.test(eventId))
    return new Response('Not found', { status: 404 });
  const res = await getEventsSource().calendar(eventId);
  if (!res.ok) return new Response('Not found', { status: 404 });
  return new Response(res.value.ics, {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': `attachment; filename="${res.value.filename}"`,
      'cache-control': 'no-store',
    },
  });
}
