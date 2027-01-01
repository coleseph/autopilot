import type { StartAnswer, StartFactsInput } from '@autopilot/contracts';
import type { GuestCaller } from '../routing/guest';

/** The visitor's cookie, as the handler gives it. */
export interface StartCookie {
  send(token: string): void;
  clear(): void;
}

export interface StartService {
  get(caller: GuestCaller, cookie: StartCookie): Promise<StartAnswer>;
  change(caller: GuestCaller, cookie: StartCookie, input: StartFactsInput): Promise<StartAnswer>;
  clear(caller: GuestCaller, cookie: StartCookie): Promise<StartAnswer>;
}
