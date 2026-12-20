/**
 * `lambda:Invoke` for the break-glass broker (T-701 part 1c). Sends the JSON payload, refuses a
 * function error, and returns the parsed JSON body for createLambdaBroker to validate strictly.
 * Error messages carry no payload or response content.
 */
import { InvokeCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import type { BrokerInvoke } from './breakglass-lambda.js';

export function createLambdaInvoke(
  lambda: Pick<LambdaClient, 'send'>,
  functionName: string,
): BrokerInvoke {
  return async (payload) => {
    const res = await lambda.send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'RequestResponse',
        Payload: new TextEncoder().encode(JSON.stringify(payload)),
      }),
    );
    if (res.FunctionError !== undefined) throw new Error('break-glass broker failed');
    if (res.Payload === undefined) throw new Error('break-glass broker returned nothing');
    try {
      return JSON.parse(new TextDecoder().decode(res.Payload)) as unknown;
    } catch {
      throw new Error('break-glass broker returned non-JSON');
    }
  };
}
