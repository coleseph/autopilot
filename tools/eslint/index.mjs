import noIoInDbTx from './no-io-in-db-tx.mjs';
import noVoidPromise from './no-void-promise.mjs';

/** Local ESLint rules for Autopilot. */
export default { rules: { 'no-io-in-db-tx': noIoInDbTx, 'no-void-promise': noVoidPromise } };
