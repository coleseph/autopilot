/**
 * The label on evidence that is not a job (T-844): a class project, a course or volunteering. Left
 * out for a job. Mirrors packages/core `EvidenceKind` (the gateway does not import core).
 */
import * as z from 'zod/v4';

export const evidenceKind = () => z.enum(['project', 'education', 'volunteer']).optional();
