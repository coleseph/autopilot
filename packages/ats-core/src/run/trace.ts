/**
 * Fill traces (T-405, TM-RUN-04). A trace records which field got which kind of action and how
 * it went, never a value. Screenshots mask every S2/S3 field and every file input.
 */
export type TraceOutcome =
  | 'filled'
  | 'fell_back'
  | 'hidden_field'
  | 'field_missing'
  | 'ambiguous_field'
  | 'option_missing'
  | 'error';

export interface TraceEvent {
  readonly at: number;
  readonly step: number;
  readonly signature: string;
  readonly op: string;
  readonly sensitivity: string;
  readonly outcome: TraceOutcome;
}

export interface FillTrace {
  readonly traceId: string;
  readonly runtime: 'extension' | 'playwright';
  readonly events: TraceEvent[];
  readonly challenges: string[];
  readonly screenshots: { readonly label: string; readonly bytes: number }[];
}

export function newTrace(traceId: string, runtime: FillTrace['runtime']): FillTrace {
  return { traceId, runtime, events: [], challenges: [], screenshots: [] };
}
