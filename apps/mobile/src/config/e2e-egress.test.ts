/** T-908 L4 guard, as a unit: it refuses a host other than the fake API's and reports the host. */
import { E2E_EGRESS_REPORT_PATH, installE2eEgress } from './e2e-egress';

const API = 'http://10.0.2.2:4310';

function rig() {
  const sent: { url: string; init?: RequestInit }[] = [];
  const target = {
    fetch: ((input: unknown, init?: RequestInit) => {
      sent.push({ url: String(input), ...(init ? { init } : {}) });
      return Promise.resolve({ ok: true } as Response);
    }) as typeof fetch,
  };
  installE2eEgress(API, target);
  return { sent, target };
}

describe('e2e egress guard (T-908 L4)', () => {
  it('passes calls to the fake API through', async () => {
    const { sent, target } = rig();
    await target.fetch(`${API}/v1/insights`);
    expect(sent.map((s) => s.url)).toEqual([`${API}/v1/insights`]);
  });

  it('refuses another host, reports only the host to the fake API, and throws', async () => {
    const { sent, target } = rig();
    await expect(target.fetch('https://example.invalid/secret?token=1')).rejects.toThrow(
      'refused example.invalid',
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${API}${E2E_EGRESS_REPORT_PATH}`);
    expect(JSON.parse(sent[0]?.init?.body as string)).toEqual({ host: 'example.invalid' });
  });

  it('still refuses when the report itself fails', async () => {
    const target = { fetch: (() => Promise.reject(new Error('down'))) as typeof fetch };
    installE2eEgress(API, target);
    await expect(target.fetch('https://example.invalid/')).rejects.toThrow('refused');
  });

  it('lets a relative URL through (it has no network destination)', async () => {
    const { sent, target } = rig();
    await target.fetch('/local');
    expect(sent.map((s) => s.url)).toEqual(['/local']);
  });
});
