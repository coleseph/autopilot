/**
 * autopilot/no-io-in-db-tx (T-102): no third-party I/O lexically inside a
 * withUserTx / withSystemTx callback. A transaction holds a connection and
 * row locks; a slow or hostile remote call inside it starves the pool and
 * widens the window in which tenant settings are live.
 *
 * Lexical only: callees in other functions are covered at runtime by
 * assertNotInDbTx() in I/O helpers, and by review.
 */
const TX_FUNCTIONS = new Set([
  'withUserTx',
  'withSystemTx',
  'withEmployerTx',
  'withVerifierTx',
  'withListingTx',
]);
const IO_CALLS = new Set(['fetch']);
const IO_MEMBERS = new Map([
  ['http', new Set(['request', 'get'])],
  ['https', new Set(['request', 'get'])],
  ['axios', null],
  ['undici', null],
  ['got', null],
]);

function calleeName(callee) {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed) return callee.property.name;
  return null;
}

function ioDescription(node) {
  const { callee } = node;
  if (callee.type === 'Identifier' && (IO_CALLS.has(callee.name) || IO_MEMBERS.has(callee.name)))
    return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed) {
    const obj = callee.object.type === 'Identifier' ? callee.object.name : null;
    const prop = callee.property.name;
    if (prop === 'fetch') return `${obj ?? '…'}.fetch`;
    if (obj !== null && IO_MEMBERS.has(obj)) {
      const allowed = IO_MEMBERS.get(obj);
      if (allowed === null || allowed.has(prop)) return `${obj}.${prop}`;
    }
  }
  return null;
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow third-party I/O inside withUserTx/withSystemTx callbacks' },
    messages: {
      io: '{{call}} is third-party I/O inside {{tx}}; do it before or after the transaction.',
    },
    schema: [],
  },
  create(context) {
    const stack = [];
    const isTxCallback = (fn) =>
      fn.parent?.type === 'CallExpression' &&
      fn.parent.arguments.includes(fn) &&
      TX_FUNCTIONS.has(calleeName(fn.parent.callee) ?? '');
    const enter = (fn) => {
      if (isTxCallback(fn)) stack.push(calleeName(fn.parent.callee));
    };
    const exit = (fn) => {
      if (isTxCallback(fn)) stack.pop();
    };
    return {
      ArrowFunctionExpression: enter,
      'ArrowFunctionExpression:exit': exit,
      FunctionExpression: enter,
      'FunctionExpression:exit': exit,
      CallExpression(node) {
        if (stack.length === 0) return;
        const call = ioDescription(node);
        if (call !== null)
          context.report({ node, messageId: 'io', data: { call, tx: stack[stack.length - 1] } });
      },
    };
  },
};
