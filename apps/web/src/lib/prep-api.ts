/**
 * Server-side calls for the interview prep pack (T-601). The calls live in
 * `@autopilot/app-client/interviews`; web supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/interviews';
import type { PrepPack, PrepStory } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { StoryEditBody } from '@autopilot/app-client/interviews';

export function loadPrepPack(deps: SupportApiDeps, itemId: string): Promise<Outcome<PrepPack>> {
  return api.loadPrepPack((fn) => call(deps, fn), itemId);
}

export function regeneratePrepPack(
  deps: SupportApiDeps,
  itemId: string,
  stage: PrepPack['stage'],
): Promise<Outcome<api.RegenerateResult>> {
  return api.regeneratePrepPack((fn) => call(deps, fn), itemId, stage);
}

export function editStory(
  deps: SupportApiDeps,
  storyId: string,
  body: api.StoryEditBody,
): Promise<Outcome<PrepStory>> {
  return api.editStory((fn) => call(deps, fn), storyId, body);
}

export function hideStory(deps: SupportApiDeps, storyId: string): Promise<Outcome<true>> {
  return api.hideStory((fn) => call(deps, fn), storyId);
}
