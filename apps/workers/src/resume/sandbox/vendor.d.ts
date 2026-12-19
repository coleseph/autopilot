/** Type declarations for the extractor libraries (mammoth ships none; the pdf.js worker module has none). */
declare module 'mammoth' {
  interface Result {
    value: string;
    messages: { type: string; message: string }[];
  }
  const mammoth: {
    extractRawText(input: { buffer: Buffer }): Promise<Result>;
  };
  export default mammoth;
}

/** pdf.js's worker module; loaded in-process so pdf.js never imports a worker from disk or a URL. */
declare module 'pdfjs-dist/legacy/build/pdf.worker.mjs' {
  export const WorkerMessageHandler: unknown;
}
