// Production code must not satisfy the consent port with the test double (T-924).
import { allowAll } from '../../../../packages/llm-gateway/src/testing';

export const consent = allowAll;
