# ironbear-agentcore CodePipeline - setup runbook

CodePipeline (V2) that validates and deploys the SAM stack in `agentcore/` (the Cognito user pool, the
AgentCore Gateway, its log delivery, and the shared ECR repositories and artifacts bucket).

```
Source (GitHub) -> Verify -> Approve -> Deploy
                                          Deploy_Gateway  sam build + sam deploy of agentcore/template.yaml
```

- **Verify** lints the templates, type-checks and tests the functions, and runs `sam build`.
- **Approve** is automatic by default; set `EnableManualApproval=true` for a manual gate.
- **Deploy** runs `sam deploy` with `--role-arn <CfnDeployRoleArn>`, so CloudFormation (not the CodeBuild
  role) creates the user pool, gateway, policy engine, gateway role and log delivery.

`agentcore/samconfig.toml` is gitignored, so the pipeline passes every `sam deploy` setting explicitly from
the pipeline stack's parameters (`StackName`, `GatewayName`, `DomainName`, `HostedZoneId`,
`McpCallbackUrls`, `PolicyEngineMode`, `LogRetentionInDays`, `AppRepositories`, `ArtifactRetentionDays`, `SamArtifactsBucketName`, `CfnDeployRoleArn`). Keep them in line
with your local `agentcore/samconfig.toml`.

## Prerequisites

- AWS CLI v2 and SAM CLI, credentials for the target account.
- A CodeConnections connection to this GitHub repo in the target account/region, status `Available`
  (the GitHub handshake can only be completed in the console).
- An admin identity for Step 1. After that, a deploy-only IAM user is enough for `sam deploy` in this folder.
- An existing SAM package bucket (`SamArtifactsBucketName`).
- A Route53 hosted zone for the domain of the sign-in page and emails (`DomainName`, `HostedZoneId`). The
  domain itself needs an A record, which Cognito requires for a sign-in page on a subdomain.

## Step 1 - Create the IAM roles, policies and deploy user

Follow [`iam/README.md`](iam/README.md). It creates, by hand:

- **App deploy role** (`ironbear-agentcore-cfn-deployment`): the Deploy stage passes it to
  `sam deploy --role-arn` for the app stack. Its ARN goes in `CfnDeployRoleArn`.
- **Pipeline deploy role** (`ironbear-agentcore-codepipeline-cfn-deployment`): used when you deploy this
  pipeline stack yourself. Its ARN goes in `role_arn` in `codepipeline/samconfig.toml`.
- **Permissions boundaries** (`ironbear-agentcore-gateway-boundary-policy`, `ironbear-agentcore-auth-boundary-policy` and
  `ironbear-agentcore-codepipeline-boundary-policy`): the templates set them on the roles they create, so
  deploys fail without them.
- **An IAM user** that can deploy this pipeline stack and nothing else.

## Step 2 - Fill in `samconfig.toml`

```bash
cp samconfig.toml.example samconfig.toml
```

Replace every `<PLACEHOLDER>`.

## Step 3 - Deploy the pipeline stack

```bash
cd codepipeline
sam validate --lint --template-file template.yaml --region us-east-1
sam deploy
```

`confirm_changeset = true`, so review the changeset before accepting.

## Step 4 - First run

A push to the source branch starts the pipeline (`SourceDetectChanges=true`). To run it now, use an admin
identity (the deploy user can't start, approve or watch the pipeline):

```bash
aws codepipeline start-pipeline-execution --name ironbear-agentcore --region us-east-1
aws codepipeline get-pipeline-state --name ironbear-agentcore --region us-east-1 --query "stageStates[].{Stage:stageName,Status:latestExecution.status}" --output table
aws logs tail /aws/codebuild/ironbear-agentcore --follow --region us-east-1
```

The first run creates the app stack and exports the `ironbear-agentcore-*` values that consumer stacks
import. It can take 15 minutes longer than later runs, while SES verifies the sending domain. Then add your
user and connect your MCP client: see "Sign-in (Cognito)" in [`agentcore/README.md`](../agentcore/README.md).

## Switching an existing gateway to its own user pool

For a stack that was deployed with the old `CognitoDiscoveryUrl` and `CognitoClientId` parameters. Do these in order:

1. Publish the IAM changes: see "Add the sign-in policies" in [`iam/README.md`](iam/README.md).
2. In `codepipeline/samconfig.toml`, replace the two old parameters with `DomainName`, `HostedZoneId`
   and `McpCallbackUrls`, then run `sam deploy` in `codepipeline/`.
3. Merge to the pipeline's branch, which deploys the app stack.
4. Add your user, and reconnect every MCP client with the new `UserPoolClientId`. Tokens from the old pool stop
   working as soon as the gateway switches.

## Day-2 operations

- Change pipeline stages, compute or IAM by editing `template.yaml` and re-running `sam deploy`.
- Buildspecs under `infrastructure/buildspec/` need no redeploy: CodeBuild reads them from the source
  artifact at run time.
- Pause automatic deploys by redeploying with `SourceDetectChanges=false`; the pipeline then runs only
  on `start-pipeline-execution` or "Release change".
- Flip `PolicyEngineMode` to `ENFORCE` by changing the pipeline stack parameter and redeploying it, then
  re-running the pipeline.
- A **new nested stack** in `agentcore/template.yaml` must be added in four places: `CodeBuildDeployRole` in
  `template.yaml`, and `app-trust-policy.json`, `gateway-policy.json` and `codepipeline-boundary-policy.json`
  in `iam/`. They are listed by logical ID, never as a prefix wildcard.
- If a deploy fails on a permission, the stack event names the action. CloudFormation resource permissions
  belong to the deploy role for that stack (`iam/README.md` lists its policies). Permissions of a role this
  template creates belong in the template **and** in `iam/codepipeline-boundary-policy.json`.

## Teardown

This needs an admin identity: the deploy user can't delete stacks.

```bash
aws cloudformation delete-stack --stack-name ironbear-agentcore-pipeline --region us-east-1 \
  --role-arn arn:aws:iam::<YOUR_ACCOUNT_ID>:role/ironbear-agentcore-codepipeline-cfn-deployment
```

The artifact bucket and the CodeBuild log group are `DeletionPolicy: Retain` and survive on purpose.
The app stack (`ironbear-agentcore`) is separate; remove it with `sam delete`, after any consumer stacks
that import its exports. The execution roles, managed policies and IAM user are out-of-band; delete them by hand
after the stacks that use them are gone.
