/**
 * autopilot/no-concurrent-tx-queries (T-807, F-33): no Promise.all, allSettled or race over several
 * calls on one transaction client. node-postgres queues the queries on a client, so nothing runs
 * in parallel, it prints a deprecation warning, and pg 9 removes the behaviour. Await them one
 * after another (or write one statement). Separate transactions are fine: each has its own client.
 *
 * A transaction variable is a binding named `tx` or `trx`, a parameter annotated `Tx`, or the first
 * parameter of a callback to any `with*Tx` entry (TX_ENTRIES).
 * Known limit (a lint guard, not a proof): a transaction that is aliased (`const t = tx`) or
 * named something else and not annotated is not tracked, and neither is an array built in a
 * variable and passed to Promise.all. Integration runs catch those, and pg 9 will make them errors. Two array elements that reference the same
 * such binding, a spread of one, or a `.map` callback that uses one declared outside it, are
 * reported. Arguments that are not array literals or `.map` calls cannot be analysed and pass.
 */
const FUNCTIONS = new Set(['all', 'allSettled', 'race']);
const TX_NAMES = new Set(['tx', 'trx']);
const TX_TYPES = /^:?\s*Tx\b/u;
/** Every `with*Tx` the db package exports; a test keeps this in step with packages/db/src. */
export const TX_ENTRIES = new Set([
  'withAnalyticsTx',
  'withClaimTx',
  'withEmployerTx',
  'withGlobalReadTx',
  'withGuestTx',
  'withStartCountTx',
  'withOpsTx',
  'withStaffTx',
  'withSupportTx',
  'withSystemTx',
  'withUserTx',
  'withVerifierTx',
  'withListingTx',
]);

function calleeName(callee) {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed) return callee.property.name;
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow Promise.all/allSettled/race over queries on one transaction' },
    messages: {
      concurrent:
        "Promise.{{fn}} starts several queries on the transaction '{{name}}'; node-postgres queues them on one client. Await them one after another.",
    },
    schema: [],
  },
  create(context) {
    const source = context.sourceCode;

    const isTxVariable = (variable) =>
      variable.defs.some((def) => {
        if (TX_NAMES.has(def.name.name)) return true;
        const annotation = def.name.typeAnnotation;
        if (annotation && TX_TYPES.test(source.getText(annotation))) return true;
        const fn = def.node;
        return (
          def.type === 'Parameter' &&
          fn.params[0] === def.name &&
          fn.parent?.type === 'CallExpression' &&
          fn.parent.arguments.includes(fn) &&
          TX_ENTRIES.has(calleeName(fn.parent.callee) ?? '')
        );
      });

    /** Every transaction variable referenced anywhere inside `node`. */
    const txVariablesIn = (node) => {
      const found = new Set();
      const walk = (n) => {
        if (n === null || typeof n !== 'object') return;
        if (Array.isArray(n)) {
          n.forEach(walk);
          return;
        }
        if (typeof n.type !== 'string') return;
        if (n.type === 'Identifier') {
          const ref = source.getScope(n).references.find((r) => r.identifier === n);
          if (ref?.resolved && isTxVariable(ref.resolved)) found.add(ref.resolved);
          return;
        }
        for (const key of Object.keys(n)) if (key !== 'parent') walk(n[key]);
      };
      walk(node);
      return found;
    };

    const declaredInside = (variable, node) =>
      variable.defs.some(
        (d) => d.name.range[0] >= node.range[0] && d.name.range[1] <= node.range[1],
      );

    return {
      CallExpression(node) {
        const c = node.callee;
        if (
          c.type !== 'MemberExpression' ||
          c.computed ||
          c.object.type !== 'Identifier' ||
          c.object.name !== 'Promise' ||
          !FUNCTIONS.has(c.property.name)
        )
          return;
        const arg = node.arguments[0];
        if (!arg) return;
        const fn = c.property.name;
        const report = (variable) =>
          context.report({
            node,
            messageId: 'concurrent',
            data: { fn, name: variable.name },
          });

        if (arg.type === 'ArrayExpression') {
          const counts = new Map();
          for (const el of arg.elements) {
            if (el === null) continue;
            const vars = txVariablesIn(el.type === 'SpreadElement' ? el.argument : el);
            for (const v of vars)
              counts.set(v, (counts.get(v) ?? 0) + (el.type === 'SpreadElement' ? 2 : 1));
          }
          for (const [v, n] of counts) if (n >= 2) return report(v);
        } else if (
          arg.type === 'CallExpression' &&
          arg.callee.type === 'MemberExpression' &&
          !arg.callee.computed &&
          arg.callee.property.name === 'map'
        ) {
          const cb = arg.arguments[0];
          if (cb && (cb.type === 'ArrowFunctionExpression' || cb.type === 'FunctionExpression')) {
            for (const v of txVariablesIn(cb.body)) if (!declaredInside(v, cb)) return report(v);
          }
        }
      },
    };
  },
};
