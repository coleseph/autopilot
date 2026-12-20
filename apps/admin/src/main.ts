/** Admin process entry (T-702): `node apps/admin/dist/main.js`. */
import { pathToFileURL } from 'node:url';
import { start } from './server.js';

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((err: unknown) => {
    // Print the error class only: a config or SDK message could name a value.
    process.stderr.write(
      `autopilot-admin: startup failed (${err instanceof Error ? err.name : 'unknown'})\n`,
    );
    process.exit(1);
  });
}
