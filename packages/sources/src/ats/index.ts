import { ConnectorRegistry, type SourceConnector } from '../core/connector.js';
import { ashbyConnector } from './ashby.js';
import { greenhouseConnector } from './greenhouse.js';
import { leverConnector } from './lever.js';
import { recruiteeConnector } from './recruitee.js';
import { smartrecruitersConnector } from './smartrecruiters.js';
import { workableConnector } from './workable.js';

export * from './ashby.js';
export { ConnectorError } from './common.js';
export * from './form-schema.js';
export * from './greenhouse.js';
export { htmlToText } from './html.js';
export * from './lever.js';
export * from './reading-notes.js';
export * from './recruitee.js';
export * from './smartrecruiters.js';
export * from './teamtailor.js';
export * from './workable.js';

/**
 * The six supported ATS connectors. A further system's reader (T-973, `teamtailor.ts`) joins this
 * list in its own part, with its alarm, crawl lane host and rehearsal world.
 */
export const BOARD_CONNECTORS: readonly SourceConnector[] = [
  greenhouseConnector,
  leverConnector,
  ashbyConnector,
  smartrecruitersConnector,
  recruiteeConnector,
  workableConnector,
];

/** The registry of the six supported ATSs. */
export function boardConnectors(): ConnectorRegistry {
  return new ConnectorRegistry(BOARD_CONNECTORS);
}
