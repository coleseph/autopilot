import { SEND_APPROVAL_TEXT, type SendApprovalView } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  defaultAnswerGroups,
  editKind,
  isSendingOn,
  isTextOutdated,
  parseScope,
  sendNotice,
  statusLine,
} from './view.js';

const P1 = '018f0000-0000-7000-8000-0000000000a1';
const P2 = '018f0000-0000-7000-8000-0000000000a2';
const TEXT = JSON.parse(JSON.stringify(SEND_APPROVAL_TEXT)) as SendApprovalView['text'];

function view(over: Partial<NonNullable<SendApprovalView['approval']>> | null): SendApprovalView {
  return {
    version: 2,
    text: TEXT,
    ask: false,
    approval:
      over === null
        ? null
        : {
            status: 'active',
            textVersion: 2,
            scope: {
              profileIds: [P1],
              dailyLimit: 5,
              minFit: 50,
              excludedCompanyIds: [],
              answerGroups: ['contact'],
            },
            grantedAt: '2026-12-19T00:00:00.000Z',
            changedAt: '2026-12-19T00:00:00.000Z',
            withdrawnAt: null,
            ...over,
          },
  };
}
const fields = (o: Partial<Parameters<typeof parseScope>[0]> = {}) => ({
  profileIds: [P1],
  dailyLimit: '5',
  minFit: '50',
  answerGroups: ['contact'],
  excludedCompanyIds: [],
  ...o,
});

describe('send approval view rules (T-955)', () => {
  it('says whether sending is on, paused for new wording, or off', () => {
    expect(isSendingOn(view({}))).toBe(true);
    expect(statusLine(view({}))).toMatch(/is on/);
    expect(isTextOutdated(view({ textVersion: 1 }))).toBe(true);
    expect(isSendingOn(view({ textVersion: 1 }))).toBe(false);
    expect(statusLine(view({ textVersion: 1 }))).toMatch(/paused/);
    expect(isSendingOn(view({ status: 'withdrawn' }))).toBe(false);
    expect(isTextOutdated(view({ status: 'withdrawn' }))).toBe(false);
    expect(statusLine(view(null))).toMatch(/review every application/);
  });

  it('ticks the default answer groups only', () => {
    expect(defaultAnswerGroups(TEXT)).toEqual(['contact', 'history']);
  });

  it('reads a scope from form text and refuses anything that is not plain digits or a valid scope', () => {
    expect(parseScope(fields({ profileIds: [P1, P1] }))).toMatchObject({ profileIds: [P1] });
    expect(parseScope(fields({ dailyLimit: '21' }))).toBeUndefined();
    expect(parseScope(fields({ dailyLimit: '0' }))).toBeUndefined();
    expect(parseScope(fields({ dailyLimit: '5.5' }))).toBeUndefined();
    expect(parseScope(fields({ dailyLimit: '' }))).toBeUndefined();
    expect(parseScope(fields({ minFit: '101' }))).toBeUndefined();
    expect(parseScope(fields({ minFit: '-1' }))).toBeUndefined();
    expect(parseScope(fields({ profileIds: [] }))).toBeUndefined();
    expect(parseScope(fields({ profileIds: ['nope'] }))).toBeUndefined();
    expect(parseScope(fields({ answerGroups: ['made_up'] }))).toBeUndefined();
  });

  it('needs a grant to turn on or widen, a narrow for a tighter scope, and nothing for the same scope', () => {
    const base = parseScope(fields())!;
    expect(editKind(view(null), base)).toBe('grant');
    expect(editKind(view({ status: 'withdrawn' }), base)).toBe('grant');
    expect(editKind(view({ textVersion: 1 }), base)).toBe('grant');
    expect(editKind(view({}), base)).toBe('unchanged');
    expect(editKind(view({}), { ...base, dailyLimit: 3 })).toBe('narrow');
    expect(editKind(view({}), { ...base, minFit: 80 })).toBe('narrow');
    expect(editKind(view({}), { ...base, dailyLimit: 6 })).toBe('grant');
    expect(editKind(view({}), { ...base, profileIds: [P1, P2] })).toBe('grant');
    expect(editKind(view({}), { ...base, dailyLimit: 3, minFit: 10 })).toBe('grant');
  });

  it('shows a notice only for a known code', () => {
    expect(sendNotice('withdrawn')).toMatch(/off/);
    expect(sendNotice('<b>')).toBeUndefined();
    expect(sendNotice(undefined)).toBeUndefined();
  });
});
