/**
 * Render bounds (T-704 part 2, watchdog condition 5). Rendering is pure and synchronous, so the
 * bounds are checked on the input before any output is built (block count, text length), on the
 * output (pages, bytes), and against a wall-clock budget between stages. A breach is a typed
 * refusal, never a truncated document.
 */
export interface RenderLimits {
  readonly maxBlocks: number;
  readonly maxTextChars: number;
  readonly maxPages: number;
  readonly maxBytes: number;
  readonly timeoutMs: number;
}

export const DEFAULT_RENDER_LIMITS: RenderLimits = Object.freeze({
  maxBlocks: 400,
  maxTextChars: 40_000,
  maxPages: 4,
  maxBytes: 2 * 1024 * 1024,
  timeoutMs: 2_000,
});

export type RenderRefusal =
  'too_many_blocks' | 'too_much_text' | 'too_many_pages' | 'too_large' | 'timeout';

export class RenderRefusedError extends Error {
  constructor(readonly code: RenderRefusal) {
    super(`render refused: ${code}`);
    this.name = 'RenderRefusedError';
  }
}
