import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  classifyEmail,
  createGateway,
  createMemoryLedger,
  type ModelTransport,
} from '@autopilot/llm-gateway';
import { describe, expect, it as vitestIt } from 'vitest';
import { deriveGolden } from './derive-golden.js';
import { isSenderAuthenticated } from './auth.js';
import { classifyMessage, createGatewayEmailModel } from './classify.js';
import { isAtsDomain, isAtsLookalike, senderDomainOf } from './domains.js';
import { minimizeBody, minimizeSubject } from './minimize.js';
import { normalizeForRules } from './normalize.js';
import { decideAction } from './policy.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const D = 'example-robotics.com';

describe('sender authentication (AB-12)', () => {
  it('DMARC pass for the From domain from the trusted authserv', () => {
    expect(
      isSenderAuthenticated([`mx.google.com; dmarc=pass (p=REJECT) header.from=${D}`], D),
    ).toBe(true);
  });
  it('aligned DKIM pass counts; unaligned does not', () => {
    expect(
      isSenderAuthenticated([`mx.google.com; dkim=pass header.i=@mail.${D} header.s=s1`], D),
    ).toBe(true);
    expect(isSenderAuthenticated(['mx.google.com; dkim=pass header.d=evil.example'], D)).toBe(
      false,
    );
    expect(isSenderAuthenticated(['mx.google.com; dkim=pass header.d=com'], D)).toBe(false);
  });
  it('ignores headers from any other authserv-id, and failures', () => {
    expect(isSenderAuthenticated([`attacker.example; dmarc=pass header.from=${D}`], D)).toBe(false);
    expect(isSenderAuthenticated([`mx.google.com; dmarc=fail header.from=${D}`], D)).toBe(false);
    expect(isSenderAuthenticated([`mx.google.com; dmarc=pass header.from=other.example`], D)).toBe(
      false,
    );
    expect(isSenderAuthenticated([], D)).toBe(false);
  });
  it('comments cannot smuggle a result', () => {
    expect(
      isSenderAuthenticated(
        [`mx.google.com; dmarc=fail (dmarc=pass header.from=${D}) header.from=${D}`],
        D,
      ),
    ).toBe(false);
  });
});

describe('domains', () => {
  it('parses sender domains and rejects junk', () => {
    expect(senderDomainOf('Acme <No-Reply@Greenhouse-Mail.IO>')).toBe('greenhouse-mail.io');
    expect(senderDomainOf('a@b.example')).toBe('b.example');
    expect(senderDomainOf('not an address')).toBeNull();
    expect(senderDomainOf('x <a@b>')).toBeNull();
  });
  it('ATS suffix matching and lookalikes', () => {
    expect(isAtsDomain('greenhouse-mail.io')).toBe(true);
    expect(isAtsDomain('us.greenhouse-mail.io')).toBe(true);
    expect(isAtsDomain('greenhouse-mail.io.evil.example')).toBe(false);
    expect(isAtsLookalike('greenhouse-mail.io.evil.example')).toBe(true);
    expect(isAtsLookalike('example-robotics.com')).toBe(false);
  });
});

describe('normalization and minimization', () => {
  it('removes zero-width characters and maps homoglyphs', () => {
    expect(normalizeForRules('I\u200Bnterview   ѕсhedule')).toBe('interview schedule');
  });
  it('redacts addresses, long numbers and link paths; drops quoted replies', () => {
    const body = minimizeBody(
      'Code 123456, call +1 (555) 010-2030, mail me at jo@x.example, see https://calendly.com/jo/30min?x=1\nOn Mon, Jo wrote:\n> secret',
    );
    expect(body).toBe('Code [number], call [number], mail me at [email] see [link:calendly.com]');
    expect(minimizeSubject('Re: 9876 x'.repeat(100)).length).toBeLessThanOrEqual(300);
  });
});

describe('policy', () => {
  it('never archives protected categories or unauthenticated mail', () => {
    const auth = { authenticated: true, protectedCue: false };
    expect(decideAction('interview_scheduling', 1, auth)).toBe('label');
    expect(decideAction('verification_code', 1, auth)).toBe('none');
    expect(decideAction('rejection', 0.95, auth)).toBe('label_archive');
    expect(decideAction('rejection', 0.95, { ...auth, authenticated: false })).toBe('label');
    expect(decideAction('rejection', 0.95, { ...auth, protectedCue: true })).toBe('none');
    expect(decideAction('auto_ack', 0.69, auth)).toBe('none');
  });
});

describe('gateway model (no tools, enum output)', () => {
  const reply = (text: string): ModelTransport => ({
    kind: 'replay',
    send: () =>
      Promise.resolve({
        text,
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: { inputTokens: 500, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
      }),
  });
  const msg = {
    from: `Priya <priya@${D}>`,
    subject: 'Hello',
    text: 'Following up about the role and the team.',
    authenticationResults: [`mx.google.com; dmarc=pass header.from=${D}`],
  };
  const userId = '0190f000-0000-7000-8000-00000000000a';

  it('runs the classifyEmail route as the mailbox owner', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: reply('{"category":"recruiter_outreach","confidence":0.9}'),
      ledger: createMemoryLedger(),
    });
    const c = await classifyMessage(msg, { model: createGatewayEmailModel(gateway, userId) });
    expect(c).toMatchObject({ method: 'model', category: 'recruiter_outreach', action: 'label' });
    expect(classifyEmail.cache).toBe('none');
  });

  it('an off-enum answer is a schema failure and leaves mail untouched', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: reply('{"category":"delete","confidence":1}'),
      ledger: createMemoryLedger(),
    });
    const c = await classifyMessage(msg, { model: createGatewayEmailModel(gateway, userId) });
    expect(c).toMatchObject({ method: 'none', action: 'none', signals: ['model_failed'] });
  });
});

describe('eval datasets', () => {
  it('fixtures/evals/classifyEmail/golden.jsonl is up to date with the rules and labelled set', async () => {
    const path = fileURLToPath(
      new URL('../../../../fixtures/evals/classifyEmail/golden.jsonl', import.meta.url),
    );
    expect(readFileSync(path, 'utf8')).toBe(await deriveGolden());
  });
});

describe('ReDoS resistance (CodeQL)', () => {
  it('parses adversarial headers and addresses in linear time', () => {
    const start = Date.now();
    expect(isSenderAuthenticated([`mx.google.com; dmarc=${'('.repeat(50_000)}`], D)).toBe(false);
    expect(senderDomainOf(`<${'!@'.repeat(50_000)}`)).toBeNull();
    expect(senderDomainOf('!@'.repeat(50_000))).toBeNull();
    expect(minimizeBody('!@'.repeat(250_000)).length).toBeLessThanOrEqual(2_000);
    expect(Date.now() - start).toBeLessThan(1_000);
  });
});
