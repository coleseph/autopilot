import { notifyOffEnv, notifyOffSuite } from './__fixtures__/notify-off.js';

notifyOffSuite('staging without the notify group', notifyOffEnv());
