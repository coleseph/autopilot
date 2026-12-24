import { APP_ID_BASE, parseVariant, resolveVariant, VariantConfigError } from './variants';
import { readRuntimeConfig } from './runtime';

describe('build variants (T-903)', () => {
  it('has separate app ids and names for dev, staging and prod', () => {
    const base = { API_ORIGIN: 'https://api.example.test' };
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
    expect(readRuntimeConfig({ variant: 'prod', apiOrigin: 'https://api.example.test' })).toEqual({
      variant: 'prod',
      apiOrigin: 'https://api.example.test',
    });
    expect(() => readRuntimeConfig(undefined)).toThrow(/without an API origin/u);
    expect(() => readRuntimeConfig({ variant: 'x', apiOrigin: 'https://a.test' })).toThrow(
      VariantConfigError,
    );
  });
});
