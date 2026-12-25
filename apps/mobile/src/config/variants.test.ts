import {
  APP_ID_BASE,
  parseVariant,
  resolveVariant,
  returnLinkClaims,
  VariantConfigError,
} from './variants';
import { readRuntimeConfig } from './runtime';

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

  it('T-910: the app claims exactly /m/callback on the web host, and nothing on plain http', () => {
    const claims = returnLinkClaims('https://app.example.test');
    expect(claims.associatedDomains).toEqual(['applinks:app.example.test']);
    expect(claims.intentFilters).toEqual([
      {
        action: 'VIEW',
        autoVerify: true,
        data: [{ scheme: 'https', host: 'app.example.test', path: '/m/callback' }],
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ]);
    expect(returnLinkClaims('http://localhost:3000')).toEqual({
      associatedDomains: [],
      intentFilters: [],
    });
  });
});
