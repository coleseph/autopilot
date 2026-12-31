'use server';

import { cookies } from 'next/headers';
import { serverDeps } from '../../../lib/server-api.js';
import {
  deleteStart,
  START_COOKIE,
  parseSetCookie,
  postMessage,
  putFacts,
  type StartResult,
} from '../../../lib/start-api.js';
import { chatState, failedState, readPost, type ChatState } from '../../../lib/start-chat.js';

/** Passes the cookies that the API set to the browser. Only the visitor's own start cookie is set. */
async function relay(lines: readonly string[]): Promise<void> {
  const jar = await cookies();
  for (const line of lines) {
    const c = parseSetCookie(line);
    if (c === null || c.name !== START_COOKIE) continue;
    const gone = c.value === '' || c.maxAge === 0;
    jar.set(c.name, c.value, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
      ...(gone ? { maxAge: 0 } : c.maxAge === undefined ? {} : { maxAge: c.maxAge }),
    });
  }
}

/**
 * One turn of the chat. It is a form action, so it works without scripts: the page is then rendered
 * again with the answer. With scripts the same action returns the new state and the page keeps the turns.
 */
export async function startAction(prev: ChatState, form: FormData): Promise<ChatState> {
  const request = readPost(form);
  if (request === null) return prev;
  const deps = await serverDeps();
  let result: StartResult;
  if (request.kind === 'clear') result = await deleteStart(deps);
  else if (request.kind === 'facts') result = await putFacts(deps, request.body);
  else result = await postMessage(deps, request.body);
  await relay(result.setCookies);
  if (!result.outcome.ok) {
    return failedState(prev, result.outcome.reason === 'limit_reached' ? 'busy' : 'unavailable');
  }
  const said = request.kind === 'message' ? request.body.text : undefined;
  const previous = request.kind === 'clear' ? [] : prev.turns;
  return chatState({
    answer: result.outcome.value,
    previous,
    ...(said === undefined ? {} : { said }),
  });
}
