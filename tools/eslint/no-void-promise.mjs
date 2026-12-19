/**
 * autopilot/no-void-promise (T-710, audit F-10): `void <promise>` silences no-floating-promises
 * while leaving a rejection unhandled, and an unhandled rejection takes the process down. In apps,
 * a promise may be voided only when it ends in `.catch(...)` (or is awaited instead).
 *
 * Needs type information; without it the rule does nothing, so it never guesses.
 */
function isCatchCall(node) {
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.property.name === 'catch'
  );
}

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow `void <promise>` unless the promise ends in .catch(...)' },
    messages: {
      uncaught:
        '`void` hides a floating promise whose rejection would be unhandled. Await it, or end the chain in .catch(...) and log the error.',
    },
    schema: [],
  },
  create(context) {
    const services = context.sourceCode.parserServices;
    const checker = services?.program?.getTypeChecker();
    if (!checker || !services.esTreeNodeToTSNodeMap) return {};
    const isPromise = (node) => {
      const type = checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node));
      const parts = type.isUnion() ? type.types : [type];
      return parts.some((t) => t.getSymbol()?.getName() === 'Promise');
    };
    return {
      UnaryExpression(node) {
        if (node.operator !== 'void') return;
        const arg = node.argument;
        if (isCatchCall(arg)) return;
        if (isPromise(arg)) context.report({ node, messageId: 'uncaught' });
      },
    };
  },
};
