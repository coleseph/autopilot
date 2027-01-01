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
export * from './workable.js';

/** The six supported ATS connectors. */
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
