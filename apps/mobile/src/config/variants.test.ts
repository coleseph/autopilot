import {
  APP_ID_BASE,
  parseVariant,
  resolveVariant,
  returnLinkClaims,
  VariantConfigError,
} from './variants';
import { readRuntimeConfig } from './runtime';
import { appLinkFilters } from './app-links';

describe('build variants (T-903)', () => {
  it('has separate app ids and names for dev, staging and prod', () => {
    const base = { API_ORIGIN: 'https://api.example.test', WEB_ORIGIN: 'https://app.example.test' };
    const ids = (['dev', 'staging', 'prod'] as const).map(
      (v) => resolveVariant({ ...base, APP_VARIANT: v }).appId,
    );
    expect(new Set(ids).size).toBe(3);
    expect(ids).toEqual([`${APP_ID_BASE}.dev`, `${APP_ID_BASE}.staging`, APP_ID_BASE]);
  });

  it('dev defaults to the local API; staging and prod have no default', () => {
    expect(resolveVariant({}).apiOrigin).toBe('http://localhost:8080');
    for (const v of ['staging', 'prod'])
      expect(() => resolveVariant({ APP_VARIANT: v })).toThrow(VariantConfigError);
  });

  it('refuses a non-https, credentialed or path-carrying origin outside dev', () => {
    for (const bad of [
      'http://api.example.test',
      'https://u:p@api.example.test',
      'https://api.example.test/v1',
      'https://api.example.test/?x=1',
      'not a url',
    ])
      expect(() => resolveVariant({ APP_VARIANT: 'prod', API_ORIGIN: bad })).toThrow(
        VariantConfigError,
      );
  });

  it('prod cannot take the dev default or an http origin', () => {
    expect(() => resolveVariant({ APP_VARIANT: 'prod' })).toThrow(/API_ORIGIN is required/u);
    expect(() =>
      resolveVariant({ APP_VARIANT: 'prod', API_ORIGIN: 'http://localhost:8080' }),
    ).toThrow(/https/u);
  });

  it('rejects an unknown variant', () => {
    expect(() => parseVariant('beta')).toThrow(VariantConfigError);
  });

  it('the run-time config reads only what the build baked in', () => {
    const baked = {
      variant: 'prod',
      apiOrigin: 'https://api.example.test',
      webOrigin: 'https://app.example.test',
    };
    expect(readRuntimeConfig(baked)).toEqual(baked);
    expect(() => readRuntimeConfig(undefined)).toThrow(/without an API origin/u);
    expect(() => readRuntimeConfig({ ...baked, webOrigin: undefined })).toThrow(
      /without a web origin/u,
    );
    expect(() => readRuntimeConfig({ variant: 'x', apiOrigin: 'https://a.test' })).toThrow(
      VariantConfigError,
    );
  });

  it('T-910: a staging or prod build refuses a plain http origin at run time', () => {
    const baked = { apiOrigin: 'https://api.example.test', webOrigin: 'https://app.example.test' };
    for (const variant of ['staging', 'prod']) {
      expect(() =>
        readRuntimeConfig({ ...baked, variant, apiOrigin: 'http://api.example.test' }),
      ).toThrow(/API origin that is not https/u);
      expect(() =>
        readRuntimeConfig({ ...baked, variant, webOrigin: 'http://app.example.test' }),
      ).toThrow(/web origin that is not https/u);
    }
    const dev = {
      variant: 'dev',
      apiOrigin: 'http://localhost:8080',
      webOrigin: 'http://localhost:3000',
    };
    expect(readRuntimeConfig(dev)).toEqual(dev);
  });

  it('T-910: a build whose bundled config has no variant is refused, never treated as dev', () => {
    const origins = { apiOrigin: 'http://localhost:4000', webOrigin: 'http://localhost:3000' };
    expect(() => readRuntimeConfig(origins)).toThrow(/without a variant/u);
    expect(() => readRuntimeConfig({ ...origins, variant: 7 })).toThrow(/without a variant/u);
    expect(readRuntimeConfig({ ...origins, variant: 'dev' }).variant).toBe('dev');
  });

  it('T-910: the web origin follows the API origin rules, and dev defaults to next dev', () => {
    expect(resolveVariant({}).webOrigin).toBe('http://localhost:3000');
    const api = { API_ORIGIN: 'https://api.example.test' };
    expect(() => resolveVariant({ ...api, APP_VARIANT: 'prod' })).toThrow(
      /WEB_ORIGIN is required/u,
    );
    for (const bad of [
      'http://app.example.test',
      'https://app.example.test/m',
      'https://u@app.example.test',
    ])
      expect(() => resolveVariant({ ...api, APP_VARIANT: 'staging', WEB_ORIGIN: bad })).toThrow(
        /web origin/u,
      );
    expect(
      resolveVariant({ ...api, APP_VARIANT: 'prod', WEB_ORIGIN: 'https://app.example.test/' })
        .webOrigin,
    ).toBe('https://app.example.test');
  });

  it('T-910, T-926: the app claims exactly /m/callback and /m/gmail-return on the web host, and nothing on plain http', () => {
    const claims = returnLinkClaims('https://app.example.test');
    expect(claims.associatedDomains).toEqual(['applinks:app.example.test']);
    expect(claims.intentFilters).toEqual([
      {
        action: 'VIEW',
        autoVerify: true,
        data: [
          { scheme: 'https', host: 'app.example.test', path: '/m/callback' },
          { scheme: 'https', host: 'app.example.test', path: '/m/gmail-return' },
        ],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ]);
    expect(returnLinkClaims('http://localhost:3000')).toEqual({
      associatedDomains: [],
      intentFilters: [],
    });
  });

  it('T-915: the app claims the table paths over verified https, and the e2e host over http', () => {
    const [prod] = appLinkFilters('https://app.example.test', 'prod');
    expect(prod?.autoVerify).toBe(true);
    expect(prod?.data).toContainEqual({
      scheme: 'https',
      host: 'app.example.test',
      pathPattern: '/applications/.*',
    });
    expect(prod?.data).toContainEqual({
      scheme: 'https',
      host: 'app.example.test',
      path: '/today',
    });
    expect(appLinkFilters('http://localhost:3000', 'dev')).toEqual([]);
    const [e2e] = appLinkFilters('http://10.0.2.2:4310', 'e2e');
    expect(e2e?.autoVerify).toBeUndefined();
    expect(e2e?.data[0]).toEqual({
      scheme: 'http',
      host: '10.0.2.2',
      port: '4310',
      path: '/today',
    });
  });

  it('T-908: the e2e variant has its own app id and talks only to the host machine', () => {
    const e2e = resolveVariant({
      APP_VARIANT: 'e2e',
      API_ORIGIN: 'http://10.0.2.2:4310',
      WEB_ORIGIN: 'http://10.0.2.2:4310',
    });
    expect(e2e.appId).toBe(`${APP_ID_BASE}.e2e`);
    expect(e2e.apiOrigin).toBe('http://10.0.2.2:4310');
    for (const host of ['http://127.0.0.1:1', 'http://localhost:2'])
      expect(
        resolveVariant({ APP_VARIANT: 'e2e', API_ORIGIN: host, WEB_ORIGIN: host }).apiOrigin,
      ).toBe(host);
  });

  it('T-908: the e2e variant refuses a missing origin and any host but the host machine', () => {
    expect(() => resolveVariant({ APP_VARIANT: 'e2e' })).toThrow(/API_ORIGIN is required/u);
    for (const bad of [
      'https://api.example.test',
      'http://192.168.1.5:4310',
      'http://10.0.2.3:4310',
      'http://127.0.0.1.evil.test:1',
    ])
      expect(() =>
        resolveVariant({ APP_VARIANT: 'e2e', API_ORIGIN: bad, WEB_ORIGIN: 'http://127.0.0.1:1' }),
      ).toThrow(VariantConfigError);
  });

  it('T-908: prod still cannot take an e2e origin', () => {
    expect(() =>
      resolveVariant({ APP_VARIANT: 'prod', API_ORIGIN: 'http://10.0.2.2:4310' }),
    ).toThrow(/https/u);
  });

  it('T-908: the e2e build runs against the host machine only; every other variant still needs https', () => {
    const host = {
      variant: 'e2e',
      apiOrigin: 'http://10.0.2.2:4310',
      webOrigin: 'http://localhost:4310',
    };
    expect(readRuntimeConfig(host)).toEqual(host);
    for (const bad of [
      'http://api.example.test',
      'https://api.example.test',
      'http://10.0.2.3:4310',
    ]) {
      expect(() => readRuntimeConfig({ ...host, apiOrigin: bad })).toThrow(
        /not on the host machine/u,
      );
      expect(() => readRuntimeConfig({ ...host, webOrigin: bad })).toThrow(
        /not on the host machine/u,
      );
    }
    const prod = {
      variant: 'prod',
      apiOrigin: 'http://10.0.2.2:4310',
      webOrigin: 'https://app.example.test',
    };
    expect(() => readRuntimeConfig(prod)).toThrow(/not https/u);
  });

  it('T-908: a prod or staging build refuses the fake-API flag; dev and e2e accept it', () => {
    const https = { API_ORIGIN: 'https://api.example.com', WEB_ORIGIN: 'https://app.example.com' };
    for (const variant of ['prod', 'staging']) {
      expect(() =>
        resolveVariant({ ...https, APP_VARIANT: variant, EXPO_PUBLIC_FAKE_API: '1' }),
      ).toThrow(/fake API/u);
    }
    expect(resolveVariant({ APP_VARIANT: 'dev', EXPO_PUBLIC_FAKE_API: '1' }).variant).toBe('dev');
    expect(resolveVariant({ ...https, APP_VARIANT: 'prod' }).variant).toBe('prod');
  });
});
