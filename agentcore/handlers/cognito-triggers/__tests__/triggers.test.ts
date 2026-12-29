import fs from 'fs';
import path from 'path';
import type { CustomMessageTriggerEvent } from 'aws-lambda';
import { handler } from '../index.js';
import { logger } from '../util/logger.js';
import * as email from '../util/signInCodeEmail.js';

/** The whole email, for the placeholder `{####}`. */
const FIXTURE = fs.readFileSync(path.join(__dirname, 'sign-in-code-email.fixture.html'), 'utf8');

function triggerEvent(triggerSource: string, codeParameter = '{####}'): CustomMessageTriggerEvent {
  return {
    version: '1',
    region: 'us-east-1',
    userPoolId: 'us-east-1_test',
    userName: 'test-user',
    callerContext: { awsSdkVersion: 'test', clientId: 'test-client' },
    triggerSource,
    request: { userAttributes: {}, codeParameter, linkParameter: '', usernameParameter: null, clientMetadata: {} },
    response: { smsMessage: null, emailMessage: null, emailSubject: null },
  } as unknown as CustomMessageTriggerEvent;
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('CustomMessage_Authentication (the sign-in code)', () => {
  test('sets the branded subject', async () => {
    const result = await handler(triggerEvent('CustomMessage_Authentication'));

    expect(result.response.emailSubject).toBe('Your IronBEAR sign-in code');
  });

  test('sends the approved email, to the letter (sign-in-code-email.fixture.html)', async () => {
    const result = await handler(triggerEvent('CustomMessage_Authentication'));

    expect(result.response.emailMessage).toBe(FIXTURE);
  });

  test('embeds Cognito\'s code placeholder verbatim, never a code of its own', async () => {
    const result = await handler(triggerEvent('CustomMessage_Authentication', '{####}'));

    expect(result.response.emailMessage!.match(/\{####\}/g)).toHaveLength(1);
  });

  test.each([[undefined], [null], [''], ['  ']])('without a code placeholder (%j), Cognito sends its own email, and it is logged as an error', async (codeParameter) => {
    const event = triggerEvent('CustomMessage_Authentication');
    event.request.codeParameter = codeParameter as string;
    const before = JSON.parse(JSON.stringify(event));
    const error = jest.spyOn(logger, 'error');

    const result = await handler(event);

    expect(result).toBe(event);
    expect(JSON.parse(JSON.stringify(result))).toEqual(before);
    expect(error).toHaveBeenCalledWith('No code placeholder in the sign-in event, using Cognito default');
  });

  test('leaves the SMS text to Cognito', async () => {
    const result = await handler(triggerEvent('CustomMessage_Authentication'));

    expect(result.response.smsMessage).toBeNull();
  });

  test('traces the trigger end to end around the email build', async () => {
    const info = jest.spyOn(logger, 'info');

    await handler(triggerEvent('CustomMessage_Authentication'));

    expect(info.mock.calls.map(([message]) => message)).toEqual([
      'Request started',
      'handleSignInCodeMessage started',
      'Building branded sign-in code email',
      'handleSignInCodeMessage finished',
      'Request completed',
    ]);
    expect(info.mock.calls[0][1]).toMatchObject({ triggerSource: 'CustomMessage_Authentication', layer: 'web' });
  });
});

describe('every other trigger source', () => {
  test.each([
    'CustomMessage_AdminCreateUser',
    'CustomMessage_ResendCode',
    'CustomMessage_ForgotPassword',
    'CustomMessage_UpdateUserAttribute',
    'CustomMessage_VerifyUserAttribute',
    'CustomMessage_SignUp',
  ])('%s goes back unchanged, so Cognito sends its default', async (source) => {
    const event = triggerEvent(source);
    const before = JSON.parse(JSON.stringify(event));

    const result = await handler(event);

    expect(result).toBe(event);
    expect(result).toEqual(before);
  });
});

test('an error while building the email is logged and re-thrown', async () => {
  jest.spyOn(email, 'buildSignInCodeEmail').mockImplementation(() => {
    throw new Error('template broke');
  });
  const error = jest.spyOn(logger, 'error');

  await expect(handler(triggerEvent('CustomMessage_Authentication'))).rejects.toThrow('template broke');

  expect(error).toHaveBeenCalledWith(
    'Cognito trigger failed',
    expect.objectContaining({ triggerSource: 'CustomMessage_Authentication', errorMessage: 'template broke' }),
  );
});
