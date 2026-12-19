/** pdf.js's worker module has no types; it is loaded in-process so pdf.js never imports a worker from disk or a URL. */
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
