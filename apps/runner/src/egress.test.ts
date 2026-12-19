/** T-409 3b: one allowlist for the browser pin, the Network Firewall and DNS Firewall. */
import { AUTO_SUBMIT_DOMAINS } from '@autopilot/ats-core';
import {
  AUTO_ASSET_DOMAINS,
  AUTO_EGRESS_DOMAINS,
  AUTO_VENDOR_DOMAINS,
} from '@autopilot/contracts/auto-egress';
import { describe, expect, it } from 'vitest';
import { ASSET_SUFFIXES } from './browser.js';

describe('egress allowlist', () => {
  it('has one source', () => {
    expect([...ASSET_SUFFIXES]).toEqual([...AUTO_EGRESS_DOMAINS]);
    expect([...AUTO_VENDOR_DOMAINS]).toEqual([...AUTO_SUBMIT_DOMAINS]);
    expect([...AUTO_EGRESS_DOMAINS]).toEqual([...AUTO_VENDOR_DOMAINS, ...AUTO_ASSET_DOMAINS]);
  });
});
