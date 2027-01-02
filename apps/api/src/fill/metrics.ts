import { defineCounter } from '@autopilot/observability';

/**
 * T-1014: a board whose form refused our address, or one with a tag, for the first time. Three
 * boards in a day that refuse our mail domain are alarmed: it may be on a list somewhere.
 */
export const mailAddressRefused = defineCounter({
  name: 'mail.address_refused',
  description: 'Boards seen for the first time to refuse an address for replies, by way',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['application', 'forwarding'],
});
