/**
 * T-918: the phone bundle reaches app-client subpaths (`@autopilot/app-client/applications`), whose
 * NodeNext sources import `./api.js` for `api.ts`. Metro must try the TypeScript file first and
 * fall back to the name as written, or the release bundle fails to resolve.
 */
interface Context {
  readonly originModulePath: string;
  readonly resolveRequest: (c: Context, name: string, platform: string | null) => unknown;
}
type Resolve = (c: Context, name: string, platform: string | null) => unknown;

// eslint-disable-next-line @typescript-eslint/no-require-imports -- Metro's config is CommonJS.
const config = require('../../metro.config.cjs') as { resolver: { resolveRequest: Resolve } };

function contextFrom(origin: string, files: readonly string[]): { ctx: Context; asked: string[] } {
  const asked: string[] = [];
  const ctx: Context = {
    originModulePath: origin,
    resolveRequest: (_c, name) => {
      asked.push(name);
      if (!files.includes(name)) throw new Error(`Unable to resolve ${name}`);
      return { type: 'sourceFile', filePath: name };
    },
  };
  return { ctx, asked };
}

describe('T-918 metro resolver', () => {
  it('resolves a relative .js import from a .ts file to the .ts sibling', () => {
    const { ctx, asked } = contextFrom('/repo/packages/app-client/src/applications/index.ts', [
      './api',
    ]);
    expect(config.resolver.resolveRequest(ctx, './api.js', 'android')).toEqual({
      type: 'sourceFile',
      filePath: './api',
    });
    expect(asked).toEqual(['./api']);
  });

  it('falls back to the name as written when no TypeScript sibling exists', () => {
    const { ctx, asked } = contextFrom('/repo/apps/mobile/src/a.tsx', ['../vendor/x.js']);
    expect(config.resolver.resolveRequest(ctx, '../vendor/x.js', 'ios')).toEqual({
      type: 'sourceFile',
      filePath: '../vendor/x.js',
    });
    expect(asked).toEqual(['../vendor/x', '../vendor/x.js']);
  });

  it('leaves package imports and imports from JavaScript files alone', () => {
    const fromJs = contextFrom('/repo/node_modules/lib/index.js', ['./util.js']);
    config.resolver.resolveRequest(fromJs.ctx, './util.js', 'android');
    expect(fromJs.asked).toEqual(['./util.js']);
    const pkg = contextFrom('/repo/apps/mobile/src/a.ts', ['zod']);
    config.resolver.resolveRequest(pkg.ctx, 'zod', 'android');
    expect(pkg.asked).toEqual(['zod']);
  });

  it('still empties the e2e-only egress guard outside the e2e variant', () => {
    const { ctx, asked } = contextFrom('/repo/apps/mobile/app/_layout.tsx', []);
    expect(config.resolver.resolveRequest(ctx, '../src/config/e2e-egress', 'android')).toEqual({
      type: 'empty',
    });
    expect(asked).toEqual([]);
  });
});
