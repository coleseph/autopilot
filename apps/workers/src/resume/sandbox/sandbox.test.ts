/**
 * T-203 sandbox tests (AC 3, S1, TM-FIL-01): the extractor child has no network, no credentials,
 * no file writes, a time limit and size limits; DOCX parts with a DTD or entities are rejected
 * before parsing (no XXE); PDFs are read without fonts, fetches or code generation.
 */
import { createServer, type Server } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSandbox } from './build.js';
import { runLocalSandbox, runSandboxRaw } from './run-local.js';
import { documentXml, makeDocx, makePdf, makeZip, RESUME_LINES } from './__tests__/fixtures.js';

describe('resume extraction sandbox', () => {
  let dir = '';
  let bundle = '';
  let probe = '';
  let server: Server;
  let port = 0;
  let connections = 0;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'sandbox-build-'));
    bundle = await buildSandbox(join(dir, 'child'));
    probe = await buildSandbox(
      join(dir, 'probe'),
      join(import.meta.dirname, '__tests__/probe-child.ts'),
    );
    server = createServer((s) => {
      connections += 1;
      s.destroy();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    port = typeof addr === 'object' && addr !== null ? addr.port : 0;
  }, 60_000);

  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (bytes: Buffer, kind: 'pdf' | 'docx') => runLocalSandbox(bytes, kind, { bundle });

  it('extracts PDF text line by line', async () => {
    const out = await run(
      makePdf([RESUME_LINES, ['Page two: Education, State University, 2016']]),
      'pdf',
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.pages).toBe(2);
    expect(out.text.split('\n').slice(0, 3)).toEqual(RESUME_LINES.slice(0, 3));
    expect(out.text).toContain('Education, State University');
  });

  it('extracts DOCX paragraphs', async () => {
    const out = await run(makeDocx(RESUME_LINES), 'docx');
    expect(out).toMatchObject({ ok: true, pages: 0 });
    if (out.ok) expect(out.text).toContain('Cut p95 latency by 40% across 12 services');
  });

  it('maps bad PDFs to their codes without crashing', async () => {
    expect(await run(makePdf([RESUME_LINES], { encrypt: true }), 'pdf')).toEqual({
      ok: false,
      error: 'encrypted_pdf',
    });
    expect(await run(makePdf([[]]), 'pdf')).toEqual({ ok: false, error: 'scanned_pdf_no_text' });
    expect(await run(Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> garbage'), 'pdf')).toEqual(
      {
        ok: false,
        error: 'extraction_failed',
      },
    );
  });

  it('reads at most 10 pages', async () => {
    const pages = Array.from({ length: 14 }, (_, i) => [
      ...RESUME_LINES,
      `Page marker ${String(i + 1)}`,
    ]);
    const out = await run(makePdf(pages), 'pdf');
    expect(out.ok && out.pages).toBe(10);
    expect(out.ok && out.text.includes('Page marker 11')).toBe(false);
  });

  it('rejects inputs over 4 MiB and empty inputs', async () => {
    expect(await run(Buffer.alloc(4 * 1024 * 1024 + 1, 0x20), 'pdf')).toEqual({
      ok: false,
      error: 'unsupported_file',
    });
    expect(await run(Buffer.alloc(0), 'docx')).toEqual({ ok: false, error: 'unsupported_file' });
  });

  it('rejects XXE before parsing and never touches the target (S1)', async () => {
    const before = connections;
    const external = `<!DOCTYPE w:document [<!ENTITY x SYSTEM "http://127.0.0.1:${String(port)}/x"><!ENTITY p SYSTEM "file:///etc/passwd">]>`;
    const doc = documentXml(['&x; &p;'], external);
    expect(await run(makeDocx([], [], doc), 'docx')).toEqual({
      ok: false,
      error: 'xml_entity_rejected',
    });
    const lol = '<!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;">]>';
    expect(
      await run(
        makeDocx(RESUME_LINES, [
          { name: 'word/styles.xml', data: `<?xml version="1.0"?>${lol}<w:styles/>` },
        ]),
        'docx',
      ),
    ).toEqual({ ok: false, error: 'xml_entity_rejected' });
    expect(connections).toBe(before);
  });

  it('rejects zip bombs and archives over the entry cap', async () => {
    const bomb = makeDocx(RESUME_LINES, [
      { name: 'word/bomb.xml', data: Buffer.alloc(30 * 1024 * 1024, 0x61), declaredSize: 10 },
    ]);
    expect(await run(bomb, 'docx')).toEqual({ ok: false, error: 'extraction_failed' });
    const many = makeZip(
      Array.from({ length: 501 }, (_, i) => ({ name: `f${String(i)}.txt`, data: 'x' })),
    );
    expect(await run(many, 'docx')).toEqual({ ok: false, error: 'extraction_failed' });
    expect(await run(makeZip([{ name: 'a.txt', data: 'not a docx' }]), 'docx')).toEqual({
      ok: false,
      error: 'unsupported_file',
    });
  });

  it('has no network, no credentials, no file writes and no subprocesses (AC 3)', async () => {
    const before = connections;
    const { stdout } = await runSandboxRaw(probe, Buffer.from(`${String(port)} net`), 20_000);
    const report = JSON.parse(stdout) as Record<string, unknown>;
    const { env, ...outcomes } = report;
    expect(env).toEqual([]);
    for (const [k, v] of Object.entries(outcomes)) expect(v, k).toBe('blocked');
    expect(connections).toBe(before);
  });

  it('kills a run past the wall-clock limit', async () => {
    const started = Date.now();
    const { timedOut } = await runSandboxRaw(probe, Buffer.from(`${String(port)} spin`), 1_000);
    expect(timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
