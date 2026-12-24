import { isLlmError, type TransportRequest } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { lazyScriptedTransport } from './dev-llm.js';

const request = (route: string, input: Record<string, unknown>): TransportRequest => ({
  route,
  model: 'claude-sonnet-5-5',
  effort: 'low',
  maxTokens: 100,
  system: '',
  user: '',
  outputJsonSchema: {},
  fixtureKey: '0'.repeat(24),
  promptVersion: 'v1',
  input,
});

describe('lazyScriptedTransport (T-728)', () => {
  it('loads the fixture responders from source on first use and answers through them', async () => {
    const t = lazyScriptedTransport();
    expect(t.kind).toBe('scripted');
    const res = await t.send(
      request('parseResume', { resume: 'Engineer, Initech, 2019 - Present\n- Built the API' }),
    );
    expect(JSON.parse(res.text)).toMatchObject({ roles: [{ title: 'Engineer' }] });
    const miss: unknown = await t.send(request('companyBrief', {})).catch((e: unknown) => e);
    expect(isLlmError(miss, 'replay_miss')).toBe(true);
  });

  it('loads the module once', async () => {
    let loads = 0;
    const t = lazyScriptedTransport(() => {
      loads += 1;
      return Promise.resolve({
        createSystemTestTransport: () => ({
          kind: 'scripted',
          send: () =>
            Promise.resolve({
              text: '{}',
              stopReason: 'end_turn',
              refusalCategory: null,
              usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
            }),
        }),
      });
    });
    await t.send(request('x', {}));
    await t.send(request('x', {}));
    expect(loads).toBe(1);
  });
});
