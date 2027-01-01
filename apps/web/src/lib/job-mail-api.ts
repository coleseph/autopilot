/** Server-side calls for employers' replies (T-1015); the calls live in `@autopilot/app-client/job-mail`. */
import * as api from '@autopilot/app-client/job-mail';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadJobMail(deps: SupportApiDeps): Promise<Outcome<readonly api.JobMailItem[]>> {
  return api.loadJobMail((fn) => call(deps, fn));
}

export function openJobMail(deps: SupportApiDeps, id: string): Promise<Outcome<api.JobMailText>> {
  return api.openJobMail((fn) => call(deps, fn), id);
}

export function correctJobMail(
  deps: SupportApiDeps,
  id: string,
  category: api.JobMailCorrection,
): Promise<
  Outcome<Awaited<ReturnType<typeof api.correctJobMail>> extends Outcome<infer T> ? T : never>
> {
  return api.correctJobMail((fn) => call(deps, fn), id, category);
}

export function loadReplyAddress(deps: SupportApiDeps): Promise<Outcome<api.ReplyAddress>> {
  return api.loadReplyAddress((fn) => call(deps, fn));
}

export function chooseReplyAddress(
  deps: SupportApiDeps,
  choice: api.ReplyAddress['choice'],
): Promise<Outcome<api.ReplyAddress>> {
  return api.chooseReplyAddress((fn) => call(deps, fn), choice);
}

export function loadFilterFile(deps: SupportApiDeps) {
  return api.loadFilterFile((fn) => call(deps, fn));
}
