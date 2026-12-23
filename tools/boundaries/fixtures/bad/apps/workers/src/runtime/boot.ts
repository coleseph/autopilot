// Bad: production worker code importing the scripted model answers statically.
import { RESPONDERS } from '../../../../fixtures/llm-script/src/index.js';

export const responders = RESPONDERS;
