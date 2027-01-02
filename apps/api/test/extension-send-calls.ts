/** T-957: what a paired browser says to the API, one function per step. */
import type { ExtensionPageFacts } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';

export const JOB_URL = 'https://boards.greenhouse.io/acme/jobs/123';
const PAGE: ExtensionPageFacts = {
  url: JOB_URL,
  checkClass: 'none',
  signedIn: false,
  issueKinds: [],
};

export interface Attempt {
  readonly token: string;
  readonly attemptId: string;
  readonly applicationId: string;
}

/** The calls of `userId`'s browser; `pairing` is the one that speaks when a test names none. */
export function browserCalls(app: () => FastifyInstance, userId: string, pairing: string) {
  const call = (step: string, body?: object, who: { user?: string; pid?: string } = {}) =>
    app().inject({
      method: 'POST',
      url: `/v1/extension/send/${step}`,
      headers: { 'x-test-user': who.user ?? userId, 'x-test-pid': who.pid ?? pairing },
      ...(body === undefined ? {} : { payload: body }),
    });
  const next = async (pid = pairing) =>
    (await call('next', undefined, { pid })).json<{ attempt?: Attempt; idle?: string }>();
  return {
    next,
    claim: async (): Promise<Attempt> => {
      const { attempt } = await next();
      if (attempt === undefined) throw new Error('nothing was handed out');
      return attempt;
    },
    permit: async (a: Attempt, page: Partial<ExtensionPageFacts> = {}) =>
      (await call('permit', { token: a.token, page: { ...PAGE, ...page } })).json<{
        permit?: string;
        refused?: string;
        env?: string;
      }>(),
    redeem: (a: Attempt, p: string, page: Partial<ExtensionPageFacts> = {}, who = {}) =>
      call('redeem', { token: a.token, permit: p, page: { ...PAGE, ...page } }, who),
    report: async (a: Attempt, outcome: string) =>
      (await call('result', { token: a.token, outcome })).statusCode,
  };
}
