import { notifyOffEnv, notifyOffSuite } from './__fixtures__/notify-off.js';

// Test and dev deliver to memory senders but still have no events queue.
notifyOffSuite(
  'test without the notify group',
  notifyOffEnv({ ENV: 'test', AUTOPILOT_ENV: 'test' }),
);
