# ironbear-agentcore
AWS AgentCore setup and configuration.

Stands up an Amazon Bedrock AgentCore Gateway (MCP) with its own Cognito user pool for sign-in, using AWS SAM, plus the infrastructure every AgentCore app shares: one ECR repository per container app and an artifacts bucket.

## Layout
```
template.yaml                         # root stack: nested stacks, plus one ECR repository per AppRepositories entry (Fn::ForEach)
infrastructure/ses.yaml               # SES sending domain and its DNS records
infrastructure/cognito.yaml           # IronBEAR user pool, sign-in page and the app client MCP clients use
handlers/cognito-triggers/            # brands the sign-in code email
handlers/ses-verification/            # holds the deploy until SES has verified the domain
infrastructure/agentcore-gateway.yaml # gateway IAM role, policy engine, Gateway with response streaming, its domain (CloudFront)
infrastructure/gateway-logs.yaml      # CloudWatch log group + vended log delivery (APPLICATION_LOGS)
infrastructure/artifacts-bucket.yaml  # shared S3 bucket for app-generated files
samconfig.toml                        # deploy config (copy from samconfig.toml.example)
```

## Prerequisites
AWS SAM CLI, Node 24, AWS credentials for a region where AgentCore is available, and a Route53 hosted zone for the
domain the sign-in emails come from. The policies in `codepipeline/iam/` must exist first.

## Commands
```
npm ci
npm run typecheck
npm test
sam validate --lint
sam build --language-extensions
sam deploy --language-extensions
```

`sam build` bundles the functions with esbuild. `npm ci` installs it, so put `node_modules/.bin` on your `PATH`, or use
`npm run build` and `npm run deploy`, which do that for you.

`--language-extensions` is required: the root template uses `Fn::ForEach` (the `AWS::LanguageExtensions` transform)
to create one ECR repository per app, and SAM CLI only expands it locally with that flag (SAM CLI 1.175.0 or later).

## Sign-in (Cognito)
The stack creates the IronBEAR user pool (`ironbear-users`) and points the gateway at it. Sign-in is passwordless: the
sign-in page, `https://sso.<DomainName>`, emails a code from `no-reply@<DomainName>`, and `handlers/cognito-triggers/` brands that email.

| Parameter | Value |
|---|---|
| `DomainName` | Domain the emails come from and the sign-in page sits under, e.g. `ironbear.dev`. It needs an A record of its own, which Cognito checks |
| `HostedZoneId` | Its Route53 hosted zone. The stack adds three DKIM records, `mail.<DomainName>` (MX and SPF) and `_dmarc.<DomainName>` for email, and `sso.<DomainName>` plus its certificate check for the sign-in page, and the same for the gateway at `mcp.<DomainName>`. The deploy fails if one of them already exists |
| `McpCallbackUrls` | OAuth redirect URLs of the MCP clients allowed to sign in, comma-separated, exact match. Defaults to Claude's |

Cognito won't create a user pool that sends from an unverified domain, so the first deploy waits up to 15 minutes for SES
to verify it. If it isn't verified by then the deploy fails and rolls back; deploy again.

An AWS account that is still in the SES sandbox can only send to verified addresses.

### Add a user
Self sign-up is off. Create each user, without a password:

```bash
aws cognito-idp admin-create-user \
  --user-pool-id <UserPoolId output> \
  --username you@example.com \
  --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true \
  --message-action SUPPRESS
```

### Connect an MCP client
In Claude, add a custom connector with the `ConnectorUrl` output as its URL and, under the advanced settings, the
`UserPoolClientId` output as the OAuth client ID. Leave the client secret empty: the client is public and uses PKCE.
Enter the URL exactly as the output shows it: Cognito only issues a token for that exact address.

Another MCP client needs its redirect URL added to `McpCallbackUrls`. A client that runs on your computer has to use a
fixed port, because Cognito compares the whole URL.

### The gateway's address
Clients connect to `https://mcp.<DomainName>/mcp`. AWS doesn't serve custom domains for a gateway, so CloudFront passes
requests on to the gateway's own `amazonaws.com` address, and `DomainOverride` makes the gateway name this domain when a
client signs in.

- **Slow tools:** CloudFront gives up when the gateway sends nothing for 120 seconds. A tool that streams progress can
  run longer, because each piece restarts the clock. AWS raises the limit on request.
- **Icon:** `/favicon.ico` comes from the website at `https://<DomainName>`.
- **The old address still answers**, with the same sign-in check, but it sends clients to this domain to sign in. A client
  set up with it has to be added again with the new one.

### MCP versions
The gateway accepts the MCP versions listed under `SupportedVersions` in `infrastructure/agentcore-gateway.yaml`, and
rejects others with HTTP 400 (`Unsupported protocol version` in its log). Clients try their newest version first, so a
missing one shows up as client errors even when the client then falls back and works.

## Logs and policy engine

Gateway logs go to `/aws/vendedlogs/bedrock-agentcore/gateway/APPLICATION_LOGS/<GatewayName>` (retention set by `LogRetentionInDays`). The policy engine starts empty in `LOG_ONLY` mode; add Cedar policies, review the decisions in the gateway logs, then set `PolicyEngineMode=ENFORCE`.

The log holds the body of each request, so prompts and anything uploaded through a tool are stored until it expires.

### Dashboard
`ironbear-agentcore-gateway` in CloudWatch covers every app: each tool call with its user, client app, input, policy
decision, outcome and time, then totals by tool and by user, rejected calls, and the most common problems.

- It needs nothing from the apps. A new target shows up by itself.
- **Input** is the first 500 characters of the tool's arguments, so a prompt shows here if it is one of them.
- **User** is the Cognito user ID. To get the person behind it:

  ```bash
  aws cognito-idp list-users --region us-east-1 --user-pool-id <user pool id> --filter 'sub = "<user id>"'
  ```

- **rejected** is the policy saying no, **failed** is the gateway or a target breaking, and **tool_errors** is the tool
  itself answering with an error.

### Tracing
Each gateway request is also traced: the tool, its result and where the time went. Traces need CloudWatch
**Transaction Search**, a one-time setting for the whole account and region, turned on by hand **before** this stack
deploys: CloudWatch > Application Signals > Transaction search > Enable, storing spans as structured logs, 1% indexed.
Every other project in the account that sends X-Ray traces is then stored and billed that way too.

The alarm `ironbear-agentcore-gateway-server-errors` goes off on any HTTP 5xx. It notifies nobody.

Stack outputs: `ConnectorUrl`, `GatewayUrl`, `GatewayId`, `UserPoolId`, `UserPoolClientId`, `SignInUrl`, `PolicyEngineId`, `LogGroupArn`, `ArtifactsBucketName`, `ArtifactsBucketArn`.

## Shared ECR repositories and artifacts bucket
- **ECR:** each name in `AppRepositories` (comma-separated, lowercase letters and digits only) gets the
  repository `ironbear-agentcore/<app>`: scan on push, keeps the last 10 images. To add a container app, append its
  name and redeploy this stack before deploying the app. Removing a name deletes that repository and its images,
  and fails while the app's stack still imports it.
- **Artifacts bucket:** `ironbear-agentcore-artifacts-<account>`, private, SSE-S3, HTTPS only, objects expire after
  `ArtifactRetentionDays` (default 7). It is `Retain`. Each app writes under its own `<app>/` prefix and scopes its
  role to that prefix.

## Calling the gateway
MCP clients sign in as described above. Anything else sends MCP requests to `GatewayUrl` with `Authorization: Bearer <access token>`, using an access token issued to the `UserPoolClientId` client.

## Adding a tool target from another repo
This stack exports:

| Export | Use |
|---|---|
| `ironbear-agentcore-gatewayid` | `GatewayIdentifier` on the target |
| `ironbear-agentcore-gatewayarn` | scoping conditions |
| `ironbear-agentcore-gatewayrolearn` | principal in the Lambda permission |
| `ironbear-agentcore-gatewayurl` | clients / smoke tests |
| `ironbear-agentcore-policyengineid` / `-policyenginearn` | attaching Cedar policies |
| `ironbear-agentcore-gatewayloggroupname` | an app's own dashboard or log queries |
| `ironbear-agentcore-userpoolid` | a Cognito group per app, for its Cedar policy to check |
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
