/**
 * A Babel plugin for release builds (T-911 R12): it removes every `console.<method>(...)` call.
 * A call used as a statement is deleted; one used as a value becomes `undefined`, so the code
 * around it still runs. Written here instead of taking the unmaintained transform-remove-console.
 */
module.exports = function removeConsole({ types: t }) {
  return {
    name: 'autopilot-remove-console',
    visitor: {
      CallExpression(path) {
        const callee = path.get('callee');
        if (!callee.isMemberExpression()) return;
        const object = callee.get('object');
        if (!object.isIdentifier({ name: 'console' }) || path.scope.hasBinding('console')) return;
        if (path.parentPath.isExpressionStatement()) path.parentPath.remove();
        else path.replaceWith(t.identifier('undefined'));
      },
    },
  };
};
