import type { CloudFormationCustomResourceEvent, Context } from 'aws-lambda';
import { GetEmailIdentityCommand, SESv2Client } from '@aws-sdk/client-sesv2';

const ses = new SESv2Client({});

const POLL_INTERVAL_MS = 10_000;
/** Kept back from the function's timeout, so CloudFormation always gets an answer. */
const REPLY_MARGIN_MS = 30_000;

/**
 * CloudFormation custom resource that finishes once SES has verified a sending
 * domain. Cognito refuses to create a user pool that sends from an unverified
 * domain, and CloudFormation counts the domain as created before SES has seen
 * its DNS records, so the user pool has to wait for this.
 */
export const handler = async (event: CloudFormationCustomResourceEvent, context: Context): Promise<void> => {
  const domain = String(event.ResourceProperties.DomainName);
  let failure: string | undefined;

  // Nothing to undo on delete.
  if (event.RequestType !== 'Delete') {
    failure = await waitUntilVerified(domain, () => context.getRemainingTimeInMillis() - REPLY_MARGIN_MS);
  }

  console.log(JSON.stringify({ level: failure ? 'ERROR' : 'INFO', message: failure ?? 'Done', requestType: event.RequestType, domain }));
  await reply(event, `ses-verification-${domain}`, failure);
};

/** Returns undefined once the domain can send, or the reason it can't when time runs out. */
async function waitUntilVerified(domain: string, timeLeft: () => number): Promise<string | undefined> {
  let last = 'not checked';
  while (timeLeft() > 0) {
    try {
      const identity = await ses.send(new GetEmailIdentityCommand({ EmailIdentity: domain }));
      if (identity.VerifiedForSendingStatus) return undefined;
      last = `DKIM status ${identity.DkimAttributes?.Status ?? 'unknown'}`;
    } catch (error) {
      // Retried too: a role's new permissions can take a few seconds to apply.
      last = (error as Error).message;
    }
    console.log(JSON.stringify({ level: 'INFO', message: 'Not verified yet', domain, last }));
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  return `SES has not verified ${domain} yet (${last}). Check its DNS records, then deploy again.`;
}

async function reply(event: CloudFormationCustomResourceEvent, physicalResourceId: string, failure?: string): Promise<void> {
  const response = await fetch(event.ResponseURL, {
    method: 'PUT',
    // The URL is signed for an empty content type.
    headers: { 'content-type': '' },
    body: JSON.stringify({
      Status: failure ? 'FAILED' : 'SUCCESS',
      Reason: failure,
      // Unchanged on delete, so CloudFormation matches the answer to its request.
      PhysicalResourceId: event.RequestType === 'Delete' ? event.PhysicalResourceId : physicalResourceId,
      StackId: event.StackId,
      RequestId: event.RequestId,
      LogicalResourceId: event.LogicalResourceId,
    }),
  });
  if (!response.ok) throw new Error(`CloudFormation refused the answer: HTTP ${response.status}`);
}
