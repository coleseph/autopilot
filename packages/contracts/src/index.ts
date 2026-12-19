export * from './common';
export * from './errors';
export * from './route';
export * from './client-runtime';
export * from './routes/index';
export * from './routes/health';
export * from './routes/files';
export * from './routes/openapi';
export * from './routes/profiles';
export * from './routes/voice';
export * from './routes/preferences';
export { SENSITIVE_FIELD_NAMES } from './generated/sensitive-fields';

import { routes } from './routes/index';
export const routeTable = Object.values(routes);
export { default as openApiDocument } from './openapi.json';
export { createClient, type Client } from './client/index';
export * from './audit';
export * from './applications';
