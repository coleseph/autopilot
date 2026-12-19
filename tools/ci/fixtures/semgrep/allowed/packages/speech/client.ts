import { TranscribeClient } from '@aws-sdk/client-transcribe';

export const client = () => new TranscribeClient({});
