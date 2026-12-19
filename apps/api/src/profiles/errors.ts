import { AppError } from '@autopilot/contracts';

/** Postgres error code from a driver or drizzle-wrapped error, if any. */
export function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = e.code ?? e.cause?.code;
  return typeof code === 'string' ? code : undefined;
}

/** Maps constraint violations to API errors; everything else is rethrown (becomes 500, never leaks SQL). */
export function mapDbError(err: unknown): never {
  switch (pgCode(err)) {
    case '23505':
      throw new AppError('conflict', 'A profile with that name or default already exists');
    case '23503':
      throw new AppError('invalid_request', 'A referenced record does not exist', [
        { path: 'body', code: 'invalid_reference' },
      ]);
    case '23514':
      throw new AppError('invalid_request', 'A value is outside its allowed range', [
        { path: 'body', code: 'out_of_range' },
      ]);
    default:
      throw err;
  }
}
