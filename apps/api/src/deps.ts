import type { Audience } from '@autopilot/contracts';
import type { Config } from './config';
import type { FilesRepo } from './files/ports';
import type { FilesService } from './files/service';
import type { ProfilesService } from './profiles/types';
import type { PreferencesService } from './preferences/types';
import type { VoiceService } from './voice/types';

export interface Principal {
  userId: string;
  audience: Audience;
  /** Double-submit CSRF token for web sessions (T-103). */
  csrfToken?: string;
  /** Seconds since epoch of the last strong authentication, for step-up (T-103). */
  authTime?: number;
}

/** T-103 supplies the real resolver (WorkOS session cookie or extension token). T-108 ships a test resolver. */
export interface PrincipalResolver {
  resolve(headers: Record<string, string | string[] | undefined>): Promise<Principal | null>;
}

/** Transaction handle; T-102 replaces this with the RLS-scoped `withUserTx` handle. */
export type UserTx = object;

export interface Database {
  /** Runs fn in a transaction scoped to one user (RLS). */
  withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T>;
  /** `select 1`; rejects when the database is unreachable. */
  ping(): Promise<void>;
}

/** T-105 supplies the redacting logger. Never pass S2/S3 values. */
export interface Logger {
  error(obj: Record<string, unknown>, msg: string): void;
  info(obj: Record<string, unknown>, msg: string): void;
}

export interface AppDeps {
  files: FilesService;
  /** Ownership lookups for file routes (RLS-scoped, own short transaction). */
  filesRepo: FilesRepo;
  config: Config;
  principals: PrincipalResolver;
  db: Database;
  logger: Logger;
  profiles: ProfilesService;
  voice: VoiceService;
  preferences: PreferencesService;
}
