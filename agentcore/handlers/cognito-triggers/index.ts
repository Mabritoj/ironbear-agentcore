import { randomUUID } from 'crypto';
import type { CustomMessageTriggerEvent } from 'aws-lambda';
import { logger, runWithCorrelationId, traceRequest } from './util/logger.js';
import { handleSignInCodeMessage } from './orchestrators/handleSignInCodeMessage.js';

/**
 * Entry point for the user pool's CustomMessage trigger. Only the sign-in code
 * email is customised; for every other trigger source the event goes back
 * unchanged, so Cognito sends its default message. An error is logged and
 * re-thrown, which makes Cognito fail the flow.
 */
export const handler = (event: CustomMessageTriggerEvent): Promise<CustomMessageTriggerEvent> => {
  // Cognito trigger events carry no request ID (and no headers), so each
  // invocation gets a new one. Every log line of the invocation carries it.
  const correlationId = randomUUID();
  return runWithCorrelationId(correlationId, () =>
    traceRequest(logger, { triggerSource: event.triggerSource }, () => dispatch(correlationId, event)),
  );
};

async function dispatch(correlationId: string, event: CustomMessageTriggerEvent): Promise<CustomMessageTriggerEvent> {
  try {
    if (event.triggerSource === 'CustomMessage_Authentication') {
      return await handleSignInCodeMessage(correlationId, event);
    }

    logger.info('No custom handling for trigger source, using Cognito default', {
      triggerSource: event.triggerSource,
    });
    return event;
  } catch (err) {
    logger.error('Cognito trigger failed', {
      triggerSource: event.triggerSource,
      errorName: (err as Error)?.name,
      errorMessage: (err as Error)?.message,
    });
    throw err;
  }
}
