import type { CustomMessageTriggerEvent } from 'aws-lambda';
import { SIGN_IN_CODE_SUBJECT, buildSignInCodeEmail } from '../util/signInCodeEmail.js';
import { logger, traceAsync } from '../util/logger.js';

/**
 * Cognito CustomMessage trigger, triggerSource CustomMessage_Authentication
 * (the EMAIL_OTP sign-in code).
 *
 * Replaces Cognito's default email with the branded one. The code itself is
 * never seen here: the message carries Cognito's placeholder, which Cognito
 * fills in when it sends. Without a placeholder there is nowhere for the code
 * to go, so the event goes back unchanged and Cognito sends its own email.
 */
export const handleSignInCodeMessage = traceAsync(logger, 'orchestrator', 'handleSignInCodeMessage', async (
  correlationId: string,
  event: CustomMessageTriggerEvent,
): Promise<CustomMessageTriggerEvent> => {
  const { codeParameter } = event.request;
  if (typeof codeParameter !== 'string' || codeParameter.trim() === '') {
    logger.error('No code placeholder in the sign-in event, using Cognito default');
    return event;
  }

  logger.info('Building branded sign-in code email');

  event.response.emailSubject = SIGN_IN_CODE_SUBJECT;
  event.response.emailMessage = buildSignInCodeEmail(codeParameter);

  return event;
});
