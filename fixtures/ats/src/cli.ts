import { startFixtureServer } from './server.js';

const port = Number(process.env['FIXTURE_PORT'] ?? 4010);
const server = await startFixtureServer({ port });
console.log(`ATS fixtures listening on ${server.url} (loopback only)`);
const stop = (): void => {
  void server.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
