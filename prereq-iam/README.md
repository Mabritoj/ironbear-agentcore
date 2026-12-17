# Prerequisite IAM: CloudFormation execution roles (manual, out-of-band)

`sam deploy --role-arn <role>` makes CloudFormation assume that role to create the stack's resources.
This folder holds two such roles, one per stack, so neither can touch the other's resources:

| Role | Folder | Deploys | Used by | Statements |
|---|---|---|---|---|
| App deploy role | `app-deploy-role/` | `agentcore/template.yaml`: gateway, policy engine, log delivery, shared ECR repositories, artifacts bucket | the pipeline's Deploy stage (`CfnDeployRoleArn`), or `role_arn` in `agentcore/samconfig.toml` for a manual deploy | `AgentCore*` |
| Pipeline deploy role | `pipeline-deploy-role/` | `codepipeline/template.yaml`: the pipeline, CodeBuild projects and their roles, artifact bucket | a human running `sam deploy` in `codepipeline/` (`role_arn` in `codepipeline/samconfig.toml`) | `Pipeline*` |

Each role's `trust-policy.json` lets only `cloudformation.amazonaws.com` assume it, only from this account
(`aws:SourceAccount`) and only on behalf of its own stack (`aws:SourceArn`):

- App deploy role: `stack/<STACK_NAME>/*` plus its nested stacks (`<STACK_NAME>-AgentCoreGatewayStack-*`,
  `-GatewayLogsStack-*`, `-Ecr*Stack-*`, `-ArtifactsBucketStack-*`). Nested stacks assume the role under
  their own stack ARN, so each must be listed. The list is the same as `AgentCoreCloudFormationStackOps`.
- Pipeline deploy role: `stack/<PIPELINE_STACK_NAME>/*` only.

So `sam deploy --role-arn <app role>` against any other stack name fails at role assumption (the stack event
says the role "is invalid or cannot be assumed"), even for someone allowed to pass the role.
**When you add a nested stack to `agentcore/template.yaml`, add its ARN pattern to both the trust policy and
`AgentCoreCloudFormationStackOps`, and re-run `update-assume-role-policy` as well as `put-role-policy`.**

## Why these are not in `codepipeline/template.yaml`

Everything else in `codepipeline/` is deployed by the pipeline it defines, or by someone running
`sam deploy` against `codepipeline/template.yaml` using the latest checked-in source, so its
permissions are ultimately controlled by whatever is merged into this repo.

These roles intentionally break that chain. They are created and updated **only** by a human running
AWS CLI commands directly, using their own credentials. No buildspec or automation in this repo creates
or changes them.

The result: `CodeBuildDeployRole` only holds `iam:PassRole` on the app deploy role plus the handful of
permissions it needs to call CloudFormation and S3 directly. It cannot call `iam:CreateRole`,
`bedrock-agentcore:*`, etc. itself - only CloudFormation, assuming the app deploy role, can.
Even a compromised buildspec is limited to "ask CloudFormation to deploy the app stack's template", and
the app deploy role cannot change the pipeline, its CodeBuild projects or their roles.

## Placeholders

Substitute every `<PLACEHOLDER>` in each folder's files before use:

| Placeholder | In | Value | Where to find it |
|---|---|---|---|
| `<ACCOUNT_ID>` | both, trust included | Target AWS account ID | `aws sts get-caller-identity --query Account --output text` |
| `<REGION>` | both, trust included | Target AWS region | `us-east-1` |
| `<SAM_ARTIFACTS_BUCKET>` | both | SAM package bucket | pipeline `SamArtifactsBucketName` |
| `<STACK_NAME>` | app (permissions and trust) | App stack name | `agentcore/samconfig.toml` `stack_name` / pipeline `StackName` |
| `<APP_DEPLOY_ROLE_NAME>` | app | The app deploy role's own name | the name you pass to `create-role` below |
| `<PIPELINE_STACK_NAME>` | pipeline (permissions and trust) | Pipeline stack name | `codepipeline/samconfig.toml` `stack_name` |
| `<PROJECT_SHORT_NAME>` | pipeline | Pipeline `ProjectShortName` | `codepipeline/samconfig.toml` (default `ironbear-agentcore`) |
| `<GITHUB_CONNECTION_ARN>` | pipeline | CodeConnections ARN | pipeline `GitHubConnectionArn` |

## Scope notes: app deploy role

**Nested stacks need their own ARN entries.** The app stack declares `AgentCoreGatewayStack`,
`GatewayLogsStack`, `Ecr<app>Stack` (one per `AppRepositories` entry) and `ArtifactsBucketStack`, which
CloudFormation names `{parent}-{logicalId}-{random}`. They are listed individually rather than as
`<STACK_NAME>-*`, which would also match the pipeline's own stack if it shares the prefix.

**Nested stacks also require self-PassRole.** The nested stacks inherit this role's identity, and a role
that creates a stack with nested stacks must hold `iam:PassRole` on itself (`AgentCorePassRoleToNestedStacks`).
Update that statement if you rename the role.

**`AgentCoreCloudFormationSamTransform` is required** because `template.yaml` declares
`Transform: AWS::Serverless-2016-10-31`. It also covers `AWS::LanguageExtensions`, which the template uses
for `Fn::ForEach` over `AppRepositories`.

**AgentCore is scoped by account and region, not by resource.** `bedrock-agentcore:*` on
`arn:aws:bedrock-agentcore:<REGION>:<ACCOUNT_ID>:*` covers the gateway and policy engine. Tighten it once
the first deploy has shown which actions are used.

**The gateway role name is fixed.** `AgentCoreGatewayRole` and `AgentCorePassGatewayRoleToAgentCore` name
`ironbear-agentcore-gateway-<REGION>`, matching `RoleName` in `agentcore/infrastructure/agentcore-gateway.yaml`.
Update both if that name changes.

**ECR and the artifacts bucket.** `AgentCoreEcrRepositories` is scoped to `repository/ironbear-agentcore/*` and
`AgentCoreArtifactsBucket` to the one bucket name.

**Log delivery actions use `Resource: "*"`** for `DescribeLogGroups`, `PutResourcePolicy` and
`AllowVendedLogDeliveryForResource`, which do not support resource-level scoping.

## Scope notes: pipeline deploy role

**Roles it may create are named, not wildcarded.** `PipelineRoles` covers exactly
`<PROJECT_SHORT_NAME>-codebuild`, `-codebuild-deploy` and `-pipeline`, and `PipelinePassCodeBuildRoles` /
`PipelinePassPipelineRole` only pass them to CodeBuild and CodePipeline. It cannot create or change the app
deploy role, so a change to the pipeline template cannot widen what CloudFormation may do in the app stack.

**No self-PassRole or transform statement** is needed: the pipeline template has no nested stacks and no
`Transform`.

## One-time setup (per AWS account)

The role names below are suggestions; use the same names in the placeholders.

```bash
cd prereq-iam

# App deploy role
aws iam create-role --role-name ironbear-agentcore-cfn-app \
  --assume-role-policy-document file://app-deploy-role/trust-policy.json
aws iam put-role-policy --role-name ironbear-agentcore-cfn-app \
  --policy-name ironbear-agentcore-cfn-app-permissions \
  --policy-document file://app-deploy-role/permissions-policy.json
aws iam get-role --role-name ironbear-agentcore-cfn-app --query Role.Arn --output text

# Pipeline deploy role
aws iam create-role --role-name ironbear-agentcore-cfn-pipeline \
  --assume-role-policy-document file://pipeline-deploy-role/trust-policy.json
aws iam put-role-policy --role-name ironbear-agentcore-cfn-pipeline \
  --policy-name ironbear-agentcore-cfn-pipeline-permissions \
  --policy-document file://pipeline-deploy-role/permissions-policy.json
aws iam get-role --role-name ironbear-agentcore-cfn-pipeline --query Role.Arn --output text
```

Put the ARNs in:

- `codepipeline/samconfig.toml`: `role_arn = "<pipeline deploy role ARN>"` and
  `CfnDeployRoleArn=<app deploy role ARN>` in `parameter_overrides`.
- `agentcore/samconfig.toml` (manual app deploys only): `role_arn = "<app deploy role ARN>"`.

**Expect to iterate.** The first deploy may surface a missing permission; the stack event names the
exact action. Add it to the role for that stack and re-run its `put-role-policy`. If the first deploy instead
fails because the role cannot be assumed, check that `<STACK_NAME>` / `<PIPELINE_STACK_NAME>` in the trust
policy match the deployed stack name exactly.

## Moving from the single combined role

Earlier versions of this folder had one role with both sets of statements. To move over: create both roles
above, deploy the pipeline stack with the new `role_arn` and `CfnDeployRoleArn`, run the pipeline once, then
delete the old role (`aws iam delete-role-policy`, `aws iam delete-role`).

CloudFormation remembers the role a stack was last deployed with and uses it for later operations, including
deletes, until a deploy names a different one. Delete the old role only after both stacks have been deployed
with their new role.

## Updating permissions later

Update the folder's `permissions-policy.json` and re-run that role's `put-role-policy`. For a trust change,
update `trust-policy.json` and run
`aws iam update-assume-role-policy --role-name <role> --policy-document file://<folder>/trust-policy.json`. Do this
deliberately, by hand, after reviewing the diff - never as part of an automated pipeline step.
