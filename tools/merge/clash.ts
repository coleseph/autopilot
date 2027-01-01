/**
 * Two pull requests that pass alone and fail together, found by reading them (T-887). Each new gate, a
 * setting that opens a policy for one SECURITY DEFINER function, must be pinned by every other one
 * (packages/db/src/definer-gates.int.test.ts). The migration that adds a gate pins it on the functions
 * that are there when it runs. A function that comes after it, from a branch that did not know the gate,
 * is left open, and a train of both failed after 45 minutes.
 *
 * Only the text is read, never run, so the queue may do it too. The test stays the one that decides:
 * what this does not recognise goes on the train as before.
 */
import { fileAt, git } from './diff.ts';

const MIGRATIONS = 'packages/db/migrations';
const GATES = 'packages/db/src/definer-gates.int.test.ts';

/** `CREATE FUNCTION name(...) ... AS $`: the part that holds the pins. */
const HEADER =
  /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+"?([a-z0-9_]+)"?\s*\(([\s\S]*?)\bAS\s+\$/giu;
/** The loop of a migration that adds a gate: it pins it on every function there is. */
const PIN_ON_ALL = /ALTER FUNCTION %s SET (app\.[a-z_]+) = ''/gu;
/** A loop that copies every pin of a sibling to the functions it names. */
const COPIES_PINS = /ALTER FUNCTION %s SET %s = ''/u;
const STATEMENT = '--> statement-breakpoint';

/** Functions that set a gate on purpose, as `gatesOwnedBy` in the test says. */
const ownsGate = (fn: string, gate: string): boolean => {
  const name = gate.slice('app.'.length);
  return (
    (/^(employer_|app_current_employer_(org|role)$)/u.test(fn) &&
      /^employer_(user|org)_id$/u.test(name)) ||
    (fn === 'employer_sign_in' && name === 'employer_sign_in') ||
    (/^(support_|app_support_authorize$)/u.test(fn) && name.startsWith('support_'))
  );
};

/** The definer functions of these migrations, in order, that leave one of `gates` open: `name: gate`. */
export function unpinned(migrations: readonly string[], gates: readonly string[]): string[] {
  const pins = new Map<string, Set<string>>();
  for (const statement of migrations.flatMap((sql) => sql.split(STATEMENT))) {
    const text = statement.replaceAll(/^\s*--.*$/gmu, '');
    for (const [, name = '', header = ''] of text.matchAll(HEADER)) {
      if (!/SECURITY\s+DEFINER/iu.test(header)) pins.delete(name);
      else
        pins.set(
          name,
          new Set(
            [...header.matchAll(/\bSET\s+(app\.[a-z_]+)\s*=\s*''/giu)].map((m) => m[1] ?? ''),
          ),
        );
    }
    for (const [, gate = ''] of text.matchAll(PIN_ON_ALL))
      for (const set of pins.values()) set.add(gate);
    if (COPIES_PINS.test(text))
      for (const [name, set] of pins)
        if (text.includes(`'${name}(`)) for (const gate of gates) set.add(gate);
  }
  return [...pins].flatMap(([fn, set]) =>
    gates.filter((g) => !set.has(g) && !ownsGate(fn, g)).map((g) => `${fn}: ${g}`),
  );
}

/** The gates that the test lists at `ref`. */
export function gatesAt(ref: string): string[] {
  const list = /DEFINER_GATES = \[([\s\S]*?)\] as const/u.exec(fileAt(ref, GATES) ?? '')?.[1] ?? '';
  return [...list.matchAll(/^\s*'(app\.[a-z_]+)',$/gmu)].map((m) => m[1] ?? '');
}

const migrationsAt = (ref: string): string[] =>
  git(['ls-tree', '--name-only', ref, `${MIGRATIONS}/`])
    .split('\n')
    .filter((p) => p.endsWith('.sql'));

/** What the migrations say that `ref` has and `base` does not, in order. */
function added(base: string, ref: string): string[] {
  const there = new Set(migrationsAt(base));
  return migrationsAt(ref)
    .filter((p) => !there.has(p))
    .sort()
    .map((p) => fileAt(ref, p) ?? '');
}

/** Open gates of the functions that `ref` adds to `base`, by the gates listed at `gatesFrom`. */
export const openGates = (base: string, ref: string, gatesFrom: string): string[] =>
  unpinned(added(base, ref), gatesAt(gatesFrom));

/**
 * Those that add a gate go last, in the order they have. Then their own loop pins it on the functions
 * of all the others, and nobody has to change a branch.
 */
export function gatesLast<T extends { readonly sha: string }>(
  cars: readonly T[],
  main: string,
): T[] {
  const addsGate = (c: T): boolean =>
    added(git(['merge-base', main, c.sha]).trim(), c.sha).some(
      (sql) => sql.search(PIN_ON_ALL) >= 0,
    );
  const last = new Set(cars.filter(addsGate));
  return [...cars.filter((c) => !last.has(c)), ...last];
}

/** What the queue tells the branch owner about `openGates`. */
export function openGatesText(open: readonly string[]): string {
  return `main has a gate that this does not pin (${open.join(', ')}). Run \`pnpm merge:prep\`, add \`SET <gate> = ''\` to each function named here, and push. The test is \`packages/db/src/definer-gates.int.test.ts\`.`;
}
