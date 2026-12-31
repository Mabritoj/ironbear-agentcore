# CloudFormation deploy roles and the deploy user

Policy templates for the two CloudFormation execution roles and for the IAM user that deploys the pipeline. They are
created by hand, once per AWS account, because they have to exist before either stack does. Nothing in this repo's
automation creates or changes them, so a merged change can't widen its own permissions.

| Role                                             | Deploys                                                                                     | Policies to attach                                                                                                         |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `ironbear-agentcore-cfn-deployment`              | `agentcore/template.yaml`: sign-in, gateway, policy engine, logs, ECR repositories, artifacts bucket | `ironbear-agentcore-gateway-policy`, `ironbear-agentcore-shared-policy`, `ironbear-agentcore-gateway-role-policy`, `ironbear-agentcore-auth-policy`, `ironbear-agentcore-auth-role-policy`          |
| `ironbear-agentcore-codepipeline-cfn-deployment` | `codepipeline/template.yaml`: the pipeline                                                  | `ironbear-agentcore-codepipeline-policy`, `ironbear-agentcore-codepipeline-role-policy`                                    |

They are separate so that an app deploy can't change the pipeline. The pipeline deploy role can't touch the app's
resources directly either, but it does control the pipeline that deploys them.

| File                                | Covers                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `app-trust-policy.json`             | Trust policy of `ironbear-agentcore-cfn-deployment`                                                     |
| `codepipeline-trust-policy.json`    | Trust policy of `ironbear-agentcore-codepipeline-cfn-deployment`                                        |
| `gateway-policy.json`               | Nested stacks, transforms, SAM artifacts, AgentCore, gateway logs and log delivery                      |
| `shared-policy.json`                | ECR repositories and the shared artifacts bucket                                                        |
| `gateway-role-policy.json`          | Creating, editing and passing the gateway role                                                          |
| `gateway-boundary-policy.json`      | Permissions boundary: the most the gateway role can do. **Don't attach it**                             |
| `auth-policy.json`                  | Cognito user pool, the sign-in and gateway domains, SES sending domain, DNS records, the two sign-in functions                    |
| `auth-role-policy.json`             | Creating, editing and passing the two functions' roles                                                  |
| `auth-boundary-policy.json`         | Permissions boundary: the most those functions' roles can do. **Don't attach it**                       |
| `codepipeline-policy.json`          | Pipeline, CodeBuild projects, artifact bucket, build logs                                               |
| `codepipeline-role-policy.json`     | Creating, editing and passing the pipeline and CodeBuild roles                                          |
| `codepipeline-boundary-policy.json` | Permissions boundary: the most any pipeline or CodeBuild role can do. **Don't attach it**               |
| `iam-user-deployment-policy.json`   | The deploy user: running `sam deploy` in `codepipeline/`, nothing else                                  |

Every managed policy is named `ironbear-agentcore-` plus its file name.

## How the boundaries work

A role's effective permissions are whatever its own policies **and** its boundary both allow. The boundary grants nothing
by itself. The three `*-role-policy.json` files only let CloudFormation create a role, or change its policies or trust, when
that role carries the matching boundary. Neither deploy role can remove a boundary or edit any managed policy. So a
template change can't give a role more than its boundary allows, and raising that limit is always a manual step.

**The gateway boundary also limits what consumer stacks grant.** Consumers allow the gateway role's ARN in a resource
policy on their own Lambda function, AgentCore runtime or API. That grant only works if the boundary allows the action
too, so the boundary lists those three kinds of target for the whole account and region. Each consumer still decides
whether the gateway may call its own target.

## How the trust policies work

Only `cloudformation.amazonaws.com` can assume the roles, only from this account (`aws:SourceAccount`), and only for the
role's own stack (`aws:SourceArn`). Nested stacks assume the role under their own ARN, so `app-trust-policy.json` lists
each one. Using a role for any other stack fails with "is invalid or cannot be assumed", even for someone allowed to
pass it.

## Step 1: Fill in the placeholders

Run this from `codepipeline/iam/` in Git Bash, macOS or Linux, with the same values as `codepipeline/samconfig.toml`. The
output folder is gitignored (`*.local`), so real account details stay out of the repo.

```bash
ACCOUNT_ID=123456789012
SAM_BUCKET=your-sam-deployments-bucket
CONNECTION_ARN=arn:aws:codeconnections:us-east-1:123456789012:connection/your-connection-id
DOMAIN=example.com
HOSTED_ZONE_ID=your-route53-hosted-zone-id

mkdir -p rendered.local
for f in *.json; do
  sed -e "s|<YOUR_ACCOUNT_ID>|$ACCOUNT_ID|g" \
      -e "s|<YOUR_SAM_DEPLOYMENTS_BUCKET>|$SAM_BUCKET|g" \
      -e "s|<YOUR_DOMAIN>|$DOMAIN|g" \
      -e "s|<YOUR_ROUTE53_HOSTED_ZONE_ID>|$HOSTED_ZONE_ID|g" \
      -e "s|<CODECONNECTIONS_ARN>|$CONNECTION_ARN|g" "$f" > "rendered.local/$f"
done
grep -l '<' rendered.local/*.json   # should print nothing
```

The region is fixed to `us-east-1`.

## Step 2: Create the policies, roles and user

Run this in the same shell, with an admin identity.

```bash
cd rendered.local

aws iam create-role --role-name ironbear-agentcore-cfn-deployment \
  --assume-role-policy-document file://app-trust-policy.json
aws iam create-role --role-name ironbear-agentcore-codepipeline-cfn-deployment \
  --assume-role-policy-document file://codepipeline-trust-policy.json

for p in gateway-policy shared-policy gateway-role-policy gateway-boundary-policy \
  auth-policy auth-role-policy auth-boundary-policy \
  codepipeline-policy codepipeline-role-policy codepipeline-boundary-policy iam-user-deployment-policy; do
  aws iam create-policy --policy-name "ironbear-agentcore-$p" --policy-document "file://$p.json"
done

# The three boundaries are not attached to anything here: the templates set them on the roles they create.
attach() { aws iam attach-role-policy --role-name "$1" --policy-arn "arn:aws:iam::$ACCOUNT_ID:policy/ironbear-agentcore-$2"; }
attach ironbear-agentcore-cfn-deployment gateway-policy
attach ironbear-agentcore-cfn-deployment shared-policy
attach ironbear-agentcore-cfn-deployment gateway-role-policy
attach ironbear-agentcore-cfn-deployment auth-policy
attach ironbear-agentcore-cfn-deployment auth-role-policy
attach ironbear-agentcore-codepipeline-cfn-deployment codepipeline-policy
attach ironbear-agentcore-codepipeline-cfn-deployment codepipeline-role-policy

# The deploy user. Pick your own name.
DEPLOY_USER=ironbear-agentcore-deployment
aws iam create-user --user-name "$DEPLOY_USER"
aws iam attach-user-policy --user-name "$DEPLOY_USER" \
  --policy-arn "arn:aws:iam::$ACCOUNT_ID:policy/ironbear-agentcore-iam-user-deployment-policy"
```

Create the user's access key in the console (**IAM > Users > Security credentials**), then store it with
`aws configure --profile ironbear-agentcore` and deploy with `sam deploy --profile ironbear-agentcore`.

Use the exact policy names: the templates look the boundaries up by name. Keep the role names too:
`gateway-policy.json`, `codepipeline-boundary-policy.json` and `iam-user-deployment-policy.json` refer to them.

| File                          | Setting            | Role                                             |
| ----------------------------- | ------------------ | ------------------------------------------------ |
| `codepipeline/samconfig.toml` | `role_arn`         | `ironbear-agentcore-codepipeline-cfn-deployment` |
| `codepipeline/samconfig.toml` | `CfnDeployRoleArn` | `ironbear-agentcore-cfn-deployment`              |
| `agentcore/samconfig.toml`    | `role_arn`         | `ironbear-agentcore-cfn-deployment`              |

To change a policy later, edit the file, render it again and publish a new version. IAM keeps at most five versions.

```bash
aws iam create-policy-version --set-as-default \
  --policy-arn "arn:aws:iam::$ACCOUNT_ID:policy/ironbear-agentcore-gateway-policy" \
  --policy-document file://gateway-policy.json
```

For a trust policy, run `aws iam update-assume-role-policy --role-name <role> --policy-document file://<file>`.

### Add the sign-in policies

Only if you created the roles before the gateway had its own Cognito user pool. Fill in the placeholders as in Step 1,
then run this in the same shell, with an admin identity. It creates three policies, updates two and updates one trust
policy.

```bash
cd rendered.local

for p in auth-policy auth-role-policy auth-boundary-policy; do
  aws iam create-policy --policy-name "ironbear-agentcore-$p" --policy-document "file://$p.json"
done
for p in auth-policy auth-role-policy; do
  aws iam attach-role-policy --role-name ironbear-agentcore-cfn-deployment \
    --policy-arn "arn:aws:iam::$ACCOUNT_ID:policy/ironbear-agentcore-$p"
done
for p in gateway-policy codepipeline-boundary-policy; do
  aws iam create-policy-version --set-as-default \
    --policy-arn "arn:aws:iam::$ACCOUNT_ID:policy/ironbear-agentcore-$p" --policy-document "file://$p.json"
done
aws iam update-assume-role-policy --role-name ironbear-agentcore-cfn-deployment \
  --policy-document file://app-trust-policy.json
```

## Step 3: Migrate an existing deployment

Skip this if neither stack has been deployed yet. Otherwise the first deploy adds the boundaries to existing roles, and
if it fails the scoped policies can't roll it back, because they don't allow removing a boundary.

Do items 1 to 3 **before** merging the template change to the pipeline's branch. A merge deploys the app stack, which
fails if the gateway boundary doesn't exist or the pipeline still passes the old deploy role.

1. Complete Step 2.
2. Attach `AdministratorAccess` to both new roles, for this first deploy only:

   ```bash
   for r in ironbear-agentcore-cfn-deployment ironbear-agentcore-codepipeline-cfn-deployment; do
     aws iam attach-role-policy --role-name "$r" --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
   done
   ```

3. Update both `samconfig.toml` files as in the table above, then deploy the pipeline stack from your checkout, so the
   pipeline passes the new app deploy role.
4. Merge, and let the pipeline deploy the app stack. Then check that every role has its boundary. Each line should end in a policy ARN, not `None`:

   ```bash
   for r in ironbear-agentcore-gateway-us-east-1 ironbear-agentcore-codebuild \
     ironbear-agentcore-codebuild-deploy ironbear-agentcore-pipeline; do
     echo "$r $(aws iam get-role --role-name "$r" --query Role.PermissionsBoundary.PermissionsBoundaryArn --output text)"
   done
   ```

5. Detach `AdministratorAccess` from both roles. Until then the scoped policies have no effect:

   ```bash
   for r in ironbear-agentcore-cfn-deployment ironbear-agentcore-codepipeline-cfn-deployment; do
     aws iam detach-role-policy --role-name "$r" --policy-arn arn:aws:iam::aws:policy/AdministratorAccess
   done
   ```

6. Delete the old deploy roles. CloudFormation remembers the role a stack was last deployed with, so do this only after
   both stacks have deployed with the new ones.

If a later deploy reports `AccessDenied`, the stack event names the missing action: add it to the matching file and
publish a new version.

## What to know

- **The deploy user can only deploy the pipeline stack.** It can't start, approve or watch the pipeline, deploy the
  gateway, delete a stack or run any of the IAM commands above: those need an admin identity. That includes deleting a
  stack stuck in `ROLLBACK_COMPLETE` after a failed first deploy. Deploying the pipeline still gives it indirect control
  over the app, so protect its access key.
- **A new permission on a role needs the boundary too.** If a role gets `AccessDenied` even though its own policy allows
  the action, the boundary is the likely cause.
- **The deploy roles themselves have no boundary.** They can still change or delete the resources in their own stack, so
  limit who can pass them.
- **AgentCore is scoped by account and region, not by resource.** `bedrock-agentcore:*` also reaches other AgentCore
  resources in the account. Tighten it once deploys have shown which actions are used.
- **OAuth and API key targets aren't supported.** The gateway role has no AgentCore Identity or Secrets Manager
  permissions. Adding them means changing both the role and its boundary.
- **Cognito is scoped by account and region, not by resource.** User pools get random IDs, so `auth-policy.json` also
  reaches other user pools in the account.
- **DNS changes are limited to the mail, sign-in and gateway records.** `auth-policy.json` can only write `*._domainkey`, `mail`,
  `_dmarc`, `sso`, `*.sso`, `mcp` and `*.mcp` under the domain, so a deploy can't touch the website's records in the same hosted zone.
- **`cloudfront:UpdateDistribution` is allowed on every distribution.** Cognito requires it to set up a custom sign-in
  domain, and AWS documents it with `Resource: "*"`. It also reaches the website's distribution. Deleting one is limited
  to distributions tagged `BACKUP=ironbear-agentcore`, which the pipeline puts on this stack's.
- **No deletes for retained data.** Both buckets and both log groups are `DeletionPolicy: Retain`, so neither role has
  `s3:DeleteBucket` or `logs:DeleteLogGroup`. ECR repositories are deleted with their images when an app is removed.
- **Names are literal.** The stacks must be named `ironbear-agentcore` and `ironbear-agentcore-pipeline`, with the same
  values as `s3_prefix`, and `ProjectShortName` must be `ironbear-agentcore`. Don't shorten any pattern to `ironbear-*`:
  that would also match the IronBEAR site.

## When to update these files

- A new nested stack in `agentcore/template.yaml`: add its logical ID to `app-trust-policy.json`, `NestedStacks` in
  `gateway-policy.json` and `DeployAppStack` in `codepipeline-boundary-policy.json`, and to `CodeBuildDeployRole` in
  `codepipeline/template.yaml`. New `AppRepositories` entries need no change: `shared-policy.json`
  covers every `ironbear-agentcore/*` repository. The `Ecr*Stack` entries are left over from when each repository had its
  own nested stack. They match nothing now and can go the next time you publish new policy versions.
- A new function in `agentcore/template.yaml`: add its name to `auth-policy.json` and `auth-boundary-policy.json`, and its
  role (`ironbear-agentcore-<logical ID>Role-*`) to `auth-role-policy.json`.
- A new permission on a function's role: add it to `auth-boundary-policy.json`.
- A new permission on the gateway role, or a new kind of target: add it to `gateway-boundary-policy.json`.
- A new permission on a pipeline or CodeBuild role: add it to `codepipeline-boundary-policy.json`.
- A new resource type, or a new feature on an existing one: add its actions to the policy of the role that deploys it.
