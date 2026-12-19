/**
 * Process-level crash handling (T-710, audit F-10). A Node process that hits an unhandled rejection
 * or an uncaught exception is in an unknown state, so the right response is to say what happened,
 * finish what is in flight for a bounded time, and exit non-zero so the orchestrator replaces it.
 * Nothing here swallows the error.
 */
export type FatalKind = 'unhandledRejection' | 'uncaughtException';

export interface CrashHandlerOptions {
  /** Reports the fatal error (the caller's logger redacts); `errorClass` is its constructor name. */
  readonly report: (info: { kind: FatalKind; errorClass: string; error: unknown }) => void;
  /** Finishes in-flight work (close the server, stop the engine). Bounded by `ceilingMs`. */
  readonly drain?: () => Promise<void>;
  /** Upper bound on `drain`, in ms. */
  readonly ceilingMs?: number;
  readonly exit?: (code: number) => void;
  /** The process to attach to; tests pass an EventEmitter. */
  readonly proc?: Pick<NodeJS.Process, 'on' | 'off'>;
}

export function errorClassOf(error: unknown): string {
  if (error instanceof Error) return error.constructor.name;
  return error === null ? 'null' : typeof error;
}

/** Installs both handlers; returns a function that removes them (tests). */
export function installCrashHandlers(opts: CrashHandlerOptions): () => void {
  const proc = opts.proc ?? process;
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const ceilingMs = opts.ceilingMs ?? 10_000;
  let crashing = false;

  const fatal = (kind: FatalKind) => (error: unknown) => {
    if (crashing) return; // a second failure while draining changes nothing
    crashing = true;
    try {
      opts.report({ kind, errorClass: errorClassOf(error), error });
    } catch {
      // Reporting must never stop the exit.
    }
    const ceiling = new Promise<void>((resolve) => {
      setTimeout(resolve, ceilingMs).unref();
    });
    const drained = (opts.drain?.() ?? Promise.resolve()).catch(() => undefined);
    void Promise.race([drained, ceiling])
      .then(() => {
        exit(1);
      })
      .catch(() => {
        exit(1);
      });
  };

  const onRejection = fatal('unhandledRejection');
  const onException = fatal('uncaughtException');
  proc.on('unhandledRejection', onRejection);
  proc.on('uncaughtException', onException);
  return () => {
    proc.off('unhandledRejection', onRejection);
    proc.off('uncaughtException', onException);
  };
}
