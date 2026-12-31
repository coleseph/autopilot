/**
 * Reads the postings of a JSON list one at a time as the bytes arrive (T-825), so a board of
 * 40 MB is never held as one buffer, one string and one parsed tree at once. Only the bytes of
 * the posting being read are kept; the caller gets each posting's own JSON text.
 *
 * The list is either the whole body (`key` null: `[ {..}, {..} ]`) or the array under one key of
 * the top-level object (`{ "jobs": [ {..} ] }`). Everything else in the body is skipped without
 * being kept. The splitter only tracks strings and brackets; it does not check the JSON, so each
 * posting is checked by the `JSON.parse` of the one who receives it.
 */

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const LBRACE = 0x7b;
const RBRACE = 0x7d;
const LBRACK = 0x5b;
const RBRACK = 0x5d;
const COMMA = 0x2c;
const COLON = 0x3a;
const KEY_BYTES = 256;
/** One posting may be this long; a posting that never closes is refused here, not at the body cap. */
export const ITEM_MAX_BYTES = 4 * 1024 * 1024;

const isSpace = (b: number): boolean => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

/** The body ended before the list did, or had no such list. */
export class JsonListError extends Error {
  constructor() {
    super('the body did not hold the expected list');
    this.name = 'JsonListError';
  }
}

export class JsonItemSplitter {
  private depth = 0;
  private inString = false;
  private escaped = false;
  private keyBytes: number[] = [];
  private lastString = '';
  private currentKey: string | null = null;
  /** `seeking` until the list opens, `inside` while it is read, `done` once it has closed. */
  private phase: 'seeking' | 'inside' | 'done' = 'seeking';
  private listDepth = 0;
  private itemOpen = false;
  private itemStart = 0;
  private parts: Buffer[] = [];
  private held = 0;
  private chunk: Buffer = Buffer.alloc(0);

  constructor(
    private readonly key: string | null,
    private readonly onItem: (json: Buffer) => void,
  ) {}

  push(chunk: Buffer): void {
    this.chunk = chunk;
    this.itemStart = 0;
    for (let i = 0; i < chunk.length && this.phase !== 'done'; i++) this.byte(chunk[i] ?? 0, i);
    if (this.itemOpen) {
      const rest = chunk.subarray(this.itemStart);
      this.held += rest.length;
      if (this.held > ITEM_MAX_BYTES) throw new JsonListError();
      this.parts.push(rest);
    }
  }

  /** The body is over: the list must have closed. */
  finish(): void {
    if (this.phase !== 'done') throw new JsonListError();
  }

  private byte(b: number, i: number): void {
    if (this.inString) {
      this.stringByte(b);
      return;
    }
    if (b === QUOTE) this.openString(i);
    else if (b === LBRACE || b === LBRACK) this.open(b, i);
    else if (b === RBRACE || b === RBRACK) this.close(b, i);
    else if (b === COLON) this.colon();
    else if (b === COMMA) this.comma(i);
    else if (!isSpace(b)) this.startIfItem(i);
  }

  private atListLevel(): boolean {
    return this.phase === 'inside' && this.depth === this.listDepth;
  }

  private startIfItem(i: number): void {
    if (!this.atListLevel() || this.itemOpen) return;
    this.itemOpen = true;
    this.itemStart = i;
  }

  private openString(i: number): void {
    this.startIfItem(i);
    this.inString = true;
    this.keyBytes.length = 0;
  }

  private stringByte(b: number): void {
    if (this.escaped) {
      this.escaped = false;
    } else if (b === BACKSLASH) {
      this.escaped = true;
    } else if (b === QUOTE) {
      this.inString = false;
      this.lastString = Buffer.from(this.keyBytes).toString('utf8');
    } else if (this.phase === 'seeking' && this.depth === 1 && this.keyBytes.length < KEY_BYTES) {
      this.keyBytes.push(b);
    }
  }

  private colon(): void {
    if (this.phase === 'seeking' && this.depth === 1) this.currentKey = this.lastString;
  }

  private comma(i: number): void {
    if (this.phase === 'seeking' && this.depth === 1) this.currentKey = null;
    if (this.atListLevel() && this.itemOpen) this.endItem(i);
  }

  private opensList(b: number): boolean {
    if (this.phase !== 'seeking' || b !== LBRACK) return false;
    return this.key === null ? this.depth === 0 : this.depth === 1 && this.currentKey === this.key;
  }

  private open(b: number, i: number): void {
    if (this.opensList(b)) {
      this.depth += 1;
      this.phase = 'inside';
      this.listDepth = this.depth;
      return;
    }
    this.startIfItem(i);
    this.depth += 1;
  }

  private close(b: number, i: number): void {
    if (this.phase === 'inside' && this.depth === this.listDepth) {
      if (this.itemOpen) this.endItem(i);
      this.depth -= 1;
      this.phase = b === RBRACK ? 'done' : this.phase;
      return;
    }
    this.depth = Math.max(0, this.depth - 1);
    if (this.atListLevel() && this.itemOpen) this.endItem(i + 1);
  }

  private endItem(end: number): void {
    this.parts.push(this.chunk.subarray(this.itemStart, end));
    const json =
      this.parts.length === 1 ? (this.parts[0] ?? Buffer.alloc(0)) : Buffer.concat(this.parts);
    this.parts = [];
    this.held = 0;
    this.itemOpen = false;
    this.onItem(json);
  }
}
