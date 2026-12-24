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
 * - `setTimeout` imported from `node:timers/promises` (or `timers/promises`).
 *
 * A setTimeout that does something else (a timer under test) is not a sleep and is left alone.
 * Process-level tests that must wait on real time go in the allow-list in eslint.config.mjs.
 */
const TIMER_PROMISES = new Set(['node:timers/promises', 'timers/promises']);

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
    return {
      ImportDeclaration(node) {
        if (!TIMER_PROMISES.has(String(node.source.value))) return;
        for (const s of node.specifiers)
          if (s.type === 'ImportSpecifier' && s.imported.name === 'setTimeout')
            context.report({ node: s, messageId: 'sleep' });
      },
      CallExpression(node) {
        if (node.callee.type !== 'Identifier' || node.callee.name !== 'setTimeout') return;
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
