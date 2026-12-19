/**
 * Receives one recorded answer from the practice screen (T-602 part 4b) and hands it to the API.
 * The browser sends raw audio here, to our own origin, so it never holds a signed storage URL and
 * the page CSP needs no storage origin. POST-only, same-origin only, and the visitor's own session
 * decides ownership, consent, the plan cap and the 180 second limit in the API.
 */
import { NextResponse } from 'next/server';
import { sameOrigin } from '../../../../../../lib/api-origin.js';
import { audioType } from '../../../../../../lib/practice-api.js';
import { getSession } from '../../../../../../lib/session.js';
import {
  MAX_ANSWER_SECONDS,
  MAX_AUDIO_BYTES,
  readLimited,
} from '../../../../../../lib/voice-recorder.js';
import { getPracticeSource } from '../../../../../../practice/source.js';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS = {
  signed_out: 401,
  step_up_required: 403,
  enroll_factor: 403,
  limit_reached: 429,
  invalid: 422,
  not_found: 404,
  unavailable: 502,
} as const;

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  ctx: { params: Promise<{ sessionId: string }> },
): Promise<NextResponse> {
  const fail = (status: number, reason: string) =>
    NextResponse.json({ ok: false, reason }, { status, headers: { 'cache-control': 'no-store' } });
  if (!sameOrigin(request)) return fail(403, 'forbidden');
  const session = await getSession();
  if (!session || session.linkPending) return fail(401, 'signed_out');
  const { sessionId } = await ctx.params;
  if (!ID.test(sessionId)) return fail(404, 'not_found');

  const contentType = audioType(request.headers.get('content-type') ?? '');
  const durationMs = Number(new URL(request.url).searchParams.get('durationMs'));
  if (
    contentType === null ||
    !Number.isInteger(durationMs) ||
    durationMs < 1 ||
    durationMs > MAX_ANSWER_SECONDS * 1000
  )
    return fail(422, 'invalid');
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_AUDIO_BYTES) return fail(413, 'invalid');
  const bytes = await readLimited(request.body, MAX_AUDIO_BYTES);
  if (bytes === null) return fail(413, 'invalid');
  if (bytes.byteLength === 0) return fail(422, 'invalid');

  const res = await getPracticeSource().answerVoice(sessionId, { bytes, contentType, durationMs });
  if (!res.ok) return fail(STATUS[res.reason], res.reason);
  return NextResponse.json(
    { ok: true, status: res.value.status },
    { headers: { 'cache-control': 'no-store' } },
  );
}
