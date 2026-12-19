import { z } from 'zod';
import { defineContract } from '../route';

/** Served only when ENV !== 'prod' (T-108 S3). */
export const openapiDoc = defineContract({
  id: 'meta.openapi',
  method: 'GET',
  path: '/openapi.json',
  response: z.looseObject({}),
  auth: { kind: 'public' },
});
