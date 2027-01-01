/**
 * Server-side calls for events (T-837). The calls live in `@autopilot/app-client/events`; web
 * supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/events';
import type { EventSlotView, EventView } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadEvents(deps: SupportApiDeps): Promise<Outcome<readonly EventView[]>> {
  return api.loadEvents((fn) => call(deps, fn));
}

export function loadEvent(deps: SupportApiDeps, eventId: string): Promise<Outcome<EventView>> {
  return api.loadEvent((fn) => call(deps, fn), eventId);
}

export function registerForEvent(
  deps: SupportApiDeps,
  eventId: string,
): Promise<Outcome<EventView>> {
  return api.registerForEvent((fn) => call(deps, fn), eventId);
}

export function cancelEventRegistration(
  deps: SupportApiDeps,
  eventId: string,
): Promise<Outcome<true>> {
  return api.cancelEventRegistration((fn) => call(deps, fn), eventId);
}

export function loadEventCalendar(
  deps: SupportApiDeps,
  eventId: string,
): Promise<Outcome<{ filename: string; ics: string; googleUrl: string }>> {
  return api.loadEventCalendar((fn) => call(deps, fn), eventId);
}

export function loadEventSlots(
  deps: SupportApiDeps,
  eventId: string,
): Promise<Outcome<readonly EventSlotView[]>> {
  return api.loadEventSlots((fn) => call(deps, fn), eventId);
}

export function changeEventSlot(
  deps: SupportApiDeps,
  eventId: string,
  intent: api.SlotIntent,
  id: string,
): Promise<Outcome<boolean>> {
  return api.changeSlot((fn) => call(deps, fn), eventId, intent, id);
}
