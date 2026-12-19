/** Minimal structured sink for guard decisions; T-105's logger satisfies it. */
export interface GuardLogger {
  warn(event: string, fields: Readonly<Record<string, unknown>>): void;
  info(event: string, fields: Readonly<Record<string, unknown>>): void;
}

/** JSON lines on stderr until the observability package (T-105) lands. */
export const consoleGuardLogger: GuardLogger = {
  warn: (event, fields) => {
    console.warn(JSON.stringify({ level: 'warn', event, ...fields }));
  },
  info: (event, fields) => {
    console.info(JSON.stringify({ level: 'info', event, ...fields }));
  },
};
