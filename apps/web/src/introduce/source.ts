/**
 * Where the introduction screens get and change their data (T-846). Production calls the API with
 * the visitor's own cookies. Browser tests register a fixture source (e2e-sources.ts). When the API
 * cannot be reached the page shows an error state, never invented data.
 */
import type { IntroAnswersView, IntroRequestView, IntroVersionView } from '@autopilot/contracts';
import {
  deleteIntroAnswer,
  dismissIntroRequest,
  editIntroAnswer,
  loadIntroAnswers,
  requestIntroAnswer,
} from '../lib/introduce-api.js';
import type { Outcome } from '../lib/support-api.js';
import { serverDeps } from '../lib/server-api.js';

interface IntroRequestInput {
  readonly kind: IntroRequestView['kind'];
  readonly profileKey: string;
  readonly ownWords: readonly string[];
}

export interface IntroduceSource {
  list(): Promise<Outcome<IntroAnswersView>>;
  request(input: IntroRequestInput): Promise<Outcome<IntroRequestView>>;
  edit(versionId: string, text: string): Promise<Outcome<IntroVersionView>>;
  remove(versionId: string): Promise<Outcome<true>>;
  /** Removes a finished request from the list. */
  dismiss(requestId: string): Promise<Outcome<true>>;
}

const KEY = Symbol.for('autopilot.web.introduceSource');
type Holder = { [KEY]?: IntroduceSource };

export function registerIntroduceSource(source: IntroduceSource): void {
  (globalThis as Holder)[KEY] = source;
}

const apiSource: IntroduceSource = {
  list: async () => loadIntroAnswers(await serverDeps()),
  request: async (input) => requestIntroAnswer(await serverDeps(), input),
  edit: async (id, text) => editIntroAnswer(await serverDeps(), id, text),
  remove: async (id) => deleteIntroAnswer(await serverDeps(), id),
  dismiss: async (id) => dismissIntroRequest(await serverDeps(), id),
};

export function getIntroduceSource(): IntroduceSource {
  return (globalThis as Holder)[KEY] ?? apiSource;
}
