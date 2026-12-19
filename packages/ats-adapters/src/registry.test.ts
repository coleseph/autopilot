import { describe, expect, it } from 'vitest';
import { detectGreenhouse } from './greenhouse/index.js';
import { detectLever } from './lever/index.js';
import { ADAPTER_HOSTS, adapterForHost } from './registry.js';

describe('adapter host registry', () => {
  it('lists the real Greenhouse hosts', () => {
    expect(ADAPTER_HOSTS.map((a) => a.ats)).toEqual(['greenhouse', 'ashby', 'lever']);
    expect(ADAPTER_HOSTS[2]?.hosts).toEqual(['jobs.lever.co', 'jobs.eu.lever.co']);
    expect(ADAPTER_HOSTS[1]?.hosts).toEqual(['jobs.ashbyhq.com']);
    expect(ADAPTER_HOSTS[0]?.hosts).toEqual([
      'boards.greenhouse.io',
      'job-boards.greenhouse.io',
      'boards.eu.greenhouse.io',
      'job-boards.eu.greenhouse.io',
    ]);
  });

  it('every listed host is one the adapter detects', () => {
    for (const host of ADAPTER_HOSTS[0]?.hosts ?? []) {
      expect(detectGreenhouse(new URL(`https://${host}/acme/jobs/1`))).not.toBeNull();
    }
  });

  it('every listed Lever host is one the Lever adapter detects', () => {
    for (const host of ADAPTER_HOSTS[2]?.hosts ?? []) {
      const id = '0190a0b0-0000-7000-8000-000000000001';
      expect(detectLever(new URL(`https://${host}/acme/${id}`))).not.toBeNull();
    }
  });

  it.each([
    ['boards.greenhouse.io', 'greenhouse'],
    ['BOARDS.GREENHOUSE.IO', 'greenhouse'],
    ['greenhouse.io', null],
    ['evil-boards.greenhouse.io.example', null],
    ['www.linkedin.com', null],
    ['jobs.ashbyhq.com', 'ashby'],
    ['ashbyhq.com', null],
    ['jobs.lever.co', 'lever'],
    ['lever.co', null],
    ['127.0.0.1', null],
  ])('adapterForHost(%j) = %j', (host, want) => {
    expect(adapterForHost(host)).toBe(want);
  });

  it('is frozen', () => {
    expect(Object.isFrozen(ADAPTER_HOSTS)).toBe(true);
    expect(Object.isFrozen(ADAPTER_HOSTS[0]?.hosts)).toBe(true);
  });
});
