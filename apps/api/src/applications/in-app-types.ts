/** A person's own press of Send (T-969 D5); the service is in in-app.ts. */
export interface InAppSendRequest {
  readonly clientKey: string;
  readonly draftVersion: number;
  readonly formVersionId: string;
  readonly approveCoverTemplate?: boolean | undefined;
  readonly confirmEmployer?: boolean | undefined;
}

export interface InAppSendService {
  send(
    userId: string,
    applicationId: string,
    input: InAppSendRequest,
  ): Promise<{ state: 'submitted'; sentAt: string }>;
}
