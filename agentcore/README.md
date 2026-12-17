# ironbear-agentcore
AWS AgentCore setup and configuration.

Stands up an Amazon Bedrock AgentCore Gateway (MCP) with JWT inbound auth against an existing Cognito user pool, using AWS SAM, plus the infrastructure every AgentCore app shares: one ECR repository per container app and an artifacts bucket.

## Layout
```
template.yaml                         # root stack: nested-stack wiring only
infrastructure/agentcore-gateway.yaml # gateway IAM role, policy engine (LOG_ONLY), Gateway with response streaming
infrastructure/gateway-logs.yaml      # CloudWatch log group + vended log delivery (APPLICATION_LOGS)
infrastructure/ecr-repository.yaml    # one ECR repository; the root creates one stack per AppRepositories entry (Fn::ForEach)
infrastructure/artifacts-bucket.yaml  # shared S3 bucket for app-generated files
samconfig.toml                        # deploy config (copy from samconfig.toml.example)
```

## Prerequisites
AWS SAM CLI, Node 24, AWS credentials for a region where AgentCore is available.

## Commands
```
sam validate --lint
sam build --language-extensions
sam deploy --language-extensions
```

`--language-extensions` is required: the root template uses `Fn::ForEach` (the `AWS::LanguageExtensions` transform)
to create one ECR stack per app, and SAM CLI only expands it locally with that flag (SAM CLI 1.175.0 or later).

Cognito is not provisioned here. Set `CognitoDiscoveryUrl` and `CognitoClientId` (your existing user pool and app client) in `samconfig.toml`.

Gateway logs go to `/aws/vendedlogs/bedrock-agentcore/gateway/APPLICATION_LOGS/<GatewayName>` (retention set by `LogRetentionInDays`). The policy engine starts empty in `LOG_ONLY` mode; add Cedar policies, review the decisions in the gateway logs, then set `PolicyEngineMode=ENFORCE`.

Stack outputs: `GatewayUrl`, `GatewayId`, `PolicyEngineId`, `LogGroupArn`, `ArtifactsBucketName`, `ArtifactsBucketArn`.

## Shared ECR repositories and artifacts bucket
- **ECR:** each name in `AppRepositories` (comma-separated, lowercase letters and digits only) gets a nested
  stack `Ecr<app>Stack` (`infrastructure/ecr-repository.yaml`) with the repository `ironbear-agentcore/<app>`: scan on push, keeps the last 10 images. To add a container app, append its
  name and redeploy this stack before deploying the app. Removing a name deletes that repository and its images,
  and fails while the app's stack still imports it.
- **Artifacts bucket:** `ironbear-agentcore-artifacts-<account>`, private, SSE-S3, HTTPS only, objects expire after
  `ArtifactRetentionDays` (default 7). It is `Retain`. Each app writes under its own `<app>/` prefix and scopes its
  role to that prefix.

## Calling the gateway
Get a token from your existing Cognito app client, then send MCP requests to `GatewayUrl` with `Authorization: Bearer <token>`.

## Adding a tool target from another repo
This stack exports:

| Export | Use |
|---|---|
| `ironbear-agentcore-gatewayid` | `GatewayIdentifier` on the target |
| `ironbear-agentcore-gatewayarn` | scoping conditions |
| `ironbear-agentcore-gatewayrolearn` | principal in the Lambda permission |
| `ironbear-agentcore-gatewayurl` | clients / smoke tests |
| `ironbear-agentcore-policyengineid` / `-policyenginearn` | attaching Cedar policies |
| `ironbear-agentcore-ecr-<app>-uri` / `-arn` | runtime container image and ECR pull permission, one pair per app |
| `ironbear-agentcore-artifactsbucketname` / `-artifactsbucketarn` | writing app files under `<app>/` |

The gateway role has no blanket invoke rights. Each consumer grants it access on its own function:

```yaml
# consumer template.yaml
Resources:
  GatewayInvokePermission:
    Type: AWS::Lambda::Permission
    Properties:
      FunctionName: !Ref MyToolFunction
      Action: lambda:InvokeFunction
      Principal:
        Fn::ImportValue: ironbear-agentcore-gatewayrolearn

  MyToolTarget:
    Type: AWS::BedrockAgentCore::GatewayTarget
    DependsOn: GatewayInvokePermission
    Properties:
      Name: my-tool
      GatewayIdentifier:
        Fn::ImportValue: ironbear-agentcore-gatewayid
      # TargetConfiguration (Lambda ARN + tool schema) and
      # CredentialProviderConfigurations (gateway IAM role) go here.
```

Export names are a contract: they can't be renamed or removed while any consumer stack imports them.
