// T-911 R12: release builds print nothing. babel.config.js adds plugins/remove-console.js only for
// the production env, and the plugin deletes every console call without breaking the code around it.

type BabelConfigFn = (api: { env(name: string): boolean }) => { plugins: unknown[] };
/** The one @babel/core call used here (the package ships no types). */
interface BabelCore {
  transformSync(
    code: string,
    options: { babelrc: false; configFile: false; plugins: unknown[] },
  ): { code?: string | null } | null;
}

const babel = jest.requireActual<BabelCore>('@babel/core');
const removeConsole = jest.requireActual<object>('../../plugins/remove-console.js');
const babelConfig = jest.requireActual<BabelConfigFn>('../../babel.config.js');

function strip(code: string): string {
  const out = babel.transformSync(code, {
    babelrc: false,
    configFile: false,
    plugins: [removeConsole],
  });
  return out?.code ?? '';
}

describe('release console strip (T-911 R12)', () => {
  it('is in the production Babel config only', () => {
    expect(babelConfig({ env: (n) => n === 'production' }).plugins).toEqual([
      './plugins/remove-console.js',
    ]);
    expect(babelConfig({ env: () => false }).plugins).toEqual([]);
  });

  it('deletes console statements of every method', () => {
    const out = strip(
      "console.log('a@b.c');\nconsole.warn(token);\nconsole.error(e);\nconsole.info(1);\nconsole.debug(2);\nrun();",
    );
    expect(out).not.toContain('console');
    expect(out).toContain('run()');
  });

  it('replaces a console call used as a value, so the code around it still runs', () => {
    const out = strip('const x = console.log(secret) || fallback;');
    expect(out).toBe('const x = undefined || fallback;');
  });

  it('leaves a local variable named console alone', () => {
    const code = 'function f(console) {\n  console.log(1);\n}';
    expect(strip(code)).toBe(code);
  });
});
