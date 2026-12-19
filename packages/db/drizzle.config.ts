import { defineConfig } from 'drizzle-kit';

/** `drizzle-kit generate` only (offline). Migrations are applied by src/migrate.ts. */
export default defineConfig({
  dialect: 'postgresql',
  schema: process.env['DRIZZLE_SCHEMA'] ?? './src/schema/index.ts',
  out: process.env['DRIZZLE_OUT'] ?? './migrations',
  strict: true,
  verbose: true,
});
