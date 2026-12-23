import type { ApplicationState, ExtensionOutcome } from '@autopilot/contracts';
import type { AtsAdapter, FillPlan, JsonFetcher } from '@autopilot/ats-core';
import type { KeyProvider } from '../answers/types';
import type { DocumentsService } from '../applications/documents-types';

/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

export interface FillSessionResult {
  readonly applicationId: string;
  readonly ats: 'greenhouse' | 'lever' | 'ashby';
  readonly lane: 'auto' | 'one_tap' | 'manual' | null;
  readonly state: ApplicationState;
  readonly plan: FillPlan;
}

export interface OutcomeInput {
  readonly outcome: ExtensionOutcome;
  readonly filled: number;
  readonly needsYou: number;
  readonly issues: number;
}

/** The extension's API seam (T-408 §6); tests inject a fake. */
export interface ExtensionService {
  /** Resolves the page URL to the user's own application and builds its FillPlan. Opens its own transactions. */
  fillSession(userId: string, url: string, embeddedIn?: string): Promise<FillSessionResult>;
  /** Records what the extension saw on the page; `submitted` applies mark_submitted_manually. Opens its own transaction. */
  outcome(
    userId: string,
    applicationId: string,
    input: OutcomeInput,
  ): Promise<{ state: ApplicationState; changed: boolean }>;
  ownsApplication(tx: UserTx, userId: string, applicationId: string): Promise<boolean>;
  /** Undoes an extension-observed submit (409 when the window has closed). */
  undoObservedSubmit(
    tx: UserTx,
    userId: string,
    applicationId: string,
  ): Promise<{ state: ApplicationState }>;
  /**
   * A download URL for a resume the application's ready answers attach (T-408 §18): 404 for any
   * other file, 409 outside the fillable states. Opens its own transaction; presigns outside it.
   */
  resumeFile(userId: string, applicationId: string, fileId: string): Promise<ResumeFileResult>;
  /**
   * The tailored resume a plan attaches inline (T-704 §8): 404 unless `fileId` is this application's
   * rendered resume, 409 unless approved with a current approval, 409 `file` unless it is what the
   * current render records. Audited as `artifact.downloaded` and `extension.file_read`.
   */
  resumeArtifact(userId: string, applicationId: string, fileId: string): Promise<InlineResume>;
  saveJob(
    tx: UserTx,
    userId: string,
    url: string,
    title: string,
  ): Promise<{ id: string; created: boolean }>;
}

export interface InlineResume {
  readonly name: string;
  readonly mimeType: string;
  readonly sha256: string;
  readonly size: number;
  readonly contentBase64: string;
}

export interface ResumeFileResult {
  readonly url: string;
  readonly expiresInSeconds: number;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
}

/** The files service's presigner (FilesService.downloadUrl): clean, non-DEK files of the owner only. */
export interface ResumeDownloads {
  downloadUrl(
    userId: string,
    fileId: string,
    opts: { readonly ttlSeconds: number },
  ): Promise<{ url: string; expiresInSeconds: number }>;
}

export interface ExtensionServiceOptions {
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
  readonly keys: KeyProvider;
  /** Adapters whose pages the extension may fill (detect + fetchSchema). */
  readonly adapters: readonly Pick<AtsAdapter, 'ats' | 'detect' | 'fetchSchema'>[];
  /**
   * HTTP for a live schema read when none is stored. Leave unset to require a stored schema.
   * It must go through the route guard (fixture hosts outside prod; never a submit).
   */
  readonly http?: JsonFetcher;
  /**
   * Renders and records the tailored resume (T-704 §8). An approved application with a tailored
   * resume attaches it instead of the upload, served inline by `resumeArtifact`.
   */
  readonly documents: Pick<DocumentsService, 'ensureResume'>;
  /** Presigns resume downloads for the extension. Unset: resume transfer is refused (409). */
  readonly files?: ResumeDownloads;
  /** Accept loopback fixture URLs (T-007). Only outside prod. */
  readonly allowFixtureHosts: boolean;
}
