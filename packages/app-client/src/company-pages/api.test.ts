import { describe, expect, it } from 'vitest';
import { addCompanyPage, loadCompanyPages } from './index.js';
import { setup } from '../testing/section-setup.js';

describe('Company pages through a Call (T-951)', () => {
  it('lists the requests and adds one with only the company and the address in the body', async () => {
    const { api, call } = setup();
    expect(await loadCompanyPages(call)).toMatchObject({ ok: true, value: [{ state: 'pending' }] });
    expect(
      await addCompanyPage(call, { company: 'Acme', url: 'https://acme.example/careers' }),
    ).toMatchObject({ ok: true, value: { state: 'pending' } });
    expect(api.seen).toEqual(['GET /v1/company-pages', 'POST /v1/company-pages']);
    expect(JSON.parse(api.bodies[0] ?? '{}')).toEqual({
      company: 'Acme',
      url: 'https://acme.example/careers',
    });
  });
});
