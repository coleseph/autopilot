import { ConnectorRegistry } from '../core/connector.js';
import { ashbyConnector } from './ashby.js';
import { greenhouseConnector } from './greenhouse.js';
import { leverConnector } from './lever.js';

export * from './ashby.js';
export { ConnectorError } from './common.js';
export * from './form-schema.js';
export * from './greenhouse.js';
export { htmlToText } from './html.js';
export * from './lever.js';

/** The registry the discovery worker uses for the three core ATSs. */
export function boardConnectors(): ConnectorRegistry {
  return new ConnectorRegistry([greenhouseConnector, leverConnector, ashbyConnector]);
}
