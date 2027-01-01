/** The closed lists of stages: of an interview pack, and of an application an employer received. */
import { z } from 'zod';

/** T-601 interview stages (mirrors packages/core coach STAGES; a core test keeps them equal). */
export const PREP_STAGES = [
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'onsite',
  'unknown',
] as const;
export const PrepStageSchema = z.enum(PREP_STAGES);
export type PrepStage = z.infer<typeof PrepStageSchema>;

/** The hiring stages an employer can give an application it received in the app (T-969 section 6). */
export const EMPLOYER_STAGES = ['reviewing', 'interview', 'offer', 'rejected'] as const;
export const EmployerStageSchema = z.enum(EMPLOYER_STAGES);
export type EmployerStage = z.infer<typeof EmployerStageSchema>;
