/**
 * autopilot/no-test-sleep (T-814, audit F-39): a unit test must not wait on the wall clock. A real
 * sleep makes the suite slow, and on a loaded runner it fires late or races what it waits for, so
 * the test flakes. Use fake timers (`vi.useFakeTimers()` with `vi.advanceTimersByTimeAsync`), wait
 * for the event itself (`vi.waitFor`, a resolved promise), or yield one macrotask with
 * `setImmediate`, which reads no clock.
 *
 * Reported:
 * - `new Promise((r) => setTimeout(r, ms))` and every shape where setTimeout's callback resolves
 *   the enclosing promise (`setTimeout(() => r(x), ms)`, `setTimeout(() => { r(); }, ms)`);
 * - the same through a member call: `globalThis.setTimeout`, `global.setTimeout`,
 *   `window.setTimeout`, `self.setTimeout`, `timers.setTimeout` (T-814 part 2);
 * - `setTimeout` imported from `node:timers/promises` (or `timers/promises`), and a call to
 *   `<name>.setTimeout` where `<name>` is a default or namespace import of that module.
 *
 * A setTimeout that does something else (a timer under test) is not a sleep and is left alone.
 * Process-level tests that must wait on real time go in the allow-list in eslint.config.mjs.
 */
const TIMER_PROMISES = new Set(['node:timers/promises', 'timers/promises']);
/** Objects whose `.setTimeout` is the global timer. */
const GLOBAL_OBJECTS = new Set(['globalThis', 'global', 'window', 'self', 'timers']);

/** `setTimeout` or `<global>.setTimeout`, else null; the member form gives the object name. */
function timerCallee(callee) {
  if (callee.type === 'Identifier') return callee.name === 'setTimeout' ? { object: null } : null;
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'setTimeout' &&
    callee.object.type === 'Identifier'
  )
    return { object: callee.object.name };
  return null;
}

/** The resolve parameter name of the nearest `new Promise(executor)` around `node`, if any. */
function enclosingResolve(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (
      (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') &&
      n.parent?.type === 'NewExpression' &&
      n.parent.callee.type === 'Identifier' &&
      n.parent.callee.name === 'Promise' &&
      n.parent.arguments[0] === n
    ) {
      const p = n.params[0];
      return p?.type === 'Identifier' ? p.name : null;
    }
  }
  return null;
}

function callsName(fn, name) {
  if (fn.type !== 'ArrowFunctionExpression' && fn.type !== 'FunctionExpression') return false;
  const isCall = (e) =>
    e?.type === 'CallExpression' && e.callee.type === 'Identifier' && e.callee.name === name;
  if (fn.body.type !== 'BlockStatement') return isCall(fn.body);
  return fn.body.body.some((s) => s.type === 'ExpressionStatement' && isCall(s.expression));
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow real-time sleeps in unit tests' },
    messages: {
      sleep:
        'A unit test must not sleep on the wall clock. Use fake timers (vi.advanceTimersByTimeAsync), wait for the event (vi.waitFor), or yield with setImmediate.',
    },
    schema: [],
  },
  create(context) {
    // Default and namespace imports of timers/promises: `<name>.setTimeout(ms)` is a sleep.
    const promiseTimers = new Set();
    return {
      ImportDeclaration(node) {
        if (!TIMER_PROMISES.has(String(node.source.value))) return;
        for (const s of node.specifiers) {
          if (s.type === 'ImportSpecifier' && s.imported.name === 'setTimeout')
            context.report({ node: s, messageId: 'sleep' });
          else if (s.type !== 'ImportSpecifier') promiseTimers.add(s.local.name);
        }
      },
      CallExpression(node) {
        const timer = timerCallee(node.callee);
        if (timer === null) return;
        if (timer.object !== null && promiseTimers.has(timer.object)) {
          context.report({ node, messageId: 'sleep' });
          return;
        }
        if (timer.object !== null && !GLOBAL_OBJECTS.has(timer.object)) return;
        const resolve = enclosingResolve(node);
        if (resolve === null) return;
        const cb = node.arguments[0];
        if (!cb) return;
        if ((cb.type === 'Identifier' && cb.name === resolve) || callsName(cb, resolve))
          context.report({ node, messageId: 'sleep' });
      },
    };
  },
};
