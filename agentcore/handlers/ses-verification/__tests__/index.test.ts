import type { CloudFormationCustomResourceEvent, Context } from 'aws-lambda';
import { GetEmailIdentityCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { mockClient } from 'aws-sdk-client-mock';
import { handler } from '../index.js';

const ses = mockClient(SESv2Client);
let put: jest.SpyInstance;

const event = (RequestType: 'Create' | 'Update' | 'Delete', PhysicalResourceId?: string) =>
  ({
    RequestType,
    PhysicalResourceId,
    ResponseURL: 'https://cloudformation.example/answer',
    StackId: 'stack',
    RequestId: 'request',
    LogicalResourceId: 'SesVerification',
    ResourceProperties: { ServiceToken: 'arn', DomainName: 'example.com' },
  }) as unknown as CloudFormationCustomResourceEvent;

const context = (ms: number) => {
  const end = Date.now() + ms;
  return { getRemainingTimeInMillis: () => end - Date.now() } as Context;
};

const answer = () => JSON.parse(put.mock.calls[0][1].body);

beforeEach(() => {
  ses.reset();
  jest.useFakeTimers();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  put = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('waits through errors and a pending domain, then succeeds', async () => {
  ses
    .on(GetEmailIdentityCommand, { EmailIdentity: 'example.com' })
    .rejectsOnce(new Error('AccessDenied'))
    .resolvesOnce({ VerifiedForSendingStatus: false, DkimAttributes: { Status: 'PENDING' } })
    .resolves({ VerifiedForSendingStatus: true });

  const done = handler(event('Create'), context(900_000));
  await jest.advanceTimersByTimeAsync(20_000);
  await done;

  expect(ses.calls()).toHaveLength(3);
  expect(put).toHaveBeenCalledTimes(1);
  expect(answer()).toEqual({
    Status: 'SUCCESS',
    PhysicalResourceId: 'ses-verification-example.com',
    StackId: 'stack',
    RequestId: 'request',
    LogicalResourceId: 'SesVerification',
  });
});

test('reports a failure before the function itself times out', async () => {
  ses.on(GetEmailIdentityCommand).resolves({ VerifiedForSendingStatus: false, DkimAttributes: { Status: 'PENDING' } });

  const done = handler(event('Update', 'ses-verification-example.com'), context(900_000));
  await jest.advanceTimersByTimeAsync(880_000);
  await done;

  expect(answer()).toMatchObject({ Status: 'FAILED', Reason: expect.stringContaining('DKIM status PENDING') });
});

test('a delete succeeds at once and keeps its physical ID', async () => {
  await handler(event('Delete', 'some-id'), context(900_000));

  expect(ses.calls()).toHaveLength(0);
  expect(answer()).toMatchObject({ Status: 'SUCCESS', PhysicalResourceId: 'some-id' });
});

test('throws if CloudFormation refuses the answer', async () => {
  put.mockResolvedValue(new Response(null, { status: 403 }));

  await expect(handler(event('Delete', 'some-id'), context(900_000))).rejects.toThrow('HTTP 403');
});
