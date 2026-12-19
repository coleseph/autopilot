export const APPROVAL_WINDOW_MS: number;
export const MAX_SESSION_MINUTES: number;
export const MIN_SESSION_MINUTES: number;
export const RETENTION_SECONDS: number;
export const REVIEW_DEADLINE_MS: number;
export const CONSOLE_OPS: readonly string[];
export const REVIEW_OPS: readonly string[];
export type BrokerResult = { ok: true; value: unknown } | { ok: false; reason: string };
export interface BrokerItem {
  id: string;
  incidentId: string;
  environment: string;
  durationMinutes: number;
  requesterId: string;
  requesterEmail: string;
  status: 'pending' | 'approved' | 'issued';
  createdAt: number;
  expiresAt?: number;
  approverId?: string;
  approvedAt?: number;
  issuedAt?: number;
  reviewedAt?: number;
}
export interface BrokerStore {
  get(id: string): Promise<BrokerItem | null>;
  create(item: BrokerItem): Promise<boolean>;
  list(): Promise<BrokerItem[]>;
  approve(id: string, approverId: string, now: number, notBefore: number): Promise<boolean>;
  markIssued(id: string, requesterId: string, now: number, notBefore: number): Promise<boolean>;
  /** Issued sessions without a review mark (a filtered scan). */
  listUnreviewed(): Promise<BrokerItem[]>;
  /** Sets reviewedAt and the expiry; false when already reviewed or not issued. */
  markReviewed(id: string, now: number, expiresAt: number): Promise<boolean>;
}
export interface BrokerDeps {
  store: BrokerStore;
  assumeRole(input: {
    roleArn: string;
    sessionName: string;
    sourceIdentity: string;
    seconds: number;
    tags: Record<string, string>;
  }): Promise<{
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expiration: number;
  }>;
  /** Operations this function serves; default CONSOLE_OPS. */
  ops?: readonly string[];
  now?: () => number;
  log?: (line: Record<string, unknown>) => void;
  roleArn: string;
  environment: 'staging' | 'prod';
  region: string;
}
export function createBroker(deps: BrokerDeps): (event: unknown) => Promise<BrokerResult>;
