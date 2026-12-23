import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyAuditChain, type ChainObject } from './verify.ts';

const sha = (t: string): string => createHash('sha256').update(t).digest('hex');
const obj = (key: string, seq: number, prev: string | null, body = ''): ChainObject => ({
  key,
  text: `${JSON.stringify({ v: 1, seq, prev_sha256: prev })}\n${body}\n`,
});

describe('verifyAuditChain', () => {
  it('accepts a clean chain', () => {
    const a = obj('a', 1, null);
    const b = obj('b', 2, sha(a.text));
    const c = obj('c', 3, sha(b.text));
    expect(verifyAuditChain([c, a, b])).toEqual({
      ok: true,
      chain: ['a', 'b', 'c'],
      orphans: [],
      breaks: [],
    });
  });

  it('reports a missing object and a replaced one', () => {
    const a = obj('a', 1, null);
    const b = obj('b', 2, sha(a.text));
    const c = obj('c', 3, sha(b.text));
    expect(verifyAuditChain([a, c]).breaks[0]).toContain('seq 2 to 2 missing');
    const forged = obj('b', 2, sha(a.text), 'changed');
    const r = verifyAuditChain([a, forged, c]);
    expect(r.ok).toBe(false);
    expect(r.breaks.join()).toContain('seq 3: no object continues the chain');
  });

  it('treats a re-sent seq as an orphan, not a break', () => {
    // A crash after the PUT re-sent seq 2 with different rows (a user was deleted in between).
    const a = obj('a', 1, null);
    const b1 = obj('b-old', 2, sha(a.text), 'rows with user');
    const b2 = obj('b-new', 2, sha(a.text), 'rows after delete');
    const c = obj('c', 3, sha(b2.text));
    const r = verifyAuditChain([a, b1, b2, c]);
    expect(r).toEqual({ ok: true, chain: ['a', 'b-new', 'c'], orphans: ['b-old'], breaks: [] });
  });

  it('keeps a re-sent tail as one chain link and one orphan', () => {
    const a = obj('a', 1, null);
    const b1 = obj('b1', 2, sha(a.text), 'x');
    const b2 = obj('b2', 2, sha(a.text), 'y');
    const r = verifyAuditChain([a, b1, b2]);
    expect(r.ok).toBe(true);
    expect(r.chain).toHaveLength(2);
    expect(r.orphans).toHaveLength(1);
  });

  it('reports an unreadable header', () => {
    expect(verifyAuditChain([{ key: 'x', text: 'nope' }]).breaks).toEqual([
      'x: header is not readable',
    ]);
  });
});
