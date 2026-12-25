import { describe, expect, it } from 'vitest';
import {
  DATA_FAILURE_TEXT,
  DELETE_CONFIRM_WORD,
  EXPORT_STATUS_TEXT,
  canDownload,
  canRequestExport,
  deletionSentence,
  isDeleteConfirmed,
  isExportDownloadUrl,
  isScheduled,
} from './view.js';

const exp = (status: 'queued' | 'running' | 'ready' | 'failed' | 'expired') => ({
  exportId: '0190f000-0000-7000-8000-0000000000d1',
  status,
  requestedAt: '2026-12-19T00:00:00.000Z',
  expiresAt: status === 'ready' ? '2026-12-22T00:00:00.000Z' : null,
});
const del = (status: 'none' | 'scheduled' | 'running' | 'completed' | 'failed' | 'cancelled') => ({
  status,
  requestedAt: status === 'none' ? null : '2026-12-19T00:00:00.000Z',
  scheduledFor: status === 'scheduled' ? '2026-12-26T00:00:00.000Z' : null,
});

describe('data view', () => {
  it('lets a new export be requested unless one is queued or running', () => {
    expect(canRequestExport(null)).toBe(true);
    expect(canRequestExport(exp('ready'))).toBe(true);
    expect(canRequestExport(exp('failed'))).toBe(true);
    expect(canRequestExport(exp('queued'))).toBe(false);
    expect(canRequestExport(exp('running'))).toBe(false);
  });

  it('offers a download only for a ready export', () => {
    expect(canDownload(exp('ready'))).toBe(true);
    expect(canDownload(exp('expired'))).toBe(false);
    expect(canDownload(null)).toBe(false);
  });

  it('shows the scheduled date and a cancel only while scheduled (AC 3)', () => {
    expect(isScheduled(del('scheduled'))).toBe(true);
    expect(isScheduled(del('running'))).toBe(false);
    expect(deletionSentence(del('scheduled'))).toContain('Sat, 26 Dec 2026');
    expect(deletionSentence(del('scheduled'))).toContain('cancel');
    expect(deletionSentence(del('running'))).toContain('can no longer be cancelled');
  });

  it('has a sentence for every deletion state', () => {
    for (const s of ['none', 'scheduled', 'running', 'completed', 'failed', 'cancelled'] as const)
      expect(deletionSentence(del(s)).length).toBeGreaterThan(10);
  });

  it('needs the exact word to confirm deletion', () => {
    expect(DELETE_CONFIRM_WORD).toBe('DELETE');
    expect(isDeleteConfirmed(' DELETE ')).toBe(true);
    expect(isDeleteConfirmed('delete')).toBe(false);
    expect(isDeleteConfirmed('')).toBe(false);
  });

  it('follows only https download links', () => {
    expect(isExportDownloadUrl('https://bucket.s3.amazonaws.com/x?sig=1')).toBe(true);
    expect(isExportDownloadUrl('https://bucket.s3.us-east-1.amazonaws.com/x')).toBe(true);
    expect(isExportDownloadUrl('http://bucket.s3.amazonaws.com/x')).toBe(false);
    expect(isExportDownloadUrl('javascript:alert(1)')).toBe(false);
    expect(isExportDownloadUrl('https://evil.example.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://s3.amazonaws.com.evil.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://u:p@bucket.s3.amazonaws.com/x')).toBe(false);
    expect(isExportDownloadUrl('https://other.example.com/x', 'exports.example.com')).toBe(false);
    expect(isExportDownloadUrl('https://exports.example.com/x', 'exports.example.com')).toBe(true);
    expect(Object.keys(DATA_FAILURE_TEXT)).toHaveLength(7);
  });
});

describe('export status wording', () => {
  it('has a line for every export state', () => {
    for (const s of ['queued', 'running', 'ready', 'failed', 'expired'] as const)
      expect(EXPORT_STATUS_TEXT[s].length).toBeGreaterThan(5);
  });

  it('treats an unparseable download link as refused', () => {
    expect(isExportDownloadUrl('not a url')).toBe(false);
  });
});
