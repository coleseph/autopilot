/**
 * T-936 D8 and AC 2 (the offline half): a crash's positions and a build's source map give a stack
 * with function names and files; nothing in the log line is trusted beyond its shape.
 */
import { SourceMapGenerator } from 'source-map';
import { describe, expect, it } from 'vitest';
import { MAX_FRAMES, parseCrash, symbolicate, symbolsKey } from './symbolicate.ts';

const BUILD = '0123456789ab';
const line = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    event: 'client.event',
    clientEvent: 'app.crash',
    buildId: BUILD,
    platform: 'android',
    errorClass: 'TypeError',
    frames: [[0, 1, 11]],
    ...over,
  });

function bundleMap(): ReturnType<SourceMapGenerator['toJSON']> {
  const g = new SourceMapGenerator({ file: 'main.jsbundle' });
  g.addMapping({
    generated: { line: 1, column: 10 },
    original: { line: 42, column: 4 },
    source: 'src/screens/gallery.tsx',
    name: 'crashNow',
  });
  g.addMapping({
    generated: { line: 1, column: 30 },
    original: { line: 7, column: 2 },
    source: 'src/app/_layout.tsx',
  });
  return g.toJSON();
}

describe('mobile:symbolicate', () => {
  it('T-936 AC 2: names the function and file of each frame from the build map', async () => {
    const crash = parseCrash(
      line({
        frames: [
          [0, 1, 11],
          [0, 1, 31],
          [1, 3, 4],
          [0, 9, 1],
        ],
      }),
    );
    expect(await symbolicate(crash, (b) => (b === 0 ? bundleMap() : undefined))).toEqual([
      `TypeError (android build ${BUILD})`,
      '    at crashNow (src/screens/gallery.tsx:42:4)',
      '    at <anonymous> (src/app/_layout.tsx:7:2)',
      '    at <bundle 1 3:4, no map>',
      '    at <bundle 0 9:1, no mapping>',
    ]);
  });

  it('asks for each bundle map once', async () => {
    const asked: number[] = [];
    await symbolicate(
      parseCrash(
        line({
          frames: [
            [0, 1, 11],
            [0, 1, 31],
          ],
        }),
      ),
      (b) => {
        asked.push(b);
        return bundleMap();
      },
    );
    expect(asked).toEqual([0]);
  });

  it.each([
    ['another event', line({ clientEvent: 'app.start' }), /not an app.crash/],
    ['a build id that is a path', line({ buildId: '../../etc/pa' }), /buildId/],
    ['an upper-case build id', line({ buildId: '0123456789AB' }), /buildId/],
    ['a frame with a name', line({ frames: [[0, 1, 'x']] }), /frame 0/],
    ['a negative line', line({ frames: [[0, -1, 1]] }), /frame 0/],
    ['a pair', line({ frames: [[0, 1]] }), /frame 0/],
    [
      'too many frames',
      line({ frames: Array.from({ length: MAX_FRAMES + 1 }, () => [0, 1, 1]) }),
      /at most/,
    ],
    ['no frames field', line({ frames: undefined }), /frames/],
    ['no platform', line({ platform: undefined }), /platform/],
    ['an unknown platform', line({ platform: 'web' }), /platform/],
  ])('refuses %s', (_name, input, error) => {
    expect(() => parseCrash(input)).toThrow(error);
  });

  it('keeps an unknown error class as other, and the key layout fixed per platform', () => {
    expect(parseCrash(line({ errorClass: undefined })).errorClass).toBe('other');
    expect(symbolsKey(BUILD, 'ios', 0)).toBe(`symbols/${BUILD}/ios/js/0.map`);
    expect(symbolsKey(BUILD, 'android', 2)).toBe(`symbols/${BUILD}/android/js/2.map`);
    expect(() => symbolsKey('../x', 'ios', 0)).toThrow();
    expect(() => symbolsKey(BUILD, 'ios', -1)).toThrow();
    expect(() => symbolsKey(BUILD, '..' as never, 0)).toThrow();
  });
});
