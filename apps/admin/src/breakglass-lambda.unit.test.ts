import { describe, expect, it } from 'vitest';
import { createLambdaBroker } from './breakglass-lambda.js';

const ID = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a10';
const WHO = '6a1a6f0e-1b0e-4a6e-9a3e-0c6f2f1b7a01';
const REC = {
  id: ID,
  incidentId: 'INC-1042',
  environment: 'prod',
  durationMinutes: 60,
  requesterId: WHO,
  requesterEmail: 'a@corp.test',
  status: 'pending',
  createdAt: 1,
};

const brokerWith = (reply: unknown) => {
  const sent: Record<string, unknown>[] = [];
  const broker = createLambdaBroker((p) => {
    sent.push(p);
    return Promise.resolve(reply);
  });
  return { broker, sent };
};

describe('break-glass Lambda client', () => {
  it('sends the operation and parses a record', async () => {
    const { broker, sent } = brokerWith({ ok: true, value: REC });
    expect(await broker.get(ID)).toEqual(REC);
    expect(sent).toEqual([{ op: 'get', id: ID }]);
  });

  it('turns an unknown request into null and a refusal into a typed refusal', async () => {
    expect(await brokerWith({ ok: false, reason: 'not_found' }).broker.get(ID)).toBeNull();
    expect(
      await brokerWith({ ok: false, reason: 'self_approval' }).broker.approve(ID, WHO),
    ).toEqual({
      ok: false,
      reason: 'self_approval',
    });
    // A reason the console does not know can never read as success.
    expect(await brokerWith({ ok: false, reason: 'weird' }).broker.approve(ID, WHO)).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });

  it('rejects a malformed response instead of trusting it', async () => {
    await expect(brokerWith({ ok: true, value: { id: 'x' } }).broker.get(ID)).rejects.toThrow();
    await expect(brokerWith('nope').broker.list()).rejects.toThrow();
    await expect(
      brokerWith({ ok: false, reason: 'exists' }).broker.create({ ...REC } as never),
    ).rejects.toThrow();
    await expect(
      brokerWith({ ok: true, value: { accessKeyId: 'a' } }).broker.issue(ID, WHO),
    ).rejects.toThrow();
  });

  it('returns credentials only for a complete response', async () => {
    const creds = {
      accessKeyId: 'A',
      secretAccessKey: 'S',
      sessionToken: 'T',
      expiresAt: 5,
      region: 'us-east-1',
    };
    const out = await brokerWith({ ok: true, value: creds }).broker.issue(ID, WHO);
    expect(out).toEqual({ ok: true, value: creds });
  });
});
