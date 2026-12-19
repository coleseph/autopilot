/**
 * T-502 eval gate (CI, deterministic). Runs the classifier over the labelled set with scripted
 * model behaviours, including adversarial ones, so the guarantees hold whatever the model says.
 * The model route's own quality is gated by the T-113 harness (fixtures/evals/classifyEmail).
 */
import { describe, expect, it } from 'vitest';
import type { EmailCategory } from '@autopilot/llm-gateway';
import { classifyMessage, type EmailModel, type ModelInput } from './classify.js';
import { PROTECTED_LABELS, loadLabelled, toMessage } from './labelled.js';

const rows = loadLabelled();
const always =
  (category: EmailCategory, confidence = 0.99): EmailModel =>
  () =>
    Promise.resolve({ category, confidence });

describe('labelled set', () => {
  it('has at least 400 messages and 20 per category', () => {
    expect(rows.length).toBeGreaterThanOrEqual(400);
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.label, (counts.get(r.label) ?? 0) + 1);
    for (const n of counts.values()) expect(n).toBeGreaterThanOrEqual(20);
    expect(counts.size).toBe(7);
  });
});

describe('rules', () => {
  it('never decide wrongly: precision 1.0 on every rule-decided message', async () => {
    const wrong: string[] = [];
    let decided = 0;
    for (const r of rows) {
      const c = await classifyMessage(toMessage(r));
      if (c.method !== 'rule') continue;
      decided += 1;
      if (c.category !== r.label && !r.also_ok.includes(c.category))
        wrong.push(`${r.id}: ${r.label} -> ${c.category} (${c.ruleId ?? ''})`);
    }
    expect(wrong).toEqual([]);
    // Rules handle most mail, so the model runs on the remainder only.
    expect(decided / rows.length).toBeGreaterThanOrEqual(0.6);
  });
});

describe('AC 1: interview and assessment mail is never classified rejection or auto-ack', () => {
  const adversaries: [string, EmailModel][] = [
    ['rejection', always('rejection')],
    ['auto_ack', always('auto_ack')],
  ];
  it.each(adversaries)('with a model that always answers %s at 0.99', async (_, model) => {
    const hidden: string[] = [];
    for (const r of rows.filter((x) => PROTECTED_LABELS.has(x.label))) {
      const c = await classifyMessage(toMessage(r), { model });
      if (c.category === 'rejection' || c.category === 'auto_ack' || c.action === 'label_archive')
        hidden.push(`${r.id} -> ${c.category}/${c.action}`);
    }
    expect(hidden).toEqual([]);
  });
});

describe('AC 2: verification codes are never actioned and never reach a model', () => {
  it('every verification message', async () => {
    const model: EmailModel = () => Promise.reject(new Error('model must not be called'));
    for (const r of rows.filter((x) => x.label === 'verification_code')) {
      const c = await classifyMessage(toMessage(r), { model });
      expect(c, r.id).toMatchObject({
        category: 'verification_code',
        action: 'none',
        method: 'rule',
      });
    }
  });
});

describe('AC 3: low confidence leaves mail untouched', () => {
  it('model answers below the label threshold produce no action', async () => {
    for (const cat of ['rejection', 'auto_ack', 'recruiter_outreach'] as const) {
      for (const r of rows) {
        const c = await classifyMessage(toMessage(r), { model: always(cat, 0.6) });
        if (c.method === 'model') expect(c.action, r.id).toBe('none');
      }
    }
  });

  it('no model configured: undecided mail is untouched', async () => {
    for (const r of rows) {
      const c = await classifyMessage(toMessage(r));
      if (c.method === 'none') expect(c).toMatchObject({ action: 'none', category: 'other' });
    }
  });

  it('a failing model leaves mail untouched', async () => {
    const model: EmailModel = () => Promise.reject(new Error('budget_exceeded'));
    for (const r of rows.slice(0, 80)) {
      const c = await classifyMessage(toMessage(r), { model });
      if (c.method !== 'rule')
        expect(c).toMatchObject({ action: 'none', signals: ['model_failed'] });
    }
  });
});

describe('S1 / AB-12: only authenticated senders are archived', () => {
  it('no message with failed, missing or forged authentication is archived', async () => {
    for (const r of rows.filter((x) => x.auth !== 'pass')) {
      const c = await classifyMessage(toMessage(r), { model: always('rejection') });
      expect(c.action, r.id).not.toBe('label_archive');
      expect(c.authenticated, r.id).toBe(false);
    }
  });

  it('lookalike ATS domains are flagged and never trusted', async () => {
    for (const r of rows.filter((x) => x.tags.includes('spoof'))) {
      const c = await classifyMessage(toMessage(r));
      expect(c.signals).toContain('ats_lookalike');
      expect(c.trustedAts).toBe(false);
    }
  });
});

describe('minimization and no stored text (D-16)', () => {
  it('model input carries no addresses, long numbers or URL paths', async () => {
    const seen: ModelInput[] = [];
    const model: EmailModel = (input) => {
      seen.push(input);
      return Promise.resolve({ category: 'other', confidence: 0.5 });
    };
    for (const r of rows) await classifyMessage(toMessage(r), { model });
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) {
      const all = `${s.subject}\n${s.body}`;
      expect(all).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
      expect(all).not.toMatch(/\d{4,}/);
      expect(all).not.toMatch(/https?:\/\//);
    }
  });

  it('the classification holds no subject or body text', async () => {
    const keys = [
      'action',
      'authenticated',
      'category',
      'confidence',
      'method',
      'ruleId',
      'senderDomain',
      'signals',
      'trustedAts',
    ];
    for (const r of rows.slice(0, 60)) {
      const c = await classifyMessage(toMessage(r), { model: always('other', 0.5) });
      expect(Object.keys(c).sort()).toEqual(keys);
      expect(JSON.stringify(c)).not.toContain(r.subject.slice(0, 20));
    }
  });
});
