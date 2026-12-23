/**
 * The side panel's ready list (T-732 §5, part 3). The background reads `applications.ready` with
 * the extension token and hands the panel titles, company names and whether each job can be
 * opened here. It never hands the panel a URL: "Open job" sends only the application id, the
 * background reads the list again and opens the API's `applyUrl` in a new tab only when
 * `adapterForUrl` accepts it for this build. Nothing here fills or submits; the existing fill flow
 * runs on the opened page and the user clicks submit.
 */
import { applicationsReady } from '@autopilot/contracts';
import { adapterForUrl, type BuildTarget } from '../hosts.js';
import { ExtensionOutdatedError, type AuthedApi } from './api.js';
import { NotPairedError } from './tokens.js';

/** Panel text is capped; the panel writes it with textContent only. */
const TEXT_CAP = 200;

export type ReadyError = 'not_paired' | 'outdated' | 'failed';

export interface ReadyRow {
  readonly applicationId: string;
  readonly title: string;
  readonly company: string;
  /** True when this build may open the job's page (a supported ATS host for this target). */
  readonly openable: boolean;
}

export type ReadyReply = { readonly items: readonly ReadyRow[] } | { readonly error: ReadyError };
export type OpenReply =
  | { readonly opened: true }
  | { readonly opened: false; readonly error: ReadyError | 'not_ready' | 'unsupported' };

export interface ReadyDeps {
  readonly api: AuthedApi;
  readonly target: BuildTarget;
  /** Opens a new tab; `chrome.tabs.create` needs no `tabs` permission. */
  openTab(url: string): Promise<void>;
}

export interface ReadyController {
  list(): Promise<ReadyReply>;
  open(applicationId: string): Promise<OpenReply>;
}

const errorOf = (err: unknown): ReadyError =>
  err instanceof NotPairedError
    ? 'not_paired'
    : err instanceof ExtensionOutdatedError
      ? 'outdated'
      : 'failed';

/** The URL this build may open for one item, or null. */
function openableUrl(applyUrl: string | null, target: BuildTarget): string | null {
  return applyUrl !== null && adapterForUrl(applyUrl, target) !== null ? applyUrl : null;
}

export function createReadyController(deps: ReadyDeps): ReadyController {
  const fetchItems = async () => (await deps.api.call(applicationsReady)).items;
  return {
    async list() {
      try {
        const items = await fetchItems();
        return {
          items: items.map((i) => ({
            applicationId: i.applicationId,
            title: i.title.slice(0, TEXT_CAP),
            company: i.company.slice(0, TEXT_CAP),
            openable: openableUrl(i.applyUrl, deps.target) !== null,
          })),
        };
      } catch (err) {
        return { error: errorOf(err) };
      }
    },
    async open(applicationId) {
      let items;
      try {
        items = await fetchItems();
      } catch (err) {
        return { opened: false, error: errorOf(err) };
      }
      const item = items.find((i) => i.applicationId === applicationId);
      if (item === undefined) return { opened: false, error: 'not_ready' };
      const url = openableUrl(item.applyUrl, deps.target);
      if (url === null) return { opened: false, error: 'unsupported' };
      try {
        await deps.openTab(url);
      } catch {
        return { opened: false, error: 'failed' };
      }
      return { opened: true };
    },
  };
}
