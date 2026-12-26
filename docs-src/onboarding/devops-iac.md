# Infrastructure as Code, ADC Azure Deployment

This chapter teaches the Azure Infrastructure-as-Code layer for the MMCA.ADC application: what
resources are provisioned, why they are shaped the way they are, how secrets reach running
containers without ever being stored in source control, and how the whole deployment model hangs
together as a repeatable, incremental pipeline that signs in to Azure without a stored Azure
credential. By the end you will understand
every resource these templates declare, the two-file Bicep split that separates long-lived
from short-lived infrastructure, the UAMI/OIDC credential model, the Key Vault reference model for
runtime secrets ([ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)),
the alerts-as-data model
([ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html)), the
database-per-service wiring, and the FinOps guardrails that protect against a runaway
conference-day scale-up. The CI/CD workflow that _invokes_ this Bicep, `deploy.yml`, is covered in
the CI/CD chapter (`devops-cicd.md`); cross-references below mark exactly where each phase of that
workflow touches these files. The alert-to-runbook build gate that ADR-062 also decides is a
fitness function and lives in [group 29](group-29-testing-infrastructure.md#observabilityconventiontestsbase).

Everything cited here is **MMCA.ADC**, unless the text names another repository. MMCA.Store has files
of the same names (`infra/main.bicep`, `infra/foundation.bicep`, `deploy.yml`) describing a different
topology; where a decision is shared, this chapter says so explicitly rather than letting the citation
imply it.

---

## How the pieces fit together

Before diving into individual files, here is the end-to-end picture:

```
GitHub Actions (deploy.yml)
  │
  ├─ Phase 1 ─ job `foundation` ─ azure/arm-deploy → infra/foundation.bicep
  │               (ACR + its audit setting and daily three-step purge task
  │                + Log Analytics, long-lived, rarely changes)
  │               outputs: acrName, acrLoginServer, logAnalyticsName
  │
  ├─ Phase 2 ─ job `build-images` ─ 6-leg matrix: docker build & push, or
  │               re-tag an image the diff does not touch; pin the digest;
  │               Trivy scan (sha tag + :latest, registry-backed buildx cache)
  │
  ├─ Phase 3 ─ job `deploy` ─ azure/arm-deploy → infra/main.bicep   ← this chapter
  │               (everything else: App Insights, alerts + availability web
  │                test + workbook, SQL, Service Bus, Redis, blob storage,
  │                Container Apps, Key Vault secrets, budget)
  │               inputs: acrName + logAnalyticsName from Phase 1
  │               outputs: gatewayFqdn, uiFqdn, sqlServerFqdn, …
  │
  ├─ Phase 4 ─ (no migration step, each service self-applies its own
  │               migrations at startup as the SOLE migrator; EF Core's
  │               sp_getapplock lock serializes replicas, see CI/CD)
  │
  ├─ Phase 5 ─ revision-activation gate + smoke-test probe + rollback on failure
  │
  └─ Post-deploy ─ `az acr run` purge of the BuildKit cache manifests this run
                  orphaned, continue-on-error
```

Phases 1 and 2 are their own jobs in `deploy.yml` rather than steps inside `deploy`, so they overlap
the ~20-minute chromium `e2e-gate` instead of sitting on the critical path. Nothing is rolled out
there: `build-images` only publishes and scans images, and the `deploy` job still waits on every gate
before `main.bicep` points a container app at any of them. That gate list, the `needs` of the `deploy`
job, is `changes` (a docs-only diff deploys nothing), `supply-chain`, `cost-guard`, the `freshness` job with its **four** steps (`dr-freshness`,
`load-freshness`, `cross-service-freshness` and `cross-browser-freshness`), `foundation`,
`build-images`, and two conditional gates that may also be skipped: the chromium `e2e-gate` on a UI
diff and `ai-eval-gate` on a scoring-code diff. There is no separate test gate on the push: the
required pull-request checks (`build-and-test`, `integration-tests` and `coverage` among them) are the test gate,
because branch protection enforces admins and requires an up-to-date branch, so the PR run
covers the exact tree that merges. `cross-browser-freshness` asserts a recent
successful firefox **and** webkit leg on `e2e.yml`, so cross-engine coverage is enforced without putting
either engine back on the per-deploy critical path, and `ai-eval-gate` runs the AI session scorer's paid
live judge only when the diff touches the scoring code, while its golden-replay
and prompt-contract tiers run in every PR. Both gates belong to the CI/CD chapter;
they matter here because the feature `ai-eval-gate` guards is the same one the token-ceiling alert in
`main.bicep` bounds at runtime (see below).

The **shared resource group** is `acc-rg` in the QiMata Sponsorship subscription (East US 2), read
from the `AZURE_RESOURCE_GROUP` repository variable. Both Bicep files target `resourceGroup` scope and
are applied with **Incremental** deployment mode: Azure adds and updates
declared resources but never deletes absent ones. Incremental mode is also why removing a resource
from a template is only half of a decommission: the legacy `AtlDevCon` database left `main.bicep`
on 2026-09-02 and an operator still had to drop it by hand afterwards, the storage account that held
the SQL audit in West US 2 stays in place although the template does not declare it, and it
is why the Notification Hubs namespace can be referenced as an existing resource rather than
declared (see the Notification Hub section below).

[Rubric §17, DevOps & Deployment] assesses whether infrastructure is code-managed, idempotent,
and repeatable. The two-file split, Incremental mode, and the CI-driven invocation sequence across
the `foundation`, `build-images` and `deploy` jobs embody all three: a routine production change flows
through the same Bicep pipeline and every re-run is safe. What the pipeline cannot do is scripted or
written down instead: the per-app managed identities and their role assignments come from
`scripts/security/bootstrap-identities.ps1`, the GitHub deploy identity comes from
`scripts/azure-setup.sh`, and the shared apps identity, the Key Vault, the notification hub and the copy of
the databases to a new SQL server are operator steps with a runbook.

---

## `infra/foundation.bicep`, long-lived shared infrastructure

**File:** `MMCA.ADC/infra/foundation.bicep`

Foundation is deployed first, on every deploy run (CI/CD chapter: the `foundation` job). It declares
four resources: the Azure Container Registry, a diagnostic setting and a scheduled purge task on that
registry, and the Log Analytics workspace. The registry and the workspace are what _everything else_
depends on but that
almost never change: the registry stores images that live across many deploys, and the workspace
accumulates days of telemetry that must persist across re-runs of `main.bicep`. The other two live here
because they belong to the registry: one audits it, the other prunes it.

### Parameters

| Parameter | Type | Default | Purpose |
|---|---|---|---|
| `environmentName` | `string` | required | Suffix for resource names (`adc-${environmentName}-…`) |
| `location` | `string` | RG location | Primary Azure region |
| `dailyQuotaGb` | `int` | `5` (`@minValue(1)`, `@maxValue(50)`) | Daily Log Analytics ingestion ceiling, the runaway-cost guard on the workspace below. The pipeline passes only `environmentName`, so production runs on this default |

The `resourceToken` variable is a stable hash derived from
`uniqueString(resourceGroup().id, environmentName)`. The registry and workspace names incorporate it,
which keeps them unique while remaining deterministic across re-runs. The
`foundation` job has to promote its outputs to job outputs for the same reason:
`acrName` cannot be recomputed outside Bicep. The same `commonTags` set
used in `main.bicep` is applied here too, so cost attribution covers the
foundation resources as well as the application ones.

### Log Analytics Workspace

```
name: '${prefix}-logs-${resourceToken}'
sku:  PerGB2018
retentionInDays: 30
workspaceCapping: { dailyQuotaGb: dailyQuotaGb }   // parameter, default 5
```

PerGB2018 is the pay-as-you-go tier, and 30 days is the workspace's interactive retention. All six
container apps ship their logs here via the Container Apps environment's
`appLogsConfiguration` in `main.bicep`, and that template's Application Insights component
uses it as its workspace backing store, meaning traces and metrics land in the same workspace. The
same destination is also what makes the platform's own `ContainerAppSystemLogs_CL` table queryable,
which the revision-activation alert below depends on.

`workspaceCapping.dailyQuotaGb` is the workspace's ingestion ceiling, and
it is the one number in this file that is dangerous in **both** directions. The default is
**5**, raised on 2026-09-07 from a hard-coded `1` that had been sized purely as a FinOps circuit
breaker against a runaway telemetry storm, and the comment explains why
the low value was wrong: reaching the cap does not throttle, it **stops** ingestion for
the remainder of the UTC day, and every scheduled query rule in `main.bicep` that reads an application
table (failed requests, dependency failures, outbox dead-letter, revision activation, and failed SQL
sign-ins when that
alert is enabled) then evaluates empty data while the incident that filled the workspace runs unlogged. A ceiling sitting only about
2.5x above the roughly 0.4 GB/day baseline was therefore an attack surface rather than a guard: an
error loop or an outbox failure storm is enough to cross it. Azure exempts only its own fixed
security-table list from a workspace cap, so there is no per-table carve-out to reach for; the
ceiling itself is the only lever. The parameter description puts the default at about 10x the expected
total, which also
carries the platform audit streams (Key Vault `AuditEvent`, storage blob
read/write/delete, Service Bus operational, ACR, SQL security audit: roughly 0.1 to 0.3 GB/day more
at conference scale), so a conference-day spike cannot trip it while a genuine loop still hits a
ceiling. The parameter accepts 1 to 50 and has no value that removes the cap, and
[`LogIngestionCapParameterTests`](group-29-testing-infrastructure.md#logingestioncapparametertests)
fails the build when the description tells an operator to set a value outside that range. **The cap being
reached pages on its own**, from the cap-exempt `_LogOperation` table (described below).

[Rubric §13, Observability & Operability] assesses whether the system exposes structured logs,
distributed traces, and metrics in a queryable store. The single workspace is the convergence
point: container-app stdout/stderr, platform system logs, ASP.NET Core structured logs, and
OpenTelemetry traces all land in the same Log Analytics table set, queryable with Kusto.

### Azure Container Registry

```
sku: Basic
adminUserEnabled: false   // #11/#17, managed-identity pull only
```

The `adminUserEnabled: false` setting is the central credential-hardening
decision for image pull. An enabled admin user is a static username and password that can both pull
and push. With it disabled, that password does not exist, and images are pulled exclusively with a managed identity's `AcrPull` role
assignment: the shared UAMI's, or each app's own when `usePerAppIdentities` is on (both bootstrapped
out-of-band, see the UAMI section below). The deploy push likewise uses
the GitHub deploy identity's `AcrPush` role, not the admin credential.

[Rubric §11, Security] assesses elimination of long-lived credentials. Disabling the admin user
removes the registry's shared static credential, a concrete,
verifiable hardening choice recorded directly in the Bicep.

### ACR audit logging

A diagnostic setting named `audit-to-log-analytics` is attached to the registry and forwards two
event categories to the foundation workspace: `ContainerRegistryLoginEvents` (authentication
outcomes) and `ContainerRegistryRepositoryEvents` (push, pull, delete, purge). The comment states the
gap it closes: the registry is what the six production images are pulled from, so a
principal holding `AcrPush` can replace a deployed image, and without this setting that
replacement would leave no record anywhere. `AllMetrics` is deliberately **not** enabled: platform metrics
carry no security signal and would be pure ingestion cost against the daily cap above. The expected
volume is single-digit MB/day (a handful of deploys plus the one daily purge task), which is the
sizing argument that lets the setting exist without moving the cap.

[Rubric §11, Security] assesses whether privileged actions leave an attributable trail. This is the
supply-chain end of that: the artifact store that feeds production records who authenticated to
it and which repository operations ran, in the same workspace the application telemetry lands in, so
an image-substitution incident is scopeable after the fact rather than invisible.

### ACR scheduled purge task

The registry has no garbage collection of its own at Basic tier: the retention policy feature is
Premium-only. Every deploy leaves a `sha` tag on six images (a `net11.0` deploy also
moves `:latest`) and exports buildx cache layers for the ones it rebuilds, and without a purge nothing deletes any of them, so the ACR Data
Stored meter only
ratchets upward. The comment records the measured shape of that ratchet: $0.49/day climbing to
$0.69/day within nine days in 2026-08.

The answer is an ACR task rather than a workflow step, and it runs **three** purge commands:

```
var acrPurgeTaskYaml = '''
version: v1.1.0
steps:
  - cmd: acr purge --filter 'mmca-adc-.*:.*' --ago 3d --keep 3 --untagged
    disableWorkingDirectoryOverride: true
    timeout: 3600
  - cmd: acr purge --filter 'buildcache:.*' --ago 30d
    disableWorkingDirectoryOverride: true
    timeout: 3600
  - cmd: acr purge --filter 'buildcache:.*' --ago 1h --keep 10 --untagged
    disableWorkingDirectoryOverride: true
    timeout: 3600
'''
```

`acrPurgeTask` (named `purge-old-images`) is a `Microsoft.ContainerRegistry/registries/tasks`
child of the registry, `status: 'Enabled'`, running the YAML above as a base64 `EncodedTask` on a Linux/amd64 agent with a 3600-second timeout. Its single
`timerTriggers` entry, `daily-0500-utc`, carries the cron expression `0 5 * * *`, so the whole task fires once a day at 05:00 UTC.

The first command carries the image-tag retention policy. Its filter names
only the six image repositories (all `mmca-adc-*`), so it never touches `buildcache`, and three flags
set the window:

| Flag | Effect | Why |
|---|---|---|
| `--untagged` | deletes manifests with no tag at all | a manifest left behind when its last tag is deleted or moved still bills for storage (moving `:latest` alone orphans nothing, because the old image keeps its `sha` tag) |
| `--ago 3d` | deletes tags not updated in 3 days | three days of deployed history is the retention window |
| `--keep 3` | of the tags already past `--ago`, keeps the 3 most recently updated per repository (`--keep` counts only stale tags) | rollback only ever reaches the previous revision, so three kept tags cover it even for a repository nobody has deployed to in a week |

The window is that tight for a reason the template states as a measurement: a wider 30-day / keep-10 window let the registry grow to about 300 GiB
against the 10 GiB the Basic tier includes (measured 2026-08-22), and every GiB above the included
allowance is billed as storage overage.

**The other two steps exist because the build cache needs rules of its own.** The `build-images`
matrix exports `cache-to=type=registry,...,mode=max` into a `buildcache` repository, one tag per
image per framework line (`buildcache:<image>-<net>`, where `<net>` is the run's `MMCA_NET`), each refreshed when a deploy rebuilds that image, plus a large tree of
**untagged** layer manifests behind those tags. The three-day tag rule of the first step suits neither:
the untagged manifests a refreshed tag orphans were never swept while it was the only rule, and they reached about 111 GB,
carrying registry storage to 74 GB against the 10 GiB included allowance, $16.23/month of overage
measured 2026-09-02; and a cache tag that went three days without a deploy could be purged right before
the next build needed it. Hence the flags on the third command: `--keep 10` spares
the ten most recently written of the cache tags past the one-hour mark, more than the six one
framework line uses, and `--ago 1h --untagged` is the part that reclaims space, because a manifest
the current deploy's cache push has already orphaned is garbage the moment it is written. The second
command retires cache tags by age: one not written for
30 days (a retired or renamed image, a framework line long since left) goes, while the tag of an image
rebuilt at least once a month never reaches that age. It runs before the untagged sweep so the manifests it orphans
are reclaimed in the same run. MMCA.Store's registry carries the same
three rules in the same order, with `mmca-.*:.*` as its first filter.

The last of the three purges runs a second time, from `deploy.yml` itself, as the last step of the
`deploy` job, "Purge stale BuildKit cache manifests": `az acr run` with the same command and
`continue-on-error: true`. The daily task is the floor; running it again minutes after the deploy that created the
garbage is what keeps a Basic-tier registry under its included storage instead of paying a day's
worth of overage. It is deliberately positioned **after** the rollout and the smoke gate and cannot
fail the run, because housekeeping must never block a deploy that has already shipped.

Two things make the scheduled version credential-free, which is why it is a task and not another
OIDC job. `acr` in the step command is the registry's built-in task alias for
`mcr.microsoft.com/acr/acr-cli`, and a scheduled task authenticates to its own home registry
automatically, so no credential is configured anywhere in the resource.

[Rubric §31, Cost Efficiency / FinOps] assesses whether infrastructure cost is actively monitored,
bounded, and governed. This is the storage end of that: the purge task bounds a monotonically
growing meter that no health or SLO alert would catch (registry storage never fails, it just costs more
every day), and it does so declaratively, in the same template that created the registry, with the
retention window expressed as reviewable flags rather than as a habit somebody has to remember. The
`buildcache` steps are the same lesson learned twice: a retention rule written for image tags left
the largest consumer of the meter, untagged cache layers, entirely unswept, and could not be trusted
with the cache tags themselves.

### Outputs

`acrName`, `acrLoginServer`, and `logAnalyticsName` are the three values threaded from Phase 1
into Phase 2 (docker push target) and then into Phase 3 (`main.bicep` parameters). Because Phases 1
to 3 are separate jobs, they cross the job boundary as job outputs and
are read as `needs.foundation.outputs.*`: by `build-images` for the registry login, the two image
tags, the cache references and the scan target, and by `deploy` for the image references, the
`acrName`/`logAnalyticsName` parameters and the post-deploy cache purge.

---

## Deployment parameters, assembled at deploy time, not committed

There is **no `infra/main.parameters.json` file** in the repository: the tracked `infra/` directory
holds only `foundation.bicep`, `main.bicep`, `DISASTER-RECOVERY.md`, `OPERATIONS.md`,
`SQL-MANAGED-IDENTITY.md`, `SQL-REGION-MOVE.md`, and `workbooks/adc-slo-workbook.json`. There is no
`azure.yaml` at
the repository root either: `deploy.yml` applies these templates through `azure/arm-deploy`, never the
Azure Developer CLI, and the only other path is the rebuild runbook in `DISASTER-RECOVERY.md`, where an
operator deploys `foundation.bicep` once by hand.
A local `bicep build` also drops `infra/main.json` beside them, which is why `/infra/*.json` is
gitignored: the compiled ARM template is a build artifact, never a source of
truth. The parameters fed to `main.bicep` are built **from scratch at deploy time** by `deploy.yml`'s
"Build deployment parameters file" step, which writes
`/tmp/deploy-params.json` with `jq`.

How it works:

- **Three fail-fast pre-checks run before any `jq` call**, all for the same reason: catch a missing
  repository setting with an actionable error rather than letting Bicep validation report it as a
  parameter-binding failure. The first fails when the `ALERT_EMAIL` repository
  variable is empty, because `alertEmailAddress` is a **required**
  `main.bicep` parameter with no default, and an alert rule wired to no
  notification channel is a silent failure. The second fails when either RSA key secret is empty:
  `rsaPrivateKeyPem` and `rsaPublicKeyPem` are also required parameters
  with no default because Identity signs RS256 and publishes JWKS, and there
  is no other signing path. The third fails when the `GRPC_SERVICE_TOKEN_SIGNING_KEY` secret is
  empty: `grpcServiceTokenSigningKey` is required with no default, and Engagement, Identity and
  Notification all validate the key on start.
- A base `jq -n` invocation emits the always-present parameters,
  `environmentName`, `sqlLocation`, `acrName`, `logAnalyticsName`, `sqlAdminPassword`, and the six
  `*Image` URLs, into the ARM `deploymentParameters` JSON shape. `acrName` and `logAnalyticsName`
  are the Phase 1 foundation outputs; the image URLs are digest-pinned ACR references
  (`<registry>/<image>@sha256:...`), never the mutable `sha` tag (see the next bullet);
  `sqlAdminPassword` comes from the `SQL_ADMIN_PASSWORD` GitHub secret. `sqlLocation` comes from
  the literal `SQL_LOCATION="eastus2"` in the step, not from a repository
  variable: `DataResidencyTests` reads that literal to check the region the privacy policy names, and a
  run-time override would be invisible to it. The two RSA keys, the service-token key and the alert
  email are appended afterwards, unconditionally, because they are required. The outgoing key of a
  JWKS rotation is optional: the `JWT_RSA_PREVIOUS_PUBLIC_KEY_PEM` secret becomes
  `rsaPreviousPublicKeyPem` only when it is set, and unset leaves the
  template's empty default, which publishes the current key only.
- **Images are deployed by digest** (N-ADC-pipeline-12). Each `build-images` matrix leg resolves the
  digest it produced, from `build-push-action`'s output on a built leg or from
  `az acr repository show` on a re-tagged leg, refuses anything that is not a `sha256:` digest, and
  uploads it as a one-line `image-digest-<image>` artifact kept for one day;
  matrix legs cannot publish per-leg job outputs reliably, hence the
  artifact. The `deploy` job downloads the six files and the `image_ref` helper
  turns each into `<registry>/<image>@<digest>`, failing the step before anything rolls when a digest
  is missing or malformed. The reason is that the `sha` tag is mutable:
  anyone holding AcrPush could re-point it between the build and the rollout, and Container Apps
  would pull whatever it names. Because the Trivy scan addresses the same digest,
  the scanned image is the deployed image.
- Optional parameters (GitHub OAuth, Google OAuth, the four Sign in with Apple pieces, the
  AI provider key, the five SMTP settings, the synthetic-traffic bypass key, the trusted-caller key,
  and the Entra administrator's login and object id for SQL) are conditionally appended with further
  `jq --arg` calls **only when their env var is non-empty**. The AI key is the one
  whose names differ at each hop: the GitHub secret is `ANTHROPIC_API_KEY` because the
  credential is an Anthropic one, the step maps it to the provider-neutral `AI_API_KEY` variable,
  and that variable feeds the `aiApiKey` Bicep parameter. `jq --arg` JSON-escapes
  multi-line values correctly, critical for the RSA and Apple `.p8` PEM keys, which contain newlines. Anything
  not appended falls back to the parameter's default in `main.bicep`, an empty string for the keys and
  secrets, which the template's feature flags (`hasAiApiKey`, `hasAppleOAuth` and the rest) read to disable the
  corresponding feature.
- `useManagedIdentitySql` is a boolean: it is appended as a literal JSON `true` only when the
  `USE_MANAGED_IDENTITY_SQL` repository variable is exactly `"true"`, keeping
  the Bicep parameter typed. The other default-off switches follow the same rule, one repository
  variable each: `USE_PER_APP_IDENTITIES`, `SQL_ENTRA_ONLY_AUTH`, `USE_ENTRA_REDIS`,
  `REDIS_ACCESS_KEYS_DISABLED`, `USE_ENTRA_SERVICE_BUS`, `SERVICE_BUS_LOCAL_AUTH_DISABLED`,
  `STORAGE_ALLOW_SHARED_KEY_ACCESS`, `ENABLE_SECURITY_SIGNAL_ALERTS` and
  `ENABLE_SECURITY_LOG_ARCHIVE`. A non-empty
  `DATA_PROTECTION_KEY_VAULT_KEY_URI` becomes `dataProtectionKeyVaultKeyUri`. The two
  transport-encryption switches start from opposite defaults:
  `ACA_PEER_ENCRYPTION_DISABLED` exactly `"true"` writes `peerTrafficEncryptionEnabled: false`, the
  rollback for a default-on setting, and `ACA_PEER_MTLS_ENABLED` exactly `"true"` writes
  `peerMtlsEnabled: true`. `enableDefenderForSql` and `enableSessionAssetMalwareScanning` have no
  mapping, so a pipeline deploy always applies
  their `false` defaults.
- `conferenceMode` is a boolean too, and it is switched by a date rather than a flag:
  when the `CONFERENCE_MODE_UNTIL` repository variable (`yyyy-MM-dd`) is
  set and today's UTC date is on or before it, `jq` writes `conferenceMode: true` into the parameters
  file. The step runs on every deploy, so a push to `main` inside the window keeps the surge and the
  first deploy after it reverts it, and a malformed date fails the deploy rather than silently
  deploying the baseline.
- The origin-signing key never enters the parameters file. A separate step, "Ensure the
  origin-signing key exists", reads the secret name from the compiled template,
  requires exactly one `adckv*` vault in the resource group, and reuses the
  secret when `az keyvault secret show` finds it. Only a `SecretNotFound`
  answer lets it write 48 random bytes; any other error fails the step. A key
  generated on every deploy would rotate it and fail every message still in flight.
- One more step runs between the parameters and the template deployment, and it checks a pair no
  compiler can: the "JWKS rotation guard". The two key ids are template
  literals (the `jwksKeyId` default and the `previousJwksKeyId` variable) while the previous key is a
  secret. When that secret is set and the deploy changes the current kid, `previousJwksKeyId` must
  equal the kid the live JWKS publishes first, or the outgoing key would be published under a stale
  kid and every live token would stop validating. The guard passes when no previous key is set, fails
  when the two literals are equal while one is, and
  only warns when the live JWKS cannot be read, so an outage hotfix can still deploy.

[Rubric §11, Security] is directly served: there is no checked-in parameters file to leak secrets from at
all; the actual secret values flow from GitHub Actions secrets (encrypted at rest, masked in logs) into
the ephemeral `jq`-assembled `/tmp/deploy-params.json`
that exists only on the runner of the `deploy` job.

---

## `infra/main.bicep`, the full application infrastructure

**File:** `MMCA.ADC/infra/main.bicep`

`main.bicep` declares every application-layer Azure resource: Application Insights; an action group and
the alert rules that notify it (six SLO scheduled query rules from `sloAlertSpecs`, one of them the
AI-scoring token ceiling; eleven operational ones from `scheduledQueryAlertSpecs`; seven standalone ones,
three of them behind a default-off flag; and two metric alerts, for broker dead letters and for Gateway
availability); the availability web test behind the second of those; a saved SLO workbook; the monthly cost
budget; SQL Server with the four per-service databases and its Defender for SQL policy (declared
`Disabled` by default); Service Bus with its queues, topics and subscriptions; references to the
manually provisioned Notification Hub; the blob storage account with its three declared containers
(public avatars, public session assets and the private DataProtection key ring); an audit-archive
storage account; an Azure Managed Redis instance; the
Container Apps environment; twenty-one Key Vault secrets; and all six container apps. The billable
resources receive the same tag set so Azure Cost Analysis can attribute
spend by application and environment, and the six container apps and four databases add a
`service` tag on top of it so the same report splits by service.

### Parameters

Parameters divide into the categories below:

**Infrastructure coordinates**:
- `acrName`, `logAnalyticsName`, links back to foundation resources, supplied from the Phase 1 outputs.
- `environmentName`, `location`, `sqlLocation`. `sqlLocation` is separate because SQL can sit in another
  region than the apps, and it did until 2026-12, when the subscription could not create SQL servers
  in East US 2 and each round trip to West US 2 took about 67 ms. The pipeline passes `eastus2`, the
  region of the container apps. An Azure SQL server cannot change region, so changing this value means
  a new server name in the template (production runs on the `-sql2-` server for that reason) and a copy
  of the data first: `infra/SQL-REGION-MOVE.md` is the runbook.
- `sqlAdminLogin`, the SQL server administrator login name, carries a default; the
  login cannot change after the server is created.

**Secure parameters** (marked `@secure()`, ARM masks them in deployment logs and does not store
them in deployment history):
- `sqlAdminPassword`, SQL Server admin password.
- `rsaPrivateKeyPem`, `rsaPublicKeyPem`, PEM-encoded RSA key pair for RS256
  JWT signing and JWKS publishing. Both are declared **REQUIRED**, with no default: RS256 is the
  only signing algorithm the deployment supports, so there is no HS256 fallback key parameter.
- `githubOAuthClientSecret`, `googleOAuthClientSecret`,
  `appleOAuthPrivateKeyPem`, `aiApiKey`,
  `smtpPassword`, optional integration secrets. `aiApiKey` is provider-neutral:
  it holds the key for whichever provider `Ai:Provider` names (Anthropic today), and its
  description records why the Key Vault secret it lands in keeps the `anthropic-api-key` name: the credential itself is an Anthropic one, and renaming a live secret buys
  nothing.
- `syntheticTrafficSecret`, the shared key that lets the monthly k6 capacity
  proof bypass the gateway edge rate limiter
  ([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)
  amendment). Left empty the bypass is entirely off, which is the safe default: it exists so a
  synthetic run measures backend capacity rather than the per-IP window.
- `grpcServiceTokenSigningKey`, **required** with no default, the HMAC key Engagement, Identity and
  Notification share to sign and check the service tokens on internal gRPC calls (the parameter
  description names the edges that need it). It lands in the `Grpc--ServiceToken--SigningKey` vault
  secret.
- `rsaPreviousPublicKeyPem`, default empty, is the outgoing key's public half
  during a JWKS signing-key rotation; its partner `jwksKeyId` (not secure, `@maxLength(64)`, default `'mmca-adc-2026-12'`) is the kid the current key is published and signed
  under. Change both in the same deploy, so tokens carrying the old kid keep validating (the Identity
  section below shows the wiring).
- `trustedCallerSecret`, default empty, stored as the `trusted-caller-secret` vault secret, is the key
  the UI host presents to the gateway on its server-side calls. Those calls all leave from one container
  address, so the gateway counts a request that proves the key against the visitor named in
  `X-Forwarded-For` instead of against that address.

**Image references** (one per deployable, passed as digest-pinned ACR URLs, e.g.
`<registry>/mmca-adc-gateway@sha256:<digest>`, by the deploy-by-digest step described above):
- `gatewayImage`, `uiImage`, `conferenceImage`, `identityImage`, `engagementImage`,
  `notificationImage`.

**Staged-hardening and feature switches**:
- `sqlAadAdminLogin`, `sqlAadAdminObjectId`, default empty, provision the
  additive Entra admin on the SQL server.
- `useManagedIdentitySql`, default `false`, swaps the app-to-database auth segment
  (see [ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html) below).
- `deployNotificationHub` and `nativePushEnabled` both default **true**.
  Read the description carefully before assuming that means the template creates the hub: it does
  not. `deployNotificationHub` gates only the **wiring** (the Key Vault connection-string secret
  and the Notification app's secret/env refs), because the namespace, hub and auth rule are
  declared `existing` and provisioned by runbook (see the Notification Hub section).
- `usePerAppIdentities`, `sqlEntraOnlyAuthentication`, `useEntraRedis`, `disableRedisAccessKeys`,
  `useEntraServiceBus` and `disableServiceBusLocalAuth`, all default `false`, are the staged identity switches: one
  managed identity per app instead of the shared one (see the UAMI section), Entra-only SQL sign-in
  (see the SQL section), and Entra sign-in to Redis and to Service Bus, each followed by turning the
  keys off. A keys-off switch takes effect only on top of its sign-in switch, and
  `sqlEntraOnlyAuthentication` only together with managed-identity SQL and an Entra administrator.
- `storageAllowSharedKeyAccess`, default `false`, keeps account-key and account-SAS access
  off on the blob storage account, `enableSessionAssetMalwareScanning`, default `false`, is the
  Defender for Storage switch on the same account (a cost decision), and `dataProtectionKeyVaultKeyUri`, default
  empty, switches on at-rest encryption of the DataProtection key ring (described in the storage
  and Key Vault sections). The template declares no role assignment and no switch for one: the deploy
  identity deliberately lacks `Microsoft.Authorization/roleAssignments/write`.
- `conferenceMode`, default `false`, is the one switch no operator sets by
  hand. Its description says so: `deploy.yml` turns it on from the
  `CONFERENCE_MODE_UNTIL` repository variable on every deploy inside the window, a push to `main`
  included, the first deploy after the window turns it off again, and `cost-guard.yml` reads the
  same variable. What it changes is described under Computed variables below.

**FinOps and alerting controls**:
- `enableBudget`, `monthlyBudgetAmount`,
  `budgetStartDate`, govern the cost budget resource (see below).
- `aiScoringTokenCeiling`, an `int` defaulting to `2000000`, is the only
  parameter that bounds a **third-party** meter rather than an Azure one: it is the AI provider's
  input-plus-output token envelope of one full AI scoring pass over a conference's submissions,
  times a safety factor, and it is the threshold of the conditional alert described below. Its
  description states the non-obvious part: the number is a **per-window** ceiling
  over any rolling two days, not a monthly one, because two days is the longest range a scheduled
  query rule will evaluate.
- `alertEmailAddress` is **required**: it carries `@minLength(3)` and no default, so a template that would provision alerts notifying nobody fails to deploy.
  It is the receiver on both the action group and the budget notifications.
- `enableSecuritySignalAlerts` and `enableDefenderForSql` both
  default `false`: the first provisions three security-signal rules (failed SQL sign-ins, Key Vault
  secret reads and registry pushes by an unexpected principal), the second sets the server's
  Defender for SQL policy to `Enabled`, a paid plan (described in the SQL and security-signal
  sections). `deployIdentityName` names the GitHub deploy identity the registry
  rule expects.
- `enableSecurityLogArchive` also defaults `false`, for a different reason: it
  raises a security audit table to 365 days of total retention, and a table update Azure refuses
  fails the WHOLE deployment, so the pipeline passes `true` only when the
  `ENABLE_SECURITY_LOG_ARCHIVE` repository variable says so (see the security audit log archive
  section below).
- `peerTrafficEncryptionEnabled` defaults `true` and `peerMtlsEnabled` defaults `false`. The first has the platform TLS-encrypt every call between apps
  in the environment, the h2c gRPC calls included, while apps keep dialing peers by app name; the
  description records that Microsoft Learn documents enabling it on an existing environment as an
  update, not a re-creation. mTLS stays off because Learn does not say whether
  turning it on in place is an update, so it is switched on in a deploy of its own after encryption
  has run in production. Both are used in the Container Apps environment section.

### Computed variables

Ten boolean flags gate optional blocks throughout the template:
- `hasAiApiKey`, gates the AI provider key's secret reference and its
  `Ai__ApiKey` env var on Conference, and is the `enabled` value of the AI token-ceiling alert.
- `hasPreviousRsaKey`, gates the previous signing key on Identity during a JWKS rotation.
- `hasSmtpPassword`, gates the SMTP password `secretRef` on Identity.
- `hasSyntheticTrafficSecret`, gates the Gateway's synthetic-traffic secret and the
  rate-limiter bypass env var.
- `hasTrustedCallerSecret`, gates the trusted-caller secret and env var on the Gateway, which checks
  the key, and on the UI, which presents it.
- `hasDataProtectionKek`, gates the `DataProtection__KeyVaultKeyUri` setting on Identity and the UI.
- `hasGitHubOAuth`, `hasGoogleOAuth`, `hasAppleOAuth`, each requires
  **every** piece of its provider's configuration to be present, so a half-configured provider is
  never wired: Apple needs all four (services id, team id, key id, private key PEM).
- `hasAnyOAuth` is the provider-independent one: `OAuth__UIBaseUrl` is the
  post-login redirect target, so it must be injected whenever _any_ external provider is on rather
  than behind one of them.

There is no `useRs256` flag. RS256 is unconditional because the RSA parameters are
required, which is why Identity's `Jwt__SigningAlgorithm` is a literal `'RS256'` rather than a ternary.

**Conference-day sizing is computed, not parameterized per app**. Five
variables turn the single `conferenceMode` boolean into every capacity number the template varies:

- `conferenceScaledResources`: 0.5 vCPU / 1 Gi in conference mode, the 0.25 vCPU /
  0.5 Gi baseline otherwise. Conference, Engagement, the Gateway and the UI use it.
- `conferenceIdentityResources`: 1.0 vCPU / 2 Gi in conference mode. The comment
  gives the reason: every sign-in is one PBKDF2-HMAC-SHA512 hash (210,000
  iterations for a new hash; a legacy 600,000-iteration hash still verifies and is rehashed), and the
  2026-10-03 rehearsal, run when every hash took 600,000, pinned all four Identity replicas at a 0.5 vCPU limit at
  about five sign-ins a second.
- `conferenceFrontDoorMinReplicas`: 2 in conference mode, else 1. Only the two
  database-free front-door apps read it, and the UI only as its baseline: in conference mode the UI's
  minimum rises to `conferenceScaledMaxReplicas`, because a scale-in would kill the Blazor Server
  circuits on the removed replica. The four database-owning services keep
  a minimum of one replica for cost alone.
- `conferenceScaledMaxReplicas`: 4 in conference mode, else 2. Every app but Notification, which
  stays at a maximum of 2, takes it.
- `conferenceScaledDatabaseNames`: all four service databases, which move from
  Basic to S2 (see the SQL section).

The same boolean raises the per-client-IP rate limits on the Gateway, the UI, Identity and Engagement,
because a whole venue Wi-Fi arrives through one NAT address.

The comment block above them records the sizing evidence: the 2026 conference
peaked at about 67 concurrent users, the 2026-10-02 capacity review sized for about 400, and the
2026-10-03 rehearsal (400 attendees, passed) is why Engagement and the Gateway joined the scaled set.
The Notification **app** is deliberately left out, because its hub sat at 0.03 cores; its database is
in the list, because the rehearsals never loaded it and its 400-user size is unproven. Keeping the surge in the
template rather than in a portal change is what lets `cost-guard.yml` tell an intended surge from
drift (see the Cost budget section).

Per-service SQL connection strings are composed from a shared base: the SQL
server FQDN plus one of two auth segments selected by `useManagedIdentitySql`, the administrator login
and password or the client id of the managed identity that service runs as.
Each is a distinct string pointing at its own database (`ADC_Identity`, `ADC_Conference`,
`ADC_Engagement`, `ADC_Notification`), making the database-per-service boundary explicit in the value
that goes into Key Vault.

The four Service Bus connection strings are resolved via `listKeys()`, each
against its own service's SAS authorization rule (not `RootManageSharedAccessKey`), so the move
to managed identity can revoke them without touching the namespace root and there is no
namespace-wide shared credential (SEC-ADC-26). Once SAS is effectively off they hold the placeholder
`unused` and `listKeys()` is not called. The Redis
connection string is assembled from the instance hostname plus a
`listKeys()` primary key, or with no key at all when `useEntraRedis` is on.

### Application Insights

A workspace-based App Insights component backed by the foundation Log Analytics workspace:

```bicep
resource appInsights 'Microsoft.Insights/components@2020-02-02' = {
  kind: 'web'
  properties: {
    Application_Type: 'web'
    WorkspaceResourceId: logAnalytics.id
    IngestionMode: 'LogAnalytics'
  }
}
```

`IngestionMode: 'LogAnalytics'` routes all telemetry into the workspace tables
(`AppRequests`, `AppDependencies`, `AppTraces`, …) rather than the legacy Classic mode.
Every container app receives `APPLICATIONINSIGHTS_CONNECTION_STRING` and a
per-service `OTEL_SERVICE_NAME` (e.g. `'identity'`, `'conference'`). The `OTEL_SERVICE_NAME` env
var is what Azure Monitor maps to the Cloud Role Name, without it, all services appear as
`"unknown_service"` in the Application Map.

`AddAzureMonitorExporter`, from the `MMCA.Common.Azure.Startup` project, is called by every host after
`AddServiceDefaults` and exports to Azure Monitor whenever `APPLICATIONINSIGHTS_CONNECTION_STRING` is
present (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`), so
OpenTelemetry spans, logs, and metrics reach Azure Monitor in production with one registration call
per host. The ordering is enforced rather than advised: called before `AddServiceDefaults`, the
method throws, because the outbox-poll and probe filter processors that service defaults register
must run before the exporter's batch processor, or the spans they drop are exported anyway.
When the connection string is present the call also registers the marker the core startup
tripwire checks, so a host that receives the connection string without making the call fails at
startup instead of running with no telemetry export.

Seven more shared env entries ride along with the connection string on every app, and all of them
are cost controls, six on the pay-per-GB workspace and one on the Container Apps compute bill:

- `Telemetry__TracesSampleRatio: '0.25'`, head-based trace sampling that keeps
  25% of traces. The Azure Monitor distro installs its own trace sampler over the `ParentBased` one
  that `MMCA.Common.Aspire` sets from this key, so `AddAzureMonitorExporter` hands the same ratio to
  the distro as its `SamplingRatio`. It also turns off the distro's trace-based log sampler, so a log
  written inside a sampled-out trace is still exported.
- `Logging__OpenTelemetry__LogLevel__Default: 'Warning'`, the floor for what the
  OpenTelemetry logging provider ships to Azure Monitor. Serilog still writes Information to stdout
  (container logs), and it is the only console writer: `AddCommonSerilog` removes the default
  console logger provider, so each line reaches `ContainerAppConsoleLogs_CL` once, in the Serilog
  format, rather than twice in two formats. Only Warning and above bills
  against the workspace. The value is set
  explicitly because `OpenTelemetry` is the `ProviderAlias` of `OpenTelemetryLoggerProvider`, so the
  key gates that provider only, and because the service hosts register Serilog as one provider
  alongside OpenTelemetry instead of calling `UseSerilog()`, which would replace the
  `ILoggerFactory` and drop every application log line before it could reach App Insights.
- `Telemetry__DisableHttpClientMetrics: 'true'` and
  `Telemetry__DisableRuntimeMetrics: 'true'`, which drop two high-volume
  instrument groups from the `AppMetrics` stream. The comment records the
  measurement that motivated them: the `http.client.*` connection gauges
  plus the `dotnet.*` runtime instruments were about 65% of AppMetrics ingestion between
  2026-08-03 and 2026-08-09, roughly 290 MB/day of a roughly 500 MB/day stream, while
  the MMCA.Common meters carry the operational signal. Both
  keys are read by `MMCA.Common.Aspire`'s `ConfigureOpenTelemetry`, and the outbound-dependency
  latency the client metrics would have shown is still captured as (sampled) `AppDependencies`
  traces, so this trims volume rather than visibility.
- `Telemetry__DisableAspNetCoreMetrics: 'true'` drops a third instrument
  group: the ASP.NET Core meter family (`http.server.*`, `kestrel.*`,
  `aspnetcore.*`, `signalr.server.*`) was 73% of workspace ingestion between 2026-09-22 and
  2026-09-28, and no alert reads it. Request latency and failure alerting
  queries `AppRequests`, the request telemetry rather than the metric stream, so this trims volume
  without blinding an alert; it does mean the `http.server.request.duration` histogram does not
  ship. The key is read by the same `ConfigureOpenTelemetry`, which
  drops the whole `Microsoft.AspNetCore.*` meter family through a View
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`).
- `AzureMonitor__EnableLiveMetrics: 'false'` is the one entry aimed at
  compute rather than ingestion. Live Metrics is on by default in the Azure Monitor distro and keeps
  every replica talking to the Live Metrics service whether or not anyone has the blade open. On
  Container Apps that chatter decides the bill: measured on 2026-09-28, every
  app sat right on the idle-billing line (about 0.011 cores against the 0.01 threshold, about 950 B/s
  inbound against 1,000), so 64% of vCPU-seconds billed at the active rate, eight times the idle
  rate. The key lives under `AzureMonitor`, not `Telemetry`, because the distro binds its own
  `AzureMonitor` configuration section, and MMCA.Common pins that the key actually reaches it
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Startup.Tests/Telemetry/LiveMetricsConfigurationTests.cs`),
  so a distro change that stopped honoring it fails a test instead of silently restoring the chatter.
- `OTEL_METRIC_EXPORT_INTERVAL: '300000'` is the second stage of the
  AppMetrics cost control, and it works on cadence rather than on instrument selection. AppMetrics remained
  about 63% of workspace ingestion after the client and runtime groups were dropped (measured
  2026-08-01 to 2026-08-22). The exporter ships **cumulative** aggregates, so
  stretching the export interval from the SDK default of 60s to 300s drops roughly 80% of the
  remaining datapoints without losing the signal: every alert window in this template is 15 minutes
  or longer, so a 5-minute export cadence still lands datapoints in every window.
  This is the standard OpenTelemetry SDK env var, read by the periodic exporting metric reader
  rather than by any MMCA.Common code.

Every one of the six apps gets all seven: Identity, Conference, Engagement, Notification, Gateway,
UI. They are declared once as Bicep variables, so a value changes in one place. Each app's `env` array
still lists them by name, and no test checks that list, so a new app has to add all seven itself.

The Gateway carries one more, and it is the only per-host entry in the set:
`Logging__LogLevel__Yarp: 'Warning'` (`yarpLogLevelEnv`).
YARP writes two Information lines per proxied request (`HttpForwarder` events 9 and 56) to stdout,
which Container Apps ships to Log Analytics as `ContainerAppConsoleLogs_CL`. The comment records the
measurement behind it: about 177k lines and 77 MB per week between 2026-09-13 and 2026-09-19, the
largest console-log stream in the workspace, and a duplicate of what `AppRequests` and
`AppDependencies` already record. The comment calls the Gateway the only host that references YARP. That
is not quite so: the UI web host forwards browser API calls through YARP's `IHttpForwarder` (the
same-origin proxy in `MMCA.Common.UI.Web`) and does not get this floor. The
floor is `Warning` rather than anything higher so the forwarder's error lines still ship.

[Rubric §13, Observability & Operability] assesses whether the system ships distributed traces,
structured logs, and metrics to a queryable backend. The workspace-based App Insights with
per-service Cloud Role Names gives an Application Map of all six apps, distributed traces (sampled at
25%), and Kusto-queryable logs.

### SLO alerts as code, [ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html)

The SLOs are declared as **data**: an array of records named `sloAlertSpecs` carrying `key`, `description`, `query`, `timeAggregation`,
`metricMeasureColumn`, `threshold` and `severity`, plus four optional fields that only one entry sets
(`enabled`, `windowSize`, `evaluationFrequency`, `autoMitigate`). A Bicep `for` loop materializes one
Log Analytics `Microsoft.Insights/scheduledQueryRules` per spec. There are
**six** specs:

| Alert key | KQL source | Threshold | Window | Severity |
|---|---|---|---|---|
| `failed-requests` | `AppRequests` where `Success == false`, excluding 401, 404, 429 and 499 | > 10 rows | 15 min | 2 (Error) |
| `request-rejections` | `AppRequests` answered 404 or 429, excluding crawler probes on `/robots.txt` and `/sitemap.xml` | > 50 rows | 15 min | 3 (Warning) |
| `server-response-time` | HTTP rows of `AppRequests` only: excludes `/hubs/`, `ResultCode` 101 and rows with no `Url`; `avg(DurationMs)` over windows holding at least 5 requests and no Container Apps revision event | > 3000ms | 15 min | 3 (Warning) |
| `dependency-failures` | `AppDependencies` where `Success == false`, excluding 401/499, any call in an operation whose request answered 499, and any window with a Container Apps revision event | > 10 rows | 15 min | 2 (Error) |
| `resilience-circuit-open` | `AppMetrics` where `Name == "resilience.polly.strategy.events"` and `Properties["event.name"] == "OnCircuitOpened"` | > 0 rows | 15 min | 2 (Error) |
| `ai-scoring-token-ceiling` | `AppMetrics` sum of `mmca.ai.input_tokens` and `mmca.ai.output_tokens` | > `aiScoringTokenCeiling` (2,000,000) | 2 days, evaluated every 12h | 3 (Warning) |

**The KQL predicate is the whole point of using log queries.** Three of the rules (`failed-requests`,
`server-response-time` and `dependency-failures`)
cover signals that paged on routine traffic as metric alerts, because a metric alert cannot express a
status-code or URL predicate. The
template records the real incidents: one window held 8x401 plus 2x499 plus a
single readiness 503 and zero other failures, all from one browser session retrying with an expired
token; five long-lived SignalR hub connections averaging 11.3s dragged the fleet-wide average to
5539ms against a 3000ms threshold while every real request was fast (a hub connection reports its
**connection lifetime** as request duration); a single Azure-hosted crawler produced 12
`robots.txt` / `sitemap.xml` 404s inside one 15-minute window; and the 10/6, 10/9 and 10/10 pages
were scanner and crawler bursts (a caller guessing API paths, a secrets scanner probing `.git/HEAD`,
a crawler sending HEAD to every speaker page until the UI rate limiter answered 429) with no fault
behind them. There is no custom domain, so real users arrive on the same
hosts and the host cannot tell the two populations apart.

**So 404 and 429 are counted by a volume rule of their own, not by `failed-requests`**. `failed-requests` keeps a threshold of 10 over every other failure, so a
genuine 400, 409 or 5xx burst pages at that number; `request-rejections` pages at severity 3
only above **50** rejections in a window, a line every scanner burst of the preceding 30 days stayed
under and both 2026-10-03 load-test windows crossed (619 and 1909 rows). The crawler-etiquette paths
are excluded by name inside `request-rejections`. The split is a precision choice, not a sensitivity cut: a broken route under real
traffic still pages, as a rejection volume rather than as a failure count.

**`dependency-failures` drops the dependency rows of operations whose request answered 499**. A dependency call cancelled because its caller disconnected logs
`ResultCode` 0 with `TaskCanceledException`, never 499, so the plain 499 exclusion missed it; ten of
the twelve rows in the 10/10 page were that. The query anti-joins on the `OperationId` of 499
requests, so a genuine timeout (a `TaskCanceledException` with no 499 parent) still counts.

**`server-response-time` and `dependency-failures` skip any window in which
`ContainerAppSystemLogs_CL` records a `RevisionCreation` or `RevisionUpdate`**, that is, a deploy. A
rollout's own transient peer failures are not a dependency incident. For the response time, the window
can hold only the post-deploy probes, one of them a cold first
request, so the 5-row floor below does not stop the page (Store paged at 3,067 ms on 10/10 from five probe
rows). The template counts what that costs: those events covered 77 windows in the 30 days to
2026-10-10, all deploys, and a slow release still pages in the next window.

`server-response-time` is also restricted to
HTTP requests, because the `/hubs/` name filter does not cover the whole connection problem. Two
more kinds of `AppRequests` row carry a duration that is not request latency: SignalR hub and
Blazor circuit connections, which surface as `ResultCode` 101 (the WebSocket upgrade) and report
connection lifetime, and the background `InternalCommandExecute` / `OutboxProcess` spans, which are
Consumer-kind and carry no `Url`, so `isnotempty(Url)` drops them. The query also counts rows
alongside the average and keeps a window only when it holds at least 5 requests, so one cold request
on a quiet window cannot page. The filters choose the population the average is taken over, not the
3000ms bar it is held to.

**`resilience-circuit-open` is the one request-side SLO spec that reads a metric rather than a
request or dependency row.** `MMCA.Common`'s resilience pipelines emit the standard Polly
`resilience.polly.strategy.events` instrument, and the rule filters it to the `OnCircuitOpened`
event name on the `Properties` bag. Its threshold is **0**, so it fires on the **first** breaker
opening rather than on a rate, and the comment gives the reason: an open
circuit is already the failure mode the retry budget existed to absorb, and every caller behind it
is failing fast until the break window elapses, so there is nothing to average. That puts it in the
same "any hit is the incident" class as the outbox dead-letter rule below.

The `union(...)` in the criteria supplies `metricMeasureColumn` only for the two
aggregate rules (`server-response-time` and `ai-scoring-token-ceiling`). Omitting it (the empty-string
case) makes a rule count returned **rows**, which is
what the four row-count SLOs want.

**Evaluation frequency matches the window: `PT15M` over `PT15M` with `autoMitigate: true`**, as the loop's defaults. The template records why it
does not evaluate more often: a scheduled-query rule is
billed per evaluation, and the 5-minute tier costs $1.47/month per rule against about $0.50 at 15
minutes. A 5-minute frequency over the same 15-minute window would only add overlapping evaluations
of the same data. The cost is detection latency: a breach
is noticed within 15 minutes rather than 5, which is why the fast path is covered by the deploy
smoke gate rather than by these rules.

**Those three cadence fields, and `enabled`, are read with a safe dereference and a default**
(`spec.?evaluationFrequency ?? 'PT15M'` and its siblings), because
exactly one entry needs something else: the AI token ceiling evaluates a two-day window twice a day
and switches itself off when no provider key is deployed. Each of the four
reads carries a `#disable-next-line BCP187`, and the reason is a failed pipeline rather than
tidiness: Bicep infers the array's element type from the entries that omit
the optional fields and reports an **Info** diagnostic on each read, and the deploy action runs with
`failOnStdErr`, so an Info line on stderr failed the step after the deployment itself had already
succeeded (2026-09-21, run 35567591059). It is the ARM-limit lesson of the AI alert below seen from
the other side: a template can be valid and applied while the pipeline that carried it still goes
red.

**The `-v2` suffix in the rule names is load-bearing.** It is part of a rule's identity in Azure, so
renaming a rule would create a second one alongside the live one rather than update it. ADR-062 records
where it came from: the scheduled-query rules replaced metric alerts under the unsuffixed names, and
Incremental ARM never deletes a resource that simply leaves the template, so the replacements took names
of their own. The template declares no metric alert for an SLO signal. The severity-1
availability metric alert is separate and stays, because availability has no status-code confound.

The action group has an **unconditional** email receiver, which is the direct
consequence of `alertEmailAddress` being a required parameter. Every scheduled query rule, both metric
alerts and the cost budget route to it. One group, one
receiver, no severity routing: severity is triage metadata, not a delivery decision.

Each SLO alert is paired with a same-severity triage section in `MMCA.ADC/infra/OPERATIONS.md`,
and that pairing is enforced by a framework fitness test rather
than by discipline: `ObservabilityConventionTestsBase` parses this template between the literal
anchors `var sloAlertSpecs` and `resource sloAlerts`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs`)
and fails the build in both directions. ADC raises the base class's floor of three discovered specs
to six (`MinimumAlertSpecs` in
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs`),
so a parse-anchor drift that found fewer specs fails rather than passing vacuously. That gate is covered in
[group 29](group-29-testing-infrastructure.md#observabilityconventiontestsbase); it is not
duplicated here. Note the coverage boundary, which the runbook itself spells out:
only alerts inside that parse window are scored by that gate, so the triage of the operational rules
and the availability alert below deliberately sits
under `####` headings so the parser does not read them as SLO runbook sections. An ADC test covers the
loop-declared part of them:
[`OriginRefusedAlertTests`](group-29-testing-infrastructure.md#originrefusedalerttests)`.EveryLogAlert_HasARunbookSection`
fails when an entry of `scheduledQueryAlertSpecs` has no `####` section. The standalone rules and the two
metric alerts have no such check.

### Operational and availability alerts

Beyond the six SLOs, `main.bicep` provisions **eleven** more scheduled query rules from
`scheduledQueryAlertSpecs`, all severity 2 on a
15-minute evaluation over a 15-minute window, each a `Count` of its query's
rows compared against the spec's `threshold`. The comment block above them records how a log query picks its table: a log call that passes an exception is
exported as an `AppExceptions` row, never an `AppTraces` row, so a rule over lines that may or may not carry an
exception reads both tables, and a rule whose line always or never carries one reads just that table.

- `outbox-dead-letter` fires on **any** hit
  (`threshold: 0`) of an `AppTraces` or `AppExceptions` row at Error or above containing
  `dead-lettered`. The retries-exhausted line passes the last exception, so it lands in
  `AppExceptions`; the type-unresolvable line does not, so it lands in `AppTraces`. An outbox
  message that exhausted its retries means an integration event was permanently lost. The query
  excludes rows starting `Integration event`, the broker receive pipeline's
  own dead-letter line, because the broker dead-letter metric alert below owns that signal and one
  consumer failure should raise one alert, not two. It does not exclude the internal-command processor's
  own `dead-lettered` Error lines, so a dead-lettered internal command fires it too, and the runbook
  tells the operator to keep only the rows that start with `Outbox message`. An outbox message is
  dead-lettered only when its retries run out or its type cannot be resolved, so a processor that is slow or stuck never trips it: `outbox-backlog-age` below covers that
  case.
- `sql-dependency-failures` fires above 10 failed SQL dependency calls. Every
  service owns exactly one database, so a burst here means a service cannot reach its own DB, which
  also stalls its outbox drain.
- `revision-activation-failed` exists to catch a failure the rest of the
  alerting stack is blind to. It queries `ContainerAppSystemLogs_CL` for `Reason_s startswith
  "Deployment Progress Deadline Exceeded"` and fires on any hit. When a revision's readiness probe
  never goes green, Container Apps keeps the **previous** revision serving: nothing outside-in
  degrades, every SLO stays quiet, and the deploy looks fine while the newly built code never takes
  traffic. The comment names the incident that motivated it: the 2026-08-29
  Redis readiness regression. The rule works at all only because the environment's
  `appLogsConfiguration` sends platform system logs to the same workspace.
- `signalr-backplane-errors` fires on any
  `AppTraces` or `AppExceptions` row at Warning or above (`SeverityLevel >= 2`) whose
  `Properties.CategoryName` starts with `Microsoft.AspNetCore.SignalR.StackExchangeRedis`; the
  connection-failure line carries its exception, so it lands in `AppExceptions`. The failure it
  catches is silent by design: when the Notification backplane loses Redis, each replica keeps
  serving its own connections, so a push issued on one replica stops reaching clients held by
  another, and readiness stays green on purpose, because making Redis a readiness dependency would
  take the whole hub down during a blip. `otelLogLevelEnv` exports Warning and above, and
  Notification sets no category override below that.
- `outbox-backlog-age` reads `AppMetrics` rather than
  `AppTraces`: it fires when `MMCA.Common`'s `outbox.oldest_pending.age` gauge, the age in seconds
  of the oldest deliverable row per data source, reports a `Max` above 900. Delivery normally takes
  seconds and the 300-second fallback poll bounds an idle source, so a row older than 15 minutes
  means the broker is refusing publishes or the drain cannot keep up, neither of which dead-letters
  until every retry is spent. This is the backlog alarm `outbox-dead-letter` cannot be. The comment
  also names its blind spot: the gauge is sampled at the start of each processing cycle, so a
  processor that stops cycling freezes it at its last value, and a dead host is left to the
  availability and SQL rules.
- `outbox-broker-circuit-open` fires when the
  `broker.circuit.open.count` metric has a `Sum` above zero. The outbox's own broker circuit breaker
  is built without Polly telemetry, so the resilience-circuit-open SLO rule cannot see it. The metric
  counts the publishes an open breaker refused, not the openings, and each host has its own breaker, so a hit
  means that service's publishes to Service Bus are failing fast and its outbox is backing up (the
  comment in the template says it counts openings; `OutboxProcessor` adds one per refused row).
- `live-broadcast-dropped` fires on any `AppTraces`
  row at Warning or above containing "Live channel broadcast dropped under backpressure", the line
  Engagement's `LiveChannelPublishQueue` logs each time it drops a live broadcast (poll results,
  question updates). Attendees see a stale live view while nothing fails outright, so that drop line
  is the only signal.
- `native-push-failed` fires on any `AppExceptions`
  row at Warning or above whose template contains "native (OS-level) delivery failed", the line
  MMCA.Common's `DeliverPushNotificationPageInternalCommandHandler` logs with the send exception. The Notification Hubs
  sender attempts every chunk on both platforms and reports the first failure, so one hit means some recipients
  missed the OS notification while the inbox and SignalR legs still delivered.
- `internal-command-backlog-age` is the
  internal-command twin of `outbox-backlog-age`: MMCA.Common's `internal_commands.oldest_due.age`
  gauge reporting a `Max` above 900 seconds. Production polls every 60 seconds, so a row 15 minutes
  overdue means the processor is wedged or a handler keeps failing short of its last attempt.
- `mcp-tool-refusals` fires above 10 `AppTraces` or
  `AppExceptions` rows at Warning or above under the `MMCA.Common.Mcp.ToolCalls` logger category.
  MMCA.Common writes one line per MCP `tools/call` there, at Warning for a tool error, an exception
  or a refusal (`Mcp.ToolUnavailable`, `Mcp.Forbidden`, `Mcp.RateLimited`), while completed calls
  log at Information and never reach the workspace. A breach is a client probing tools it may not
  call or a tool that keeps failing; the `mmca.mcp.tool.calls` counter, tagged by tool and outcome,
  tells the two apart. The line names the tool, outcome and caller subject, never the arguments.
- `origin-refused` fires on **any** `AppTraces` row at Error or above containing "and origin signing is
  enforced", the line MMCA.Common's
  [`OriginSigner`](group-14-module-system-composition.md#originsigner) logs each time it refuses the identity on a broker message, an
  outbox row or an internal-command row because it is unsigned or fails verification. Either one service
  holds a different key, or somebody who can write to the broker or to a service database is forging an
  identity. The line carries no exception, so `AppTraces` alone is enough.

**The consumer-side twin of `outbox-dead-letter` is a metric alert, not a log query**
(`brokerDeadLetterAlert`). The native transport delivers every event a host
consumes to that host's one queue, and its receive pipeline dead-letters a message it gives up on
into that queue's native dead-letter sub-queue: every retry and scheduled redelivery spent, a body that
does not deserialize, an event the host has
no subscription for, an event older than the inbox horizon, or an origin signature that does not
verify. Service Bus also puts a
message past the queue's max delivery count there. The comment explains why the
signal is the namespace metric: `DeadletteredMessages`, split by
`EntityName`, counts what is sitting in each dead-letter sub-queue, so it catches every one of those
causes, while the host's own log covers only the exhausted handler and the unverified origin at Error
(the poison, unknown-event and past-horizon
cases log at Warning and the broker's max-delivery dead letters log nothing). The rule is severity 2,
`Maximum > 0` over a `PT15M` window, filtered to the three host queues (Notification consumes nothing,
so it has none), so it
fires while anything waits in any of them and resolves once an operator has replayed or discarded
it. The two rules split the delivery path: the outbox rule means an event never left the producer,
this one means an event reached the consuming service and was never applied.

Every one of the eleven log rules and the broker dead-letter rule has a `####` triage section in the
runbook (`MMCA.ADC/infra/OPERATIONS.md`), and so do the ingestion-cap rule and the availability alert
below and the six security rules of the next section. They
sit under `####` headings inside "Operational alert runbooks" precisely so the
SLO parser does not read them as SLO sections, which is the coverage boundary described
above.

**A standalone rule watches the detector itself** (SEC-ADC-47).
`logIngestionCapAlert` is named `${prefix}-alert-log-ingestion-cap-reached`, fires at severity 2 on
any hit, and queries `_LogOperation` for an `Ingestion` / `Data collection Status` record whose
`Detail` contains `OverQuota` **or** `ApproachingQuota`. The second term is the
early warning, the one Store's equivalent rule already reads: it gives an
operator the chance to raise the cap or stop the source before ingestion goes dark, rather than
learning about the blind detector after the fact. Three decisions in it are worth reading:

- **Why it exists at all**. Every log-based rule on this page queries the Log
  Analytics workspace, and the workspace has a daily ingestion cap (`dailyQuotaGb` in `foundation.bicep`). Once
  that cap is reached, ingestion stops for the rest of the UTC day and all of those rules evaluate
  empty data: the failure mode is not a missed alert, it is a blind detector that keeps reporting
  healthy. That also makes tripping the cap a viable first move for an attacker, which is why the
  cap itself pages.
- **Why `_LogOperation`**. That table is **cap-exempt**: it keeps recording
  after ingestion stops, which is the only reason a rule can fire at the moment it matters.
  Application tables (`AppRequests`, `AppTraces`, and the rest) cannot be exempted individually, so
  alerting on the cap event is the available control rather than table-level carve-outs.
- **Why `windowSize: 'PT1H'` against `evaluationFrequency: 'PT15M'`**. The cap-reached record is written **once**. Overlapping windows are what stop an
  ingestion-latency skew from dropping that single row between two non-overlapping 15-minute
  buckets.

An outside-in availability signal sits alongside them: a standard URL-ping web test probes the public Gateway `/health` every **900 seconds** from three Azure
locations (East US, North Central US, South Central US), bound to the App Insights component via a
`hidden-link` tag. The template records the cadence trade: standard web
tests bill per location-execution, three locations every five minutes came to $13.39/month on this
subscription, and the **locations are unchanged**, so the 2-of-3 confirmation that keeps a
single-location blip from paging is intact and only detection latency moves, from about 5 minutes
to about 15.

Its severity **1** alert fires on a `failedLocationCount` of 2, and its
window had to move with the probe: `evaluationFrequency: 'PT15M'` over `windowSize: 'PT15M'`. The
reason is worth reading, because it is the failure mode a naive cadence change would have
introduced: at `Frequency: 900` each location reports once
per 15 minutes, so a `PT5M` window would usually be **empty** and the rule would evaluate nothing.
`PT15M` restores exactly one result per location per window, which is what `failedLocationCount`
counts, so the 2-of-3 threshold keeps its meaning without being renumbered. The runbook explains the
other non-obvious part: `/health` is the Gateway's full health aggregate
and includes one `downstream-{name}` check per service, so a perfectly healthy Gateway can still fail
this probe because a backend is unhealthy. Those downstream checks are tagged `optional`, which keeps
them out of `/health/ready` and means they never take the Gateway out of rotation: the web test sees
a backend failure, the Gateway's own readiness does not.

[Rubric §29, Resilience, Reliability & Business Continuity] assesses whether the system can detect
degradation automatically and notify operators. The request, latency, dependency and circuit SLO rules,
the eleven operational rules, the broker dead-letter alert
and the sev-1 availability alert all route to the same action group as the cost budget, giving the
on-call operator an automated signal for error rate, latency, dependency failures, permanent event
loss, database reachability, a silently failed rollout, a SignalR hub split into per-replica
islands, and total entry-point outage. The 2026-09-02
cadence changes are the honest counterweight: this stack trades roughly ten minutes of detection
latency for a materially smaller monitoring bill, and the deploy-time gates carry the fast path.

### Security signals: auth-failure spike, 403 burst and key-ring access

Standalone scheduled-query rules watch the deployment from the **security** side, the
first two ported from Store's SEC-Store-54. The template states why they exist: every other request-based rule is an availability signal, and
`failed-requests` deliberately excludes 401 (with 404, 429 and 499). That exclusion is SLO noise
reduction, but its side effect is that a credential-stuffing run against the login
route produces nothing but filtered-out 401s and pages nobody. Watching the traffic separately keeps
the SLO query untouched.

Both request rules measure a **value**, not a row count. Every host samples
traces at 25%, so one `AppRequests` row may stand for several real requests; request rows are
therefore weighted by their `ItemCount` column. Each request is also recorded at two hops (Gateway and
service): the auth rule halves its request part for that, and the 403 rule sets its threshold at twice
the number it means. Failed password sign-ins come from the `mmca.auth.signin` counter, a metric that head
sampling never touches.

- `${prefix}-alert-auth-failure-spike` sums two parts:
  failed password sign-ins from `mmca.auth.signin` with outcome `invalid_credentials` or
  `locked_out` (ADR-029 lockout), counted once at Identity, plus every **other** 401 or 429 on an
  `/Auth` route, `ItemCount`-weighted and halved, with `/Auth/login` left out because its failures
  are already the counter half. It fires at severity 2 above **25**, a
  threshold counted in real failures. The gateway's own auth-tight 429s
  on `/Auth/login` never reach Identity, so a single-IP flood there is the request-rejections rule's
  to page; a distributed low-and-slow campaign, each failure of which reaches Identity, is what this
  rule is for.
- `${prefix}-alert-forbidden-burst` fires on more than **20**
  `ItemCount`-weighted `403` rows, roughly 10 real denials after the hop
  double count, at severity **3**. A 403 means the caller authenticated and was
  then denied by permission policy, which in normal operation is close to zero because the UI does
  not offer actions a user lacks the permission for; a burst means a replayed token probing
  resources it does not own, or a permission regression shipped by a deploy. Severity 3 marks it as an investigate signal, not a page-at-night one.
- `${prefix}-alert-key-ring-access` watches the private
  `dataprotection-keys` container, whose `keys.xml` protects every session cookie and antiforgery
  token. It reuses the blob audit stream the storage account already sends
  to `StorageBlobLogs`, so it adds no ingestion, and fires at severity 2 on any **successful**
  request there that is not OAuth from one of the three expected identities (the shared apps
  identity kept as the rollback identity, and the identity and UI app identities), which covers the
  account key, a SAS and an anonymous read. Two query details were measured against the workspace: `StatusCode` is a string column, so it is cast with `toint()` (a numeric
  comparison is a semantic error that fails the whole deployment at apply time), and `TrustedAccess`
  is excluded because it is the storage resource provider acting for a template
  deployment, which would otherwise fire the rule on every deploy. The audit-trail DELETE half is
  deliberately left out until the services sign in with their own SQL identities.

**Key Vault secret reads and registry pushes.** Two more rules sit behind `enableSecuritySignalAlerts`
beside `sqlAuthFailureAlert`, and both page on a principal that is not on an expected list.
`keyVaultSecretReadAlert` watches `SecretGet` by an
unexpected caller (an operator, a stolen deploy token, or a workload that should not hold the grant).
The expected readers are every app identity plus the shared one kept as the rollback identity; the deploy identity is absent because it writes secrets through ARM and
never reads them on the data plane, and the comment records the measurement behind the list: all
58,033 successful `SecretGet` rows came from the apps identity.
`registryPushAlert` exists because an unchanged image's deploy leg re-tags
whatever `:latest` names, so whoever can push under `:latest` decides what a later deploy runs. Only
the deploy identity writes images, as a `Push` under its principal id and an `importImage` re-tag
under its client id, so both ids are expected. The deploy identity is an
`existing` reference used only inside the gated rule, so a deploy with the gate off neither reads
nor requires it. The queries were run against the production workspace
over 30 days before they were added, because a query that does not resolve fails the whole
deployment at apply time.

Three choices are worth noticing. The rules are standalone resources rather than
`scheduledQueryAlertSpecs` entries because that loop pins severity 2 and the 403 burst is severity 3,
and they are declared outside the `sloAlertSpecs`..`sloAlerts` parse window so the fitness test does
not demand an SLO runbook section for them; their triage sits under `####`
headings instead. There is no dedicated 429 rule, because `request-rejections` already
pages on a sustained 404/429 volume, and the template accepts that a lockout storm on `/Auth` can page
both rules, since the two runbooks read it differently. All of them use `PT15M` over `PT15M`, well inside the P2D window cap: a longer ISO 8601 value compiles but
fails the whole deployment at apply time, after the container apps have already moved.

[Rubric §11, Security] assesses whether attacks against the system are detectable, not only
preventable. The two request rules are that detection layer for the authentication and authorization
boundaries: lockout (ADR-029) and the rate limiter prevent, and these page when prevention is being
exercised at an abnormal rate. The other rules do the same for the key ring, the database sign-in, the
vault and the registry.

### AI-scoring token-ceiling alert

One rule in the template watches a **third-party** meter, and it is the only SLO spec that
configuration can switch off. It is the sixth entry in `sloAlertSpecs`, so the
loop provisions it as `${prefix}-alert-ai-scoring-token-ceiling-v2` like every other SLO rule. It
fires at severity **3** and compares a two-day token total against the `aiScoringTokenCeiling`
parameter:

```bicep
key: 'ai-scoring-token-ceiling'
query: 'AppMetrics | where Name in ("mmca.ai.input_tokens", "mmca.ai.output_tokens") | summarize AggregatedValue = sum(Sum)'
timeAggregation: 'Total'
metricMeasureColumn: 'AggregatedValue'
threshold: aiScoringTokenCeiling
severity: 3
windowSize: 'P2D'
evaluationFrequency: 'PT12H'
autoMitigate: true
enabled: hasAiApiKey
```

Five decisions in it are worth reading, because each one is a constraint rather than a preference:

- **Why it lives inside the SLO array**. The alert-to-runbook pairing gate
  regex-parses only the text between its two literal anchors, so an entry assembled with a `concat`
  or declared as a standalone resource would be invisible to it. Inside the array it is gated like
  the other five, and its triage is the gated `###` section for
  `adc-prod-alert-ai-scoring-token-ceiling-v2` in the runbook. The same
  comment warns that because the anchors are literal strings, neither may appear in a comment inside
  the block either.
- **Why the rule exists at all**. Every scored submission is a paid call to
  the configured provider, and an organizer can trigger a full pass over an entire event's
  submissions. Nothing in the Azure budget resource sees that spend: it lands on the provider's
  invoice, not on the subscription. The cost risk is therefore a repeated or runaway pass, and this
  rule is the only signal that notices one.
- **Why it queries `AppMetrics`**. The counters `mmca.ai.input_tokens` and
  `mmca.ai.output_tokens` come from the **framework** meter `MMCA.Common.AI`: the governed
  `IChatClient` meters every model call, so they are not per-service. In a workspace-based component
  the classic `customMetrics` table surfaces under its workspace-schema name `AppMetrics`, the same
  schema family the other SLO rules query, with `Name` / `Sum` / `ItemCount` as its measure columns.
  The comment also closes the obvious worry: the metric-group switches
  described in the App Insights section drop only the http-client, runtime and ASP.NET Core instrument **groups**,
  so an application meter like this one keeps exporting.
- **Why `windowSize: 'P2D'` and `evaluationFrequency: 'PT12H'`**. These are the
  entry's overrides of the loop's 15-minute defaults, and both values are pinned by ARM-side limits
  that `az bicep build` cannot see, each learned from a rejected production deployment on 2026-09-05
  (`InvalidRequestContent` both times). Two days is the longest data range a scheduled query rule
  will evaluate: the first cut asked for a 30-day lookback through `overrideQueryTimeRange` and ARM
  rejected the **whole deployment** ("OverrideQueryTimeRange of 43200 minutes is not supported ...
  2880", run 33972401924). Twelve hours is then the least frequent cadence a **stateful** rule
  accepts: the second cut used `P1D` and was rejected with "Stateful rules can not run in a frequency
  greater than 12 hours. Either reduce frequency, or set 'AutoMitigate' property to false" (run
  33975403549). That is the failure mode worth remembering: an unsupported alert property does not
  degrade the alert, it fails the infrastructure deploy that carried it. `autoMitigate: true` stays on deliberately, so the alert resolves itself once the two-day window
  rolls past the spike, and the second daily evaluation is the price of keeping it. A two-day rolling
  total against a single-pass envelope is the honest runaway signal anyway, since one legitimate pass
  fits inside it and a repeated one does not.
- **Why severity 3 and why `enabled: hasAiApiKey`**. Nothing is
  down when a budget ceiling is crossed, so it must not page the way the sev-1 availability and sev-2
  failure rules do. And with no API key deployed the feature is inert and emits nothing, so an
  enabled rule could only ever evaluate zero while still billing per evaluation. The rule is
  therefore always provisioned and disabled rather than omitted, which keeps its name and its
  runbook pairing the same whichever way the key is set.

It routes to the same action group as every other SLO rule. Its runbook
walks the triage in four steps: confirm the shape of the spend in
`AppMetrics`, attribute it to passes through the `Conference.ScoreEventSessions.v1` internal-command
rows, decide whether it is one legitimate large pass, a repeat or a runaway, and raise the ceiling
only after the last two are ruled out, since a ceiling raised to silence a loop buys the loop a
bigger budget.

[Rubric §31, Cost Efficiency / FinOps] assesses whether cost is actively monitored, bounded and
governed. This rule extends that discipline past the Azure bill: the budget resource below bounds
subscription spend, `cost-guard.yml` bounds a surge left un-reverted, and this bounds the one meter
that neither of them can see, with the envelope itself expressed as a reviewable Bicep parameter
rather than as an assumption inside the scoring code.

### SLO workbook

A saved Azure Monitor workbook renders the three SLO signals an operator watches as trends (failed
requests, response time and dependency failures) plus the 404/429 rejections and the top exceptions.
Its request, dependency and exception tables split by service through
`AppRoleName` (which is the `OTEL_SERVICE_NAME` value). The circuit-open and AI token alerts have no
tile. The workbook is bound to the Log Analytics
workspace and embeds `workbooks/adc-slo-workbook.json` at **compile time** via `loadTextContent`, and the JSON stays independently validatable as a file. Its tiles use the
alerts' own filters: the failed-request tiles leave out 401/404/429/499, the latency tile leaves out SignalR hub
rows, `ResultCode` 101 and Url-less spans, and the dependency tile leaves out 401/499 and calls under
a client-aborted (499) request. What they do not repeat is the deploy-window skip and the
5-request floor, so a tile can show a rollout spike its alert ignores. The pairing is kept by hand:
the comment says to change `sloAlertSpecs` and the JSON together. MMCA.Store's
`store-slo-workbook.json` charts the same signals with the same filters. A test does hold a workbook in place,
though: ADC's `ObservabilityConventionTests` subclass raises only the spec floor and inherits the
base class's `RequireWorkbook` switch, which is on by default,
so deleting this resource would fail `MonitoringWorkbookOrDashboard_IsProvisioned_WhenRequired`. It checks that
some workbook or dashboard resource exists, not that the JSON matches the alerts.

MMCA.Common's reference sample (`samples/deployment/main.bicep`) reaches the same goal by another route: it has no workbook JSON file at all and
generates the workbook from its own `sloAlertSpecs`, one KQL table tile per spec that runs that
spec's own query against the workspace the rules scope to, behind a time-range
parameter defaulting to 15 minutes. Adding an alert therefore
adds its tile, and a tile cannot drift from the query that pages. The resource name is a
GUID derived from the resource group and prefix, because a workbook's name must be a
GUID and deriving it keeps redeploys updating the same workbook. Like ADC, the sample is held by the same
base test, and its architecture test also restates the
`RequireWorkbook` default explicitly
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs`),
so the build fails if the sample stops declaring a `Microsoft.Insights/workbooks` or `Microsoft.Portal/dashboards`
resource.

### Cost budget

```bicep
resource costBudget 'Microsoft.Consumption/budgets@2023-11-01' = if (enableBudget) {
  properties: {
    amount: monthlyBudgetAmount      // default: $200 USD
    timeGrain: 'Monthly'
    notifications: {
      Actual_GreaterThan_80_Percent: { threshold: 80, thresholdType: 'Actual' }
      Forecasted_GreaterThan_100_Percent: { threshold: 100, thresholdType: 'Forecasted' }
    }
  }
}
```

The budget is scoped to the entire resource group (no tag filter) and covers the whole ADC
footprint. It fires at 80% of actual spend and 100% of forecasted spend, notifying both the email
address and the SLO action group. The primary guard this budget
provides is against an un-reverted conference-day surge: the surge raises the SQL tier and the Container
App sizing and replica caps, and left running for weeks it would push the monthly bill
well past $200 and trigger both thresholds long before the billing cycle closes. The
`cost-guard.yml` workflow is the same guard from the other direction: it is one of the `deploy` job's
required gates (the `cost-guard` job in `deploy.yml` calls it with `deploy_gate: true`), it also runs
daily on its own schedule, and it
flags a database off the Basic tier or an app whose `maxReplicas` exceeds the `BASELINE_MAX_REPLICAS`
of 2. A surge is not always drift, so the
verdict reads the same `CONFERENCE_MODE_UNTIL` variable that switches `conferenceMode`
and has four outcomes: a surged footprint
inside the window passes as expected; after the window it passes only when the caller is the deploy
gate, because that deploy is the one that applies the template at baseline and so reverts it; the
same state from a standalone run fails with the revert instructions; and a surge with no window at
all is out-of-band drift that blocks every deploy. The "Build deployment parameters file" step in
`deploy.yml` applies the identical date rule, and its comment asks for the two to be kept in step. The recovery move for
the last case routes the revert through an expired window (`OPERATIONS.md`), because a plain
re-run cannot clear a gate the deploy job itself needs.

`enableBudget: bool` allows disabling the resource when the deploy identity
lacks `Microsoft.Consumption/budgets/write`, so the rest of the deploy still applies.
`budgetStartDate` is pinned at creation and must not change on an existing
budget, ARM rejects start-date changes on update. The parameter description records this
constraint directly so future operators don't hit the ARM error.

[Rubric §31, Cost Efficiency / FinOps] assesses whether infrastructure cost is actively
monitored, bounded, and governed. The budget resource, the `enableBudget` escape hatch, the
workspace daily ingestion cap, the 25% trace sampling, the Warning log floor, the three
metric-group disables, the Live Metrics switch-off, the 300-second metric export interval, the 30-second readiness probes, the
15-minute alert and web-test cadences, the AI-scoring token ceiling on the one meter Azure cannot
see, the 0.25 vCPU baseline container sizing (with its conference surge confined to a dated window), the three-step daily
ACR purge task, the `commonTags` applied to every billable resource, and the per-service
`service` tag on the six container apps and four databases
together satisfy this category: tags enable cost attribution; the caps bound runaway spend at the
telemetry, storage, monitoring and compute ends; and the budget threshold notifications make the cap
actionable. Most of the reductions carry the measurement that justified them in the comment beside
them.

### SQL Server and databases

**SQL Server**:
```
name: '${prefix}-sql2-${resourceToken}'
location: sqlLocation
version: '12.0'
minimalTlsVersion: '1.2'
publicNetworkAccess: 'Enabled'
```

**A region change means a new server name.** `sqlLocation` defaults to the resource group's region, and
`deploy.yml` passes the literal `SQL_LOCATION="eastus2"`, the region the Container Apps run in. The
`-sql2-` server replaced a `-sql-` server in westus2 on 2026-12-21: from there every SQL round trip
crossed the country, about 67 ms, against a median of about 1 ms measured after the move. An Azure SQL
server cannot change region, so a move means a new server name **and** a data copy made before the
template points at it. Changing the name or `sqlLocation` without that copy starts every service
against an empty database, which each one would migrate and seed. `infra/SQL-REGION-MOVE.md` holds
the procedure and the result, and `DataResidencyTests` reads the `SQL_LOCATION` literal.

`publicNetworkAccess: 'Enabled'` combined with the firewall rule
`AllowAzureServices` (startIpAddress/endIpAddress both `0.0.0.0`) is the
Azure-standard pattern for allowing Container Apps to reach SQL without a VNet/private endpoint.
The `0.0.0.0-0.0.0.0` rule does not allow traffic from arbitrary internet IPs; it enables the
special "allow Azure services" flag. `minimalTlsVersion: '1.2'` ensures all
connections are encrypted at TLS 1.2 minimum.

**Entra (Azure AD) admin**, provisioned only when `sqlAadAdminObjectId` is
supplied. It is deliberately **additive**: it enables Entra auth alongside the SQL admin login and
does **not** set `azureADOnlyAuthentication`, so password auth keeps working throughout the
transition. Its purpose is to let an operator run the per-database
`CREATE USER [adc-prod-apps-identity] FROM EXTERNAL PROVIDER` grants that managed-identity app auth
depends on. Full sequencing lives in `infra/SQL-MANAGED-IDENTITY.md`; the staged model is described
in the Key Vault section below.

**Entra-only sign-in** (AI-2) is the step after the additive admin. `sqlEntraOnlyEffective` is true only when `sqlEntraOnlyAuthentication` is set **and** the apps sign in
with their identity (`useManagedIdentitySql`) **and** an Entra admin exists. While it is true the
deploy stops sending the administrator password, and `sqlEntraOnlyAuth` declares the server's `azureADOnlyAuthentications` setting. The resource is
declared only while effective, so a deploy without the flag leaves the server's current value alone:
the template turns Entra-only on but never off, and turning it off again is an explicit CLI step
(`infra/SQL-MANAGED-IDENTITY.md`). MMCA.Store writes the flag's value
whenever an Entra admin exists; ADC keeps the one-way shape on purpose, so a deploy can never
reopen password sign-in.

**SQL security auditing** (added 2026-09-07 as SEC-ADC-46) is the server-level
half of this section's auditing and closes the gap that made the two facts above uncomfortable together: with the
shipped default the four services connect as the **server admin** over a public endpoint reachable
from any Azure tenant, so a leaked connection string was both fully privileged and completely
unlogged, and post-incident scoping was impossible. `sqlServerAuditing` enables server-level auditing with `isAzureMonitorTargetEnabled: true`, which
targets Azure Monitor rather than a storage account, and the stream reaches the workspace through a
`SQLSecurityAuditEvents` diagnostic setting on the server's **master** database
(the template declares `master` as `existing` and `sqlAuditDiagnostics` attaches the setting). That
master-scoped setting is the documented ARM shape for server-level auditing and covers all four
`ADC_*` databases for server-level events. It carries no database-level audit events, which is
why the audit-trail policies below add a setting of their own on each database they audit.

The `auditActionsAndGroups` list is the load-bearing part, and the comment
says why: leaving it unset applies the Azure default set, which includes
`BATCH_COMPLETED_GROUP`, one audit row per T-SQL batch, meaning every EF query from the four services. That
alone would dwarf the roughly 0.4 GB/day application baseline and could trip the workspace daily cap
by itself, which would blind every log-based rule above. The explicit list is authentication plus
privilege and schema-change groups only (`SUCCESSFUL_DATABASE_AUTHENTICATION_GROUP`,
`FAILED_DATABASE_AUTHENTICATION_GROUP`, `DATABASE_PRINCIPAL_CHANGE_GROUP`,
`DATABASE_ROLE_MEMBER_CHANGE_GROUP`, `DATABASE_PERMISSION_CHANGE_GROUP`,
`DATABASE_OBJECT_PERMISSION_CHANGE_GROUP`, `SCHEMA_OBJECT_CHANGE_GROUP`), which fire on
connection-pool opens and on DDL (the startup migrations), not per query: tens of MB/day at this
scale. The template states the rule for anyone extending it: do not add `BATCH_COMPLETED_GROUP`
without re-sizing `dailyQuotaGb` in `foundation.bicep` first.

**Failed sign-in alert and Defender for SQL.** `FAILED_DATABASE_AUTHENTICATION_GROUP` has one
reader, `sqlAuthFailureAlert`, gated on `enableSecuritySignalAlerts`, default
`false`, which `deploy.yml` sets from the `ENABLE_SECURITY_SIGNAL_ALERTS`
repository variable. When on, it counts `DATABASE AUTHENTICATION FAILED` audit
rows in `AzureDiagnostics` (category `SQLSecurityAuditEvents`), with a fuzzy second leg over the
resource-specific table and `column_ifexists` so the query resolves before the first audit row
exists, and pages at severity 2 on more than 10 in 15 minutes. Azure SQL
never locks a login out, so this is the signal for password guessing against the administrator
login through the `AllowAzureServices` rule. It is gated because a query that does not resolve
against the workspace fails the whole deployment at apply time, so it is run once in Logs before the
flag is set. It is the port of MMCA.Store's `sqlAuthFailureAlert`, which sits behind a flag of the same name. Beside it,
`sqlThreatProtection` declares the server's `securityAlertPolicies` resource
unconditionally with its `state` following `enableDefenderForSql`, default `false`: Defender for SQL is a paid plan and a budget decision, and declaring the policy
means every deploy writes `Disabled` rather than leaving a hand-enabled plan billing unseen under
Incremental mode. Vulnerability assessments are deliberately not declared.

**Audit-trail DML auditing** ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)) closes the one gap the
server-level list leaves by design. The application's own audit trail, `dbo.AuditTrailEntries`,
lives in the same database as the rows it audits. By template default the services connect with the
server administrator login, and even a managed identity needs write access to its own database, so
whoever holds that credential can rewrite trail rows, and the server-level
policy, which records no statements, would leave no record of it. Two
resources close it, both looped over `serviceDatabaseNames` and filtered to
`auditTrailDatabaseNames`: `ADC_Identity`, `ADC_Conference` and
`ADC_Engagement`. Notification has no audited entities, so it has no trail table and no policy.

- `auditTrailDmlAuditing` is a **database-level** `auditingSettings`
  with exactly two object-scoped actions, `UPDATE ON dbo.AuditTrailEntries BY public` and
  `DELETE ON dbo.AuditTrailEntries BY public`. The
  `{action} ON {object} BY {principal}` form is valid only on a database policy, never on the
  server one, and `BY public` covers every principal, the admin login included.
- `auditTrailDiagnostics` is the matching `SQLSecurityAuditEvents`
  diagnostic setting scoped to **that** database. Both halves are required: a database-level audit
  routed to Azure Monitor reaches the workspace only through a setting on its own database, since
  the master-scoped setting above carries server-level events only, and the `dependsOn` makes the sink exist before auditing is switched on.

Object-scoped actions rather than `BATCH_COMPLETED_GROUP` is the same volume rule applied again:
the trail is nearly append-only in normal operation (the application inserts, and deletes only in its daily retention purge; it
updates a row in one case only, replacing the placeholder a store-generated key leaves in `EntityKey`
or, for an owned item, in `PropertyName`, with one statement per column and batch of up to 256 rows), so `DELETE` fires only on tampering
and on the retention purge and `UPDATE` adds a few small events per save that inserts such rows, still low volume that needs no change to `dailyQuotaGb`, where the batch group would record every EF query from the four services. What it buys is a tamper-evident trail: the copy the audited party can
rewrite is no longer the only copy. `SqlAuditConventionTests`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/SqlAuditConventionTests.cs`)
pins both actions and the three databases in the embedded `main.bicep`, so dropping an action or a database
fails a test rather than a later incident review.

[Rubric §11, Security] assesses whether privileged data access is attributable. This is the data end
of the same audit pass as the ACR, Key Vault, Service Bus and blob diagnostic settings: every one of
them trades a small, sized amount of ingestion for a trail, and every one of them is deliberately
scoped to the categories that carry a security signal rather than to everything the platform can
emit.

**The legacy `AtlDevCon` database is gone, and its absence is documented in place.** After the database-per-service cutover it served no application, its data
had already been copied into the four `ADC_*` databases, and it then sat at 32 MB and 0 DTU for a
whole summer while still billing as a Basic database. On 2026-09-02 it was exported to a bacpac
blob and dropped by hand, and on 2026-10-03 the bacpac itself was deleted. Two things about that
sequence are the lesson:

- **Removing the resource from the template did not delete it.** Incremental mode never deletes an
  absent resource, so the drop was a deliberate operator action taken *after* the template stopped
  declaring it. Deleting a line of Bicep is a decommission only when someone finishes the job.
- **There is no rollback source.** The bacpac was the last restore path, and its deletion on
  2026-10-03 ended it. The template comment says so, and
  `infra/DISASTER-RECOVERY.md` records the outcome. The deletion also retired the last
  Shared Key consumer on the storage account (see the Blob storage section).

The same comment warns about an unrelated SQL server literally named `atldevcon` (westus2) in
`acc-rg`, which predates MMCA. That warning is out of date: `infra/DISASTER-RECOVERY.md` records the
server as gone and `adc-prod-sql2-<token>` as the only SQL server in the subscription (checked
2026-12-21).

**Per-service databases**, `[Rubric §8, Data Architecture]`:

```bicep
var serviceDatabaseNames = [
  'ADC_Identity'
  'ADC_Conference'
  'ADC_Engagement'
  'ADC_Notification'
]

resource serviceDatabases '…/databases@…' = [
  for dbName in serviceDatabaseNames: {
    sku: conferenceMode && contains(conferenceScaledDatabaseNames, dbName)
      ? { name: 'S2', tier: 'Standard' }
      : { name: 'Basic', tier: 'Basic', capacity: 5 }
    properties: { maxSizeBytes: 2147483648 }  // 2 GB Basic cap, must be exact; also valid on S2
  }
]
```

Since the archive was dropped, these four **are** the entire database estate. [Rubric §8, Data Architecture] assesses deliberate persistence strategy
including transactions, isolation, migrations, and bounded ownership. The four separate databases
implement [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html): each
service owns exactly its data; no cross-database foreign keys exist; each service's outbox
(`OutboxMessages` table) lives in its own database so the outbox processor never races for another
service's rows. See [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to) and
[ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) for the full rationale.

**The tier is conditional.** Outside conference mode all four run Basic (5 DTU). In conference mode all four
move to S2 (50 DTU), an online tier change with no downtime, and the comment gives each one its reason: Conference and Engagement carry the attendee hot path (the rehearsal peaked
Engagement at 6.5 DTU, above what Basic has), Identity reached 11 percent DTU and 38 percent of
Basic's 300 sessions, and Notification was never loaded in a rehearsal, so nothing proves its size for
400 users. The surge costs about $9.20 a day over Basic for the four, or about $83 over a nine-day
window (the Conference day section of `MMCA.ADC/infra/OPERATIONS.md`, which also notes that the monthly budget only alerts
and never blocks). The 2 GB `maxSizeBytes` stays valid on S2, which is why it needs no conditional of
its own. The surge list is written out separately from `serviceDatabaseNames`, so a test keeps the two
equal: `ConferenceScaledDatabases_AreExactlyTheServiceDatabases`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/SqlAuditConventionTests.cs`)
fails when a service database is added without its conference tier. `cost-guard.yml` treats any
tier other than Basic outside the conference window as un-reverted surge drift. The comment above
`serviceDatabaseNames` also settles the replica question: every replica of a service runs its own startup
migration, and EF Core serializes concurrent replicas with an `sp_getapplock` migrations lock, so
`minReplicas: 1` is a cost floor, not a race guard.

Each database also carries a `service` tag derived from its name (`ADC_Conference` becomes
`conference`), the same dimension its owning container app carries, so one
tag-grouped cost report covers compute and storage per service.

[Rubric §7, Microservices Readiness] assesses whether the service boundary includes data
autonomy, not just code autonomy. These four Basic-tier databases on one SQL server are the
cheapest expression of full data autonomy: each service has an independent schema, independent
migrations, independent outbox, and can be moved to its own server later without application
changes.

**Long-term backup retention (LTR)**:

```bicep
resource serviceDatabaseLtr '…/backupLongTermRetentionPolicies@…' = [
  for (dbName, i) in serviceDatabaseNames: {
    properties: {
      weeklyRetention:  'P4W'
      monthlyRetention: 'P12M'
      yearlyRetention:  'P1Y'
      weekOfYear: 1
    }
  }
]
```

Basic tier already provides 7-day PITR (point-in-time recovery) with geo-redundant backups; LTR
adds weekly (4-week), monthly (12-month), and yearly (1-year) archival on top.
The practical value: a corrupted migration or a data-loss bug discovered three weeks after the fact
is still recoverable. The loop covers every database on the server, because every one of them is live.
LTR backups outlive their server: the ones taken before the 2026-12-21 region move belong to the deleted
westus2 server and stay restorable by location and old server name until they expire
(`MMCA.ADC/infra/DISASTER-RECOVERY.md`, "Restore from LTR").

[Rubric §29, Resilience, Reliability & Business Continuity] extends to data recovery. LTR on
the live per-service databases means a bad migration, silent corruption or a request for historical
data still has a recovery path beyond the 7-day PITR window, at the grain of the weekly, monthly and
yearly copies. The disaster-recovery runbook at `MMCA.ADC/infra/DISASTER-RECOVERY.md` documents the
drilled restore procedure ([ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)),
and `OPERATIONS.md` records the measured drill result (2 to 4 minutes through 2026-09 and
25 to 59 minutes since, both inside the 2 hour RTO target) plus the `dr-freshness` gate that keeps the proof current.

### Azure Service Bus

```
sku: Standard   // Basic rejected: one topic per event, Basic supports queues only
minimumTlsVersion: '1.2'
```

The namespace carries the cross-service integration events over
MMCA.Common's native Azure Service Bus transport. The Standard tier comment explains the constraint: the transport publishes each event on its own
topic and binds each consuming host to it with a subscription that forwards into the host's queue,
and Basic tier has no topics, only queues. Standard costs a flat ~$10/month base for the namespace
plus per-million-operations, and the link/unlink flows are far below 1k messages a month even at
conference scale. `disableLocalAuth` is written only once the services
sign in with their identity (`useEntraServiceBus`), so with identity sign-in off (the default) the
PUT carries exactly the properties it always has.

**The topology is declared in Bicep, not created at runtime**. Every
service shares `Application:Namespace` `adc` (for example
`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json`), so each event has one
topic named `adc-<event name>`, and each consuming host receives on one queue pinned by
`MessageBus:QueueName` in the same file, restated in Bicep as the
`*BrokerQueueName` variables so the app env var and the dead-letter alert
name the same entity. Three tables then describe the whole broker:

- `brokerTopicNames`: one topic per published event, ten in all, consumed
  or not, because a publish to a missing topic fails and nothing would create it.
- `brokerQueueNames`: one queue per consuming host, three in all.
  Notification consumes nothing, so it has none.
- `brokerSubscriptions`: one subscription per (topic, consuming host),
  twelve rows, each named after the host's queue and forwarding into it (`forwardTo`), with a `dependsOn` on the queues because a subscription cannot forward to a
  queue that does not exist yet.

Every property is stated with the value the transport created the live entities with, read back
from the production namespace before the declaration, so the first deploy rewrote nothing: ARM
replaces an entity's whole property set on each PUT, and `requiresSession`,
`requiresDuplicateDetection` and `enablePartitioning` cannot change on an existing entity. Duplicate detection stays off on the queues because a scheduled
redelivery deliberately reuses the original message id. The comment also names the gate that keeps
the tables honest: `BrokerTopologyBicepTests` computes the same topology
from the code (each host's `{Module}BrokerConsumers.Register` and every `IIntegrationEvent` type)
and fails on anything missing or extra here, so a new consumer or a new published event lands with
its rows in these tables or the build is red.

**There is no namespace-wide shared credential** (SEC-ADC-26). The template declares **four**
per-service authorization rules, one per app that talks to the bus: `identity-service`, `conference-service`,
`engagement-service` and `notification-service`. Each service's
connection string is its own rule's `listKeys().primaryConnectionString` (the literal `unused` once `serviceBusLocalAuthOff` is true) and
written into its own Key Vault secret, so a key is independently revocable
and rotatable, a leak is attributable to one service, and re-keying a compromised container does not
touch the other apps.

**Each rule carries `Send` and `Listen` only, never `Manage`**. Because the
topology is declared, every service app runs with `MessageBus__ProvisionTopology=false`, so no
service creates, inspects or changes an entity. A compromised container can still publish on any
topic and receive from any queue of the namespace (the rules stay namespace-wide, because
entity-scoped rules on this many entities would multiply the secrets), but it cannot rewrite
the topology or the forwarding. `BrokerTopologyBicepTests` fails the build if any of the four rules
regains `Manage`.

The template carries one rollback caution worth reading before touching a revision: a container app revision from before the declared topology runs with
`ProvisionTopology` on (the default), and against these rules its receiver retries provisioning
forever and never consumes, while its publisher fails on any topic it has not yet seen. Such a
revision is rolled back in only together with `Manage` restored on its rule (`MMCA.ADC/infra/OPERATIONS.md`,
"Service Bus topology").

The Entra path sits beside the SAS rules. MMCA.Common 1.313.0 signs the
transport in with a managed identity, `useEntraServiceBus` (default `false`)
switches the four services to it, writing `MessageBus__AzureServiceBus__FullyQualifiedNamespace` and
`MessageBus__AzureServiceBus__ManagedIdentityClientId` per app and blanking `MessageBus__ConnectionString`, and
`disableServiceBusLocalAuth` then turns SAS off, but only when identity sign-in is
also on (`serviceBusLocalAuthOff`). The operator grants Azure Service Bus Data
Sender and Data Receiver per identity out of band (`scripts/security/bootstrap-identities.ps1`), the
RBAC equivalent of Send and Listen, and the SAS rules stay declared so the rollback path keeps
working.

A namespace diagnostic setting forwards `OperationalLogs` to the workspace,
which records entity create/update/delete and authorization-rule changes, the management trail for
the namespace. It is deliberately narrow: `AllMetrics` is off (no security
signal, pure ingestion) and `RuntimeAuditLogs` is left as a follow-up because its tier support
varies and an unsupported category is rejected at deploy time, not at build time.

Integration event flows over Service Bus (documented in the comment above the `serviceBus` resource):
- Identity publishes `UserRegistered` (to Conference for the BR-207 speaker auto-link and to
  Engagement for the BR-272 ticket link), `UserEmailVerified` (to Engagement) and `UserDeleted` (to
  Conference and Engagement for erasure), one subscription per consuming service so each gets its
  own copy.
- Conference publishes `SpeakerLinkedToUser` / `SpeakerUnlinkedFromUser` (to Identity, which sets or
  clears `User.LinkedSpeakerId`, BR-209/BR-70) and `SessionFeedbackSubmitted` /
  `EventFeedbackSubmitted` (to Engagement for points).
- Engagement publishes `AttendeeCheckedIn` (consumed by Engagement itself) and
  `TicketHolderInvited` (to Identity, BR-271 invitation email).
- Engagement and Conference both publish the framework's `OutputCacheEvictionRequested` (to
  Conference, for bookmark-count and speaker cache eviction).

These events cross service boundaries asynchronously via the outbox and the native broker
transport; the Service Bus namespace carries them in production (RabbitMQ fills the same role
locally by default, or the Service Bus emulator with `ADC_BROKER=servicebus`). All four services receive `MessageBus__Provider`, `MessageBus__ConnectionString` and
`MessageBus__QueueName`. Adding a consumer is **not** a
code-only change: the subscription row (and, for a new event, its topic) lands in `main.bicep` in
the same change, or `BrokerTopologyBicepTests` fails.

### Azure Notification Hub, referenced, never deployed

The [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) native-push fan-out
(FCM v1 and APNs) has a topology that is real in Azure but is **not created by this template**. The
namespace, the `adc-push` hub, and its `app-backend` authorization rule are all declared with the
`existing` keyword, and the comment above them records why: ARM PUTs on this namespace never reach a terminal state. It reports status
`Created` rather than `Active`, so a template deployment polls until the deploy job times out, hit
twice on 2026-08-24 across two API versions. The resources are therefore provisioned by hand
(`az rest`, `MMCA.ADC/Docs/MobileReleaseRunbook.md` section 5) and merely referenced here.

That changes what the two parameters mean, and it is the single most misreadable part of this
template. `deployNotificationHub` defaults to **true** and gates only the
*wiring*: the Key Vault connection-string secret, the Notification app's
`secretRef` entry, its three `NativePush__*` env vars, and the same
secret and three env vars on Identity, which deletes an erased user's device installations. When it is true
the hub resources must already exist, or the `listKeys()` call against the auth rule fails.
`nativePushEnabled` (also default true) is the second switch and only decides
the value of `NativePush__Enabled`. With the vars absent entirely, the service's own
`appsettings` default of `NativePush:Enabled=false` keeps the channel inert. The hub's Free tier
covers 500 devices and 1M pushes per month, far above conference volumes.

### Blob storage: avatars, session assets and the DataProtection key ring, [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html)

One `Standard_LRS` StorageV2 account carries **three** declared containers on
the same `default` blob service. The first is the public-read `avatars` container. Public read is deliberate: avatar URLs render in `<img>` tags on
anonymous-visible surfaces with no SAS plumbing, and blob names carry a random suffix so they are
not enumerable. The account sets `minimumTlsVersion: 'TLS1_2'` and `supportsHttpsTrafficOnly: true`.

Two account-level switches sit beside them. `allowSharedKeyAccess` is bound to the
`storageAllowSharedKeyAccess` parameter, default `false`,
so account-key and account-SAS access are off and RBAC is the only data-plane path. The comment
records why nothing depends on Shared Key: the application path is key-free
(apps get `FileStorage__ServiceUri` and `DataProtection__BlobStorageUri` as URIs and authenticate
with their managed identity), nothing in `infra/`, `scripts/` or `.github/workflows/` calls
`listKeys` on this account, the blob audit stream showed no account-key or SAS request over a 30-day
window, and the one former Shared Key consumer, the `AtlDevCon` bacpac restore, went away when that
bacpac was deleted on 2026-10-03. Template deployments of the containers are control-plane calls and
are unaffected. The rollback is the `STORAGE_ALLOW_SHARED_KEY_ACCESS` repository variable: set to
`true`, `deploy.yml` writes `storageAllowSharedKeyAccess: true`. MMCA.Store's
DataProtection storage account has the same default and the same variable
(`MMCA.Store/.github/workflows/deploy.yml`). `defaultToOAuthAuthentication: true` is set unconditionally because it is
portal-scoped only: it makes Entra the default when a data-plane request states no authorization
method, without blocking explicit Shared Key callers and without touching anonymous reads of the
public containers. A third option is documented as deliberately **not** taken: `networkAcls.defaultAction: 'Deny'` would break avatar rendering for every
visitor, because the container is served straight to anonymous browsers and this topology has no
VNet, private endpoint or CDN.

A blob-service diagnostic setting forwards `StorageRead`, `StorageWrite`
and `StorageDelete` to the workspace, and the comment names the single event that justifies the
volume: this is the only place a read of `dataprotection-keys/keys.xml` can
ever be observed, so without it a key-ring theft leaves no trace at all. `StorageRead` is the
highest-volume of the three because anonymous avatar GETs dominate it, and the template names it as
the first category to drop if the log-ingestion-cap alert ever fires.

The second container is `session-assets`, added with the speaker
session-assets feature: the decks, handouts and archives a speaker uploads for a session. It is
public-read for the same reason as `avatars` and the comment says so plainly: these files exist to be downloaded by anyone browsing the public session
page, so a SAS-per-download path would mint a token on every page render for content that is already
published. What keeps a file from being enumerable is the blob **name**,
`{eventId}/{sessionId}/{assetId}/{file}`, where `assetId` is a server-minted GUID, so knowing one
asset's URL reveals nothing about any other. Nothing personal is stored there; a speaker uploading
material is publishing it.

That container is also the reason for `sessionAssetMalwareScanning`, the
Microsoft Defender for Storage setting on the account, whose parameter
`enableSessionAssetMalwareScanning` defaults to **false**. The parameter
description records this as a cost decision dated 2026-10-26: the account-level plan bills about $10
per month (measured at $0.32 a day once the 30-day trial ended on 2026-10-21), yet on-upload malware
scanning never activated on this Sponsorship subscription, because it needs the subscription-level
`DefenderForStorageV2` plan that only the subscription owner can enable, so the bill bought activity
monitoring only. Setting it to `true` is meant only together with that subscription-level plan.

The resource is declared unconditionally rather than behind an `if`, with both `isEnabled` and
`malwareScanning.onUpload.isEnabled` bound to the parameter. The comment
gives the reason: deployments are Incremental, so dropping the resource
would leave a previously enabled plan running and billing, whereas declaring it always means `false`
actively writes `isEnabled: false`. When the plan is on, `capGBPerMonth: 50`
bounds the per-GB scan bill: a runaway or malicious upload burst stops scanning for the rest of the
month instead of becoming an unbounded bill. Sensitive-data discovery stays off because the account holds published conference material and avatars, not
records to classify, and it is priced separately. With the plan off, the control on this container
is the ADR-045 upload path: format checked against the file's own bytes, and blob names
carrying an unguessable asset id.

The third container is `dataProtectionKeysContainer`, named `dataprotection-keys` and
explicitly `publicAccess: 'None'`. It holds the shared ASP.NET Core DataProtection key ring for the
two apps that mint cookies (Identity and UI), and its privacy is the whole point of declaring it
separately rather than reusing `avatars`: a key ring readable anonymously would hand out the keys
that protect every auth cookie and antiforgery token in the system. The comment above it states the failure it prevents: both apps scale out to
`conferenceScaledMaxReplicas` (2, or 4 in conference mode), and the default key ring is per
replica, so a token minted by one replica is undecryptable by another. The per-app wiring is in the Identity and UI subsections below.

The `AtlDevCon` bacpac export wrote an **undeclared** `sql-archive` container into this account
out of band. The bacpac was deleted on 2026-10-03 and the container stays,
empty (`infra/DISASTER-RECOVERY.md`). The template never manages it: do not assume the declared
containers are the whole account.

Three apps use the account: Identity (`avatars` and the key ring), Conference (`session-assets`) and
the UI (the key ring). Each authenticates with `DefaultAzureCredential` resolving the app's managed
identity (the shared apps identity by default), so there is no connection-string secret.
Control-plane ownership of the account does not grant blob writes, though, and the template declares
no data-plane role assignment: the deploy identity deliberately lacks
`Microsoft.Authorization/roleAssignments/write` (ADR-061), so a role assignment in the template could
never run from `deploy.yml`. `scripts/security/bootstrap-identities.ps1` owns the
`Storage Blob Data Contributor` grants instead, per identity and per container
(`infra/SQL-MANAGED-IDENTITY.md`). Until they exist, avatar uploads fail cleanly with
`FileStorage.UploadFailed` and everything else deploys.

[Rubric §11, Security] assesses credential and key handling. Encrypting the key ring at rest with a
Key Vault key is split the same way: the operator creates the
`dataprotection-kek` key and its Key Vault Crypto User grant once, and the template carries only the
switch-on, the `DataProtection__KeyVaultKeyUri` app setting, gated by `dataProtectionKeyVaultKeyUri`
(see the Key Vault section below). The comment states the reason blob persistence deliberately works without it: a missing or
delayed crypto grant would otherwise be able to break authentication outright, so at-rest
encryption is kept as independent hardening rather than a prerequisite. The framework side is built the same way, with the key-vault
step behind its own gate on `DataProtection:KeyVaultKeyUri`
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`),
so the template and the code path agree. When the ring is persisted to blob storage outside Development
without that key, the host logs one startup Warning naming it rather than failing
(`AzureKeyRingAtRestNoticeService`).

### Azure Managed Redis

One shared `Microsoft.Cache/redisEnterprise` instance at the `Balanced_B0` SKU (1 GB, HA disabled,
around $13/month) with a single `default` database on port 10000, encrypted client protocol,
`OSSCluster` clustering, `VolatileLRU` eviction and both persistence modes off. Volatile-only eviction is deliberate: cache entries and idempotency records
carry TTLs, and a key without a TTL must never be silently evicted.

Every service gets `ConnectionStrings__redis` from the vault, and that key alone activates the consumers,
with no application change. The four services are composed by `AddMmcaServiceHost`
(`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`), which makes
the first two calls below for each of them:

1. `AddRedisCaching` registers the Redis distributed cache and the Redis client it rides on, with the Aspire health checks switched off so an unreachable cache cannot fail readiness.
2. `AddCommonHybridCacheWhenRedisConfigured` upgrades `ICacheService` from a per-replica
   `MemoryCache` to `HybridCacheService`: an in-process L1, capped
   by `Cache:LocalCacheDuration` (30s default), in front of Redis as the shared L2. The
   `IdempotencyFilter`'s 24h replay records become cross-replica (with more than one replica and no
   shared cache, a duplicate POST routed to another replica would execute twice). Invalidation reaches
   Redis at once, but another replica's L1 may serve the old entry until its local expiry, which is the
   trade the 30-second cap bounds; single-use records (OAuth codes, reset tokens) bypass the L1.
3. The Notification SignalR backplane auto-wires when the key appears, via
   `MMCA.Common.Infrastructure`'s `AddPushNotifications`.
4. `IDistributedLock` and `ICounterStore` resolve to `RedisDistributedLock` and `RedisCounterStore`
   instead of their in-process versions, because a Redis client is registered
   (`DependencyInjection.Caching.cs`), so a lock or a failed-sign-in count holds across replicas.

Two more features ride the same connection behind their own switch: the Redis-backed rate-limit windows
(`RateLimiting__Distributed`, set to `true` by the template) and Conference's output cache
(`UseRedisOutputCaching` in its `Program.cs`).

**Credential and network posture** (SEC-ADC-28). The cache is reachable from
the public internet. While identity sign-in is off, its credential is the static `listKeys()`
primary key, which only the four services receive as `redis-connection-string`; the Gateway and UI
hold no Redis secret. The key can be removed with no network change: `useEntraRedis`
(`USE_ENTRA_REDIS`) first, then `disableRedisAccessKeys` (`REDIS_ACCESS_KEYS_DISABLED`) in a later
deploy, with the per-identity access-policy assignments coming from
`scripts/security/bootstrap-identities.ps1` and confirmed by its `-WhatIf` run before the flip. The public endpoint stays on purpose: disabling public access on a
`redisEnterprise` cluster needs a private endpoint, and no `Microsoft.Network` resource exists in
`infra/`, so it would cut all four services off at once, and the SKU has no IP firewall-rule child
to fall back on. Closing it needs a VNet-injected rebuild of the Container
Apps environment first, then a private endpoint.

The `OSSCluster` clustering policy is worth noting alongside the `revision-activation-failed` alert
above: a Redis health check that ran `CLUSTER INFO` against this instance failed every readiness probe
and silently pinned production to an old revision for four days, 2026-08-29 to 2026-09-02 (the
activation-gate comment in `deploy.yml`).

### Container Apps environment

```bicep
resource containerAppEnv '…/managedEnvironments@2024-03-01' = {
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logAnalytics.properties.customerId
        sharedKey: logAnalytics.listKeys().primarySharedKey
      }
    }
  }
}
```

All six container apps share one managed environment, which means they share the same network boundary
(the template declares no VNet of its own), the same Log Analytics sink for container-level logs (stdout/stderr) and platform system
logs, and the same internal DNS resolution. An app can reach another by its Container App name (e.g.
`http://adc-prod-identity`) because the ACA environment's internal DNS resolves Container App
names as hostnames within the environment.

The environment also carries the transport-encryption settings:
`peerTrafficConfiguration.encryption.enabled` follows `peerTrafficEncryptionEnabled` (default
`true`, so in-environment calls, the Gateway's calls to the services and the h2c gRPC calls between
them, are TLS encrypted by the platform), and `peerAuthentication.mtls.enabled` follows
`peerMtlsEnabled` (default `false`). Each has a repository variable as its rollback or switch-on, so
neither change needs a code change (see the deployment parameters section above).

### UAMI and ACR credential model

[Rubric §11, Security] assesses credential handling as one of its primary axes.

```bicep
resource appsIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@…' existing = {
  name: 'adc-prod-apps-identity'
}

// on each container app, Identity shown
registries: [{ server: acr.properties.loginServer, identity: identityAppMi.id }]  // no admin password
```

`appsIdentity` is a User-Assigned Managed Identity (UAMI) bootstrapped out-of-band (one-time admin
operation) with `AcrPull` on the registry and `Key Vault Secrets User` on the vault. The Bicep
template only *references* it (`existing` keyword), not creates it, because
the deploy identity (also a UAMI, used by GitHub Actions via OIDC) has `Contributor` but not
`Microsoft.Authorization/roleAssignments/write`, creating role assignments
requires elevated permissions deliberately withheld from the CI identity.

Each container app declares one identity symbol of its own, `identityAppMi`, `conferenceAppMi`,
`engagementAppMi`, `notificationAppMi`, `gatewayAppMi` or `uiAppMi`. All six
are `existing` identities that resolve to the shared `appsIdentity` by default and to the app's own
`adc-<env>-<app>-mi` identity when `usePerAppIdentities` is true. The per-app identities and every
grant they need are created by the operator with `scripts/security/bootstrap-identities.ps1`, for the
same role-assignment reason. Production runs with the flag on (`MMCA.ADC/infra/OPERATIONS.md`, "Origin
signing"), so there no running app carries the shared identity. Identity, for example:

```bicep
identity: {
  type: 'UserAssigned'
  userAssignedIdentities: { '${identityAppMi.id}': {} }
}
```

This makes the UAMI the app's runtime identity: blob storage, the vault, SQL under
`useManagedIdentitySql`, and Redis and Service Bus under their own flags are all reached by signing in
as it, with no stored credential for that call. Image pull from ACR works the same way: the
platform pulls with the UAMI's credentials, replacing what would
otherwise be an admin-user password stored in a Container App secret.

The GitHub Actions deploy identity authenticates to Azure via **OIDC** (the same step in the
`foundation`, `build-images` and `deploy` jobs of `deploy.yml`):
```yaml
- name: Log in to Azure
  uses: azure/login@a641126d1b8aa4d1fa005f4f92df94a3a4c4c906 # v3.1.0
  with:
    client-id: ${{ secrets.AZURE_CLIENT_ID }}
    tenant-id: ${{ secrets.AZURE_TENANT_ID }}
    subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}
```

No `client-secret` is present, this is the OIDC federated credential flow: GitHub's OIDC
provider issues a short-lived JWT for the workflow run, Azure AD validates it against the
registered federation, and issues a short-lived access token. No long-lived credential for the deploy
identity is stored in the repository.

One non-obvious constraint: `environment: production` on a job is **required for the OIDC login
itself**, not just for approval gates. The federated identity credential's subject is
`repo:ivanball/ADC:environment:production`, so a job without it presents
`repo:ivanball/ADC:ref:refs/heads/main` instead and `azure/login` fails with AADSTS700213
(the comment on the `foundation` job, which also names the MMCA.Store run that proved it). Every job
that runs `azure/login` therefore declares it, including `cost-guard.yml`'s read-only surge check.

### Key Vault and runtime secrets, [ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)

```bicep
resource keyVault '…/vaults@…' existing = {
  name: 'adckv${resourceToken}'
}
```

**Every production secret lives in Key Vault and reaches a Container App as a reference, never as a
value.** Key Vault is bootstrapped out-of-band like the identity: the template declares it `existing` and then writes twenty-one secret child resources into it. Each Container App references them by Key Vault URI through its own
identity symbol (Identity shown):

```bicep
secrets: [
  {
    name: 'sql-connection-string'
    keyVaultUrl: kvIdentitySqlConn.properties.secretUri
    identity: identityAppMi.id
  }
  ...
]
```

This is the `keyVaultUrl` + `identity` pattern in ACA (Container Apps Secrets backed by Key Vault):
the secret value never appears in the Container App definition, the ARM deployment history, or
deployment logs. Not one `secrets` entry in this template carries an inline `value`. Containers then
consume them only through `secretRef`. At runtime ACA resolves the reference through the app identity's
Key Vault Secrets User role, and the reference is the versionless `secretUri`, so it does not pin a
secret version. Rotation still goes through the pipeline for most of them: the deploy rewrites each
value from a GitHub secret or a `listKeys()` call, so a value changed only in the vault is overwritten
by the next deploy (ADR-061).

Secrets the template writes to Key Vault, twenty unconditional plus one gated:
- Per-service SQL connection strings (4): `kvIdentitySqlConn`, `kvConferenceSqlConn`,
  `kvEngagementSqlConn`, `kvNotificationSqlConn`
- Per-service Service Bus connection strings (4), one per SAS rule rather than one shared
  namespace credential: `kvIdentityServiceBusConn`, `kvConferenceServiceBusConn`,
  `kvEngagementServiceBusConn`, `kvNotificationServiceBusConn`
- `kvRedisConn`
- `kvNotificationHubConn`, the one conditional secret, written only when
  `deployNotificationHub` is true
- `kvRsaPrivate`, `kvRsaPublic`, both always real values because the
  parameters are required
- `kvRsaPreviousPublic`, the outgoing public key during a rotation, written as the literal
  `unused` otherwise so the per-secret grant always has a secret to target
- `kvGrpcServiceTokenSigningKey` (vault name `Grpc--ServiceToken--SigningKey`),
  also always real because its parameter is required
- `kvSmtpPassword`, `kvSyntheticTrafficSecret`, `kvTrustedCallerSecret`, `kvGitHubOAuthSecret`, `kvGoogleOAuthSecret`,
  `kvAppleOAuthPrivateKey`, `kvAnthropicKey` (still named `anthropic-api-key`, and fed from `aiApiKey`)

The origin-signing key is the one vault secret the template only references. `kvOriginSigningKey`
is `existing` because the key is generated outside the template (by an operator, or by the "Ensure the
origin-signing key exists" step of `deploy.yml` when the vault does not hold it) and never passes
through a parameter or a repo secret. It keys an HMAC over the identity every
background hop restores (a broker message, an outbox row, an internal-command row), so a party that
can write to the Service Bus namespace or a service database cannot run a handler as a user or
permission set it picks. The four services share ONE key, because a service
holding a different one fails every origin from the others. Each references
it as the `origin-signing-key` secret and receives
`originSigningEnv` (spliced): key id
`adc1`, `Mode` `Enforce`, and a fixed `EnforceAfterUtc` of `2026-12-12T18:00:00Z`. Before that instant an unsigned or failed origin runs with one
Warning, so rows the previous version wrote can drain. From it, with no restart and no second
deployment, a broker message that fails verification is dead-lettered with reason `origin-unverified`,
and an outbox or internal-command row that fails runs with no user and no tenant. It is a literal, never `utcNow()`, which would reopen the grace window on every
deployment. Under `usePerAppIdentities` a grant needs the secret to exist,
so before the first deploy that references it an operator creates the key and runs
`bootstrap-identities.ps1`, whose `Secrets` lists for the four services carry
`origin-signing-key-adc1`. The script
reads role assignments straight from ARM with an az access token: `az role assignment` misreports on
this subscription, and `az rest` loses the filter on Windows, where `az` is `az.cmd` and cmd.exe ends
the command at an unquoted `&`.

One more vault-scoped resource sits with them. `keyVaultDiagnostics` forwards the
vault's `AuditEvent` category to the workspace, so a secret read is attributable in the same place
the ACR, Service Bus, blob and SQL audit streams land, and also writes a year-long copy to
`auditArchiveStorage[0]` (see the archive section below). The `dataprotection-kek` RSA key that
encrypts the DataProtection key ring at rest is not declared: an operator creates it once. It is the first of three independently reversible steps: create the key,
run `bootstrap-identities.ps1 -IncludeDataProtectionKek` for the Key Vault Crypto User grant (a
role-assignment write the deploy identity deliberately lacks), and only then set the
`DATA_PROTECTION_KEY_VAULT_KEY_URI` repository variable, which `deploy.yml` maps to
`dataProtectionKeyVaultKeyUri` and which injects
`DataProtection__KeyVaultKeyUri` on Identity and the UI. The same comment records production
carrying that variable since 2026-09-07. With the URI set and the role missing, both hosts fail to
wrap the key ring and authentication breaks, which is why the switch-on is separate from the key.
MMCA.Store keeps a template switch for the key instead, `createDataProtectionKeyVaultKey`, mapped from the `CREATE_DATA_PROTECTION_KEY_VAULT_KEY`
repository variable (`MMCA.Store/.github/workflows/deploy.yml`).

The composite strings (Redis, Service Bus, the notification hub and the four SQL connection strings) are
built at deploy time, from `listKeys()` results or the SQL server FQDN, and written straight into
the vault, so the app definition holds only a reference to them. With identity sign-in on, the Redis
string carries no key.

Every optional `@secure()` parameter that arrives as `''` (empty) is stored as `'unused'` rather than an
empty string, which keeps the vault's shape stable. No app binds an
`'unused'` value: the `hasGitHubOAuth`, `hasAppleOAuth`, `hasSyntheticTrafficSecret` and similar
flags control which `secrets` entries and env vars are injected into each container, so the
placeholder never reaches a setting an app reads. The cost is that the vault is a poor
inventory: an `unused` secret is indistinguishable from a configured one, and only an app's
`secrets` list says which credentials are actually live.

**The two front-door apps hold almost nothing, and both hold it conditionally.** The UI's whole
`secrets` array is one entry behind `hasTrustedCallerSecret`: the
trusted-internal-caller key it presents to the Gateway on its server-side calls. Those calls all
leave from one container address, so without the key the Gateway's per-IP rate-limit window
would collapse the whole site into a single partition. With it, the Gateway counts each call against
the visitor named in `X-Forwarded-For` (`GatewayRateLimiting:TrustedCallerMode`, default
`PerVisitor`) and skips the replica-wide concurrency ceiling. The Gateway holds
the two rate-limiter keys and nothing else, unioned rather than kept as one conditional array so
either can be present on its own: the synthetic-traffic bypass key and the same trusted-caller key from the other end, both resolved
through the Gateway's own identity symbol. A pure YARP proxy needs no credential to forward a request; it needs
one only to recognise the monthly capacity proof's bypass header and its own front end.

**Both role assignments are bootstrapped out of band, deliberately.** The deploy identity holds Key
Vault Secrets Officer to write the values; the shared apps identity holds Key Vault Secrets User to read them; the
vault and both grants are created outside the template because the deploy principal has Contributor
without `Microsoft.Authorization/roleAssignments/write`. A template that
created its own role assignments would need exactly the permission the deployment deliberately does
not have. The trade-off is stated in the ADR: one shared identity means any app carrying it can read
**every** secret in the vault, not only the ones its own `secrets` list names, and the template
cannot report that a grant is missing. Per-app identities, on in production, remove the first half: each
holds Key Vault Secrets User on its own secrets only.

**The same grant also backs a second, different consumption path.** Alongside the platform-resolved
`keyVaultUrl` secret references above, every app carries `KeyVault__Uri`,
set to the vault URI under the shared identity and to empty under
`usePerAppIdentities`, as in production. Set, it turns the vault into an ASP.NET Core **configuration source**:
`MMCA.Common.Azure.Startup`'s `AddAzureKeyVaultConfiguration`
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs`) is a
no-op without the key, and with it the host reads the vault
synchronously at startup through `DefaultAzureCredential`. The Gateway is in that list as well, and
the template comment names all six deployables. The two paths differ in
who resolves the value: the platform does it for `secretRef` entries, the host process does it for
the configuration source, and both authenticate as the shared `appsIdentity`, which holds Key Vault
Secrets User on the vault. A per-app identity holds per-secret grants instead,
which cannot list the vault, so the configuration source is off for it. Secret names use a double dash for the configuration separator, so the
single-dash secrets arrive as flat keys and shadow nothing the container already sets. The one
double-dash name, `Grpc--ServiceToken--SigningKey`, carries the same value as its secret reference.

That startup read is why `AZURE_CLIENT_ID` is on all six apps, not only on
the three that use blob storage. Each app carries only that identity, and
the ACA identity endpoint needs that identity **named**, so without the pin `DefaultAzureCredential`
fails the startup vault read rather than falling back.

**SQL sign-in is staged, and the template default is not what production runs.**
`useManagedIdentitySql` defaults to `false` and selects one of two auth segments
for each service's connection string: either
`Authentication=Active Directory Managed Identity;User Id=<client id of the app's identity>` with no
password at all, or `User ID=...;Password=...`. Reading the template alone suggests every
app-to-database string still carries a login and password, and that is what a
fresh environment gets. The deployed value comes from a
repository variable: `deploy.yml` reads `vars.USE_MANAGED_IDENTITY_SQL` and
sets the parameter to `true` only when it is exactly `true`. The runbooks state the production
result as an operational fact: `infra/SQL-REGION-MOVE.md` records `USE_MANAGED_IDENTITY_SQL=true`, and
`OPERATIONS.md` triages on it, so an operator connects as an identity the server
knows, and a single service failing SQL is a missing database user before it is anything else. The
migration has three stages: supply the Entra admin (`SQL_AAD_ADMIN_LOGIN` and `SQL_AAD_ADMIN_OID`),
run the per-database external-provider grants by
hand, then set `USE_MANAGED_IDENTITY_SQL=true`. Because the Entra admin is
additive and the flag defaults off, stage 1 changes nothing observable and a bad flip rolls back by
the same one variable. The password stays a valid way in until Entra-only sign-in is on.

**Where the other repos stand.** MMCA.Store implements the same Key Vault model with its own
shared identity (`mmca-prod-apps-identity`), the same `usePerAppIdentities` flag, and sixteen vault
secrets written by its template.
MMCA.Common ships the shape as a compile-only reference sample under `samples/deployment/`, not a
deployment: it creates an RBAC-authorized vault, attaches the identity for both ACR pull and secret reads, composes the SQL connection string
from the server and database it just declared, authenticating as the app UAMI
(`Authentication=Active Directory Managed Identity`, so no SQL password enters the secret), writes it into that vault as the
`sql-conn` secret, declares it on the Container App as a `keyVaultUrl` + UAMI reference and consumes it through `secretRef`, which is the same end-to-end shape ADC runs.
The comment above that secret records the two out-of-band grants that make it work: Key Vault Secrets Officer
for the deploy principal to write the secret, Key Vault Secrets User for the app UAMI to read it. Worth knowing before trusting the sample as a template, though: CI only runs
`az bicep build` over it, and a `secretRef` naming a secret that no `secrets` array declares
type-checks clean and fails only at ARM submit time, which is exactly the defect this file carried
until 2026-09-05. MMCA.Helpdesk has no `infra/` directory and no deploy workflow at all (its
`.github/workflows/` holds `ci.yml`, `release-templates.yml`, and the two Claude workflows), so
there is nothing there to adopt.

### Security audit log archive

The workspace keeps 30 days of interactive retention (`foundation.bicep`), too short to scope a
slow-burn compromise noticed weeks later. `securityAuditTableRetention`
sets `totalRetentionInDays: 365` on each table in `securityAuditTableNames`, and only when `enableSecurityLogArchive` is true. It does not send
`retentionInDays`, so the interactive window keeps following the workspace default and days 31 to
365 sit in the archive tier, reached through a search job or restore and billed per GB stored, far
below interactive retention. The list holds exactly
one table, `StorageBlobLogs` (the avatar and key-ring account's read, write and delete log). The
classic tables that also carry audit streams (`AzureDiagnostics` for Key Vault, the SQL audit and
Service Bus, plus the two container app log tables) are deliberately absent: Azure refused them on
2026-12-04 until they are migrated, and one refused table fails the whole deployment, which is also
why the parameter defaults off and the pipeline turns it on only through the
`ENABLE_SECURITY_LOG_ARCHIVE` repository variable. Not determinable from source: whether that variable
is set in the repository.

The Key Vault and SQL audit get their year a different way, unconditionally. Their diagnostic
settings also write to a dedicated storage account that keeps every log blob for 365 days and then
deletes it. How many accounts there are follows the regions, because a diagnostic setting writes only
to storage in its source's region (a 2026-12-06 deploy
failed on "Resources should be in the same region"). `auditArchiveAccounts` always declares index 0 in
`location`, for the vault, and adds index 1 in `sqlLocation` only when SQL sits in another region.
`sqlAuditArchiveIndex` picks the one the SQL settings use. In production both are eastus2, so one
account holds everything: `keyVaultDiagnostics` writes to index 0, and `sqlAuditDiagnostics` and
`auditTrailDiagnostics` write to `auditArchiveStorage[sqlAuditArchiveIndex]`, the same account. The
westus2 account that held the SQL audit before the region move is not declared; it stays in place, and
its own lifecycle rule empties it over the following year. `auditArchiveStorage` is Cool tier, Shared Key off and OAuth by default, and
`auditArchiveLifecycle` deletes append and block blobs 365 days after their
last write. Two choices are deliberate. The archive is separate from
`avatarStorage` and no app identity holds a data-plane role on it, so a compromised app cannot
rewrite its own audit trail. Shared Key is off even though Microsoft does
not document whether Azure Monitor's storage writer needs it, so the runbook asks the operator to
confirm the `insights-logs-*` containers appear after a deploy that touches the account
(`MMCA.ADC/infra/OPERATIONS.md`, "Security audit log archive"). The Service Bus operational logs and
the container console and system logs stay at 30 days.

[Rubric §30, Compliance/Privacy] assesses whether audit evidence is retained long enough to
support an investigation; this resource keeps a year of storage access history at archive-tier
cost, and records in the template itself which tables are excluded and why.

### Container Apps, the six deployables

Six `Microsoft.App/containerApps` resources are declared in `main.bicep`. They share structural
patterns but differ in ingress transport, probe port, and environment variables. At baseline
**all six run at 0.25 vCPU / 0.5 Gi**; in conference mode five of them grow and Notification keeps
the baseline.

#### Common structural patterns

All six apps share:

- one user-assigned identity, the app's own identity symbol, which resolves
  to the shared UAMI unless `usePerAppIdentities` is true.
- `activeRevisionsMode: 'Single'`,
  one active revision at a time; new deploys create a new revision and traffic flips atomically
  rather than gradually. This is exactly what the post-deploy revision-activation gate asserts:
  the newest revision must be Healthy, Running and holding `trafficWeight` 100
  (the smoke-test step of `deploy.yml`).
- `tags: union(commonTags, { service: '<name>' })` on **all six**: the shared cost tags plus the one
  dimension that splits the bill by deployable. `CostTagConventionTests`
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/CostTagConventionTests.cs`)
  pins the tag on every container app and on the database loop.
- A 0.25 vCPU / 0.5 Gi baseline on **all six**, the smallest Container Apps allocation, expressed
  through the conference variables: `conferenceIdentityResources` on Identity,
  `conferenceScaledResources` on Conference, Engagement, the Gateway and the UI, and a literal
  `{ cpu: json('0.25'), memory: '0.5Gi' }` on Notification, the one app the surge leaves alone.
  Conference and the Gateway were the last
  two at 0.5 vCPU / 1 Gi and were right-sized on 2026-09-02 from measured production utilization;
  the two comments carry the measurements and the revert instruction.
- An `http-scale` rule at 50 concurrent requests on **all six** apps, with replica bounds that depend
  on the role. Identity, Conference and Engagement use `minReplicas: 1` with
  `maxReplicas: conferenceScaledMaxReplicas`; Notification keeps
  a literal `maxReplicas: 2`; the Gateway uses `conferenceFrontDoorMinReplicas` and
  `conferenceScaledMaxReplicas`; and the UI raises its floor to the ceiling in
  conference mode. At baseline that is 1 to 2 replicas everywhere, which is
  what makes `cost-guard.yml`'s single `BASELINE_MAX_REPLICAS` of 2 a meaningful whole-fleet
  assertion. `minReplicas: 1` prevents scale-to-zero (which would destroy Blazor Server circuits and
  stop the outbox processors); HTTP scale-out at 50 concurrent requests gives the headroom needed for
  a conference-day load (the 2026 conference peaked at about 67 concurrent users). The UI floor has its own reason,
  stated above its scale block: a scale-in kills the Blazor Server circuits on the removed replica, so
  for the conference window the UI never scales in mid-day. The comment above Notification's scale block records the two conditions
  that make more than one replica safe (a WebSockets-only client that skips negotiate, so no sticky
  session is needed, and `TwoReplicaHubFanOutTests` in
  `Tests/Integration/MMCA.ADC.CrossService.IntegrationTests`, which boots two Notification replicas
  against one Redis container over that same transport, on every pull request and on weeknights through
  `cross-service-tests.yml`). It also states that deleting or skipping the
  test or going back to negotiate puts the cap back to 1, and explains why it stays off the conference
  ceiling: the hub sat at 0.03 cores in the 2026-10-03 rehearsal.
- `ASPNETCORE_ENVIRONMENT: 'Production'`, switches ASP.NET Core to the production configuration,
  which among other things leaves the OpenAPI endpoint unmapped: `MapCommonOpenApi()` maps it only in
  Development, or where `OpenApi:ExposeOutsideDevelopment` is true.
- `ApplicationSettings__DatabaseInitStrategy: 'Migrate'` on the four database-owning services: each
  service auto-applies its own database's
  pending migrations at startup as the **sole migrator**. `deploy.yml` deliberately has *no*
  separate `sqlcmd` migration step (a backstop would race the container's startup `Migrate()`,
  which is exactly what wedged MMCA.Store's first per-service deploy). Every replica of a service
  runs that migration at startup, and EF Core serializes concurrent replicas with an `sp_getapplock`
  migrations lock, so a second replica is safe and `minReplicas: 1` is a cost floor rather than a
  race guard. The build-time
  EF model-drift gate in `deploy.yml` still guarantees a migration exists for every model
  change, across all four migrations projects.
- `RateLimiting__Distributed: 'true'` on the four back-end services. Once a service can run more than
  one replica, a per-replica fixed window
  multiplies the effective budget by the replica count; this switch makes the global limiter's windows
  (one per signed-in user, one per anonymous hub client address) Redis-backed so one budget is shared,
  and a Redis outage fails those windows open, with at most one Warning a minute per process. The `auth-ip` policy is shared too: with
  `Distributed` on and a Redis client registered, every Identity replica counts one client IP
  against one allowance, and a Redis fault falls back to a per-instance count rather than failing
  open, because a login throttle that fails open is worse than a local one
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs`, `countLocallyOnRedisFault: true`).
  The `mcp` policy falls back the same way. The gateway limiters, the
  UI host's own per-IP limiter and Engagement's per-IP ticket-claim window stay per replica, so their
  effective limits scale with replica count.
- `RateLimiting__AnonymousPermitLimit: '0'` on the same four, which turns off MMCA.Common's anonymous
  per-address window (300 a minute by default). Their ingress is internal, and anonymous traffic is
  already metered per visitor where it enters, by the Gateway's edge limiter and by the UI host's own
  per-IP limiter, so a second window in each service is not wanted. The comment is explicit that the
  reason is not a lost address: the UI host stamps the visitor's address in `X-Forwarded-For` on its
  server-side calls and every host applies forwarded headers.
- `InternalCommands__LeaseSeconds: '900'` on Engagement and Conference. On Engagement a
  roster import attempt may run up to its 10-minute timeout, and on Conference an AI scoring pass runs
  for minutes, so the 300-second default claim lease
  could expire mid-attempt and let a second replica re-claim the row.
- `Outbox__PollingIntervalSeconds: '300'` on the four database-owning services. The outbox signal
  wakes the processor on every write and there is no processing delay by default, so a message leaves
  within tens of milliseconds whatever the poll interval; the 300-second poll only paces idle polling.
  This cuts SQL dependency
  telemetry that would otherwise flood the workspace around the clock (MMCA.Common's
  `OutboxPollFilterProcessor` also keeps the poll spans out of the export). The runbook turns the same number into a triage
  instruction: allow five minutes before concluding a manual outbox reset did not take
  (`infra/OPERATIONS.md`).
- `Outbox__DeadLetterRetentionDays: '30'` on the four database-owning services (the Gateway and the UI own no database and therefore no outbox). A
  dead-lettered row (retries exhausted or event type unresolvable, never delivered) keeps `ProcessedOn` null forever, so the
  processed-row sweep never reaches it and it stays in the pending index that every poll re-scans.
  `OutboxCleanupService` purges those rows on their own window, falling back to `RetentionDays`
  (default 7) when the key is `0`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs`, `OutboxSettings.cs` beside it). Setting 30 in production deliberately keeps a failed
  payload longer than a delivered one: thirty days from the dead-lettering to diagnose or replay it by hand before the row
  is deleted. `InternalCommands__DeadLetterRetentionDays: '30'` sits beside it on the same four
  services and does the same for dead-lettered internal commands.
- `Scheduler__PollingIntervalSeconds: '300'` on Identity, Conference and Engagement only,
  the same reasoning as the outbox interval applied to the
  scheduled-job runner: it smart-waits until the earliest due job, so the interval only bounds an
  idle sleep, and the 30-second default would wake every runner twice a minute per database for nothing.
  Notification does not get the key because it runs no scheduler: `Scheduler:Enabled` is `true` in
  exactly the three services that do
  (the `appsettings.json` of `MMCA.ADC.Identity.Service`, `MMCA.ADC.Conference.Service` and `MMCA.ADC.Engagement.Service`), and the Notification service declares no
  `Scheduler` section at all. The template's own note gives the pace that matters:
  the audit-trail cleanup job runs daily.
- `InternalCommands__PollingIntervalSeconds: '60'` on the four database-owning services, for the
  [ADR-114](https://ivanball.github.io/docs/adr/114-internal-commands-durable-job-queue.html)
  internal-command runner. It is deliberately faster than the 300-second outbox and scheduler polls,
  and slower than the framework default of 2 seconds. A row
  scheduled outside a transaction is signalled the moment it is written, and one enrolled in a
  transaction is signalled once that transaction commits, so the interval mainly bounds the retry
  of a failed row; 60 seconds keeps a deferred account or blob operation
  from sitting for five minutes, and the idle cost is one small indexed query per minute per
  database.
- `ConnectionStrings__redis` from Key Vault on all four services, which is the single key that turns on
  the distributed cache, cross-replica idempotency, distributed locks and counters, and the SignalR backplane.
- `MessageBus__Provider: 'AzureServiceBus'` + `MessageBus__ConnectionString` from Key Vault (blank
  when `useEntraServiceBus` is on), plus `MessageBus__QueueName` and
  `MessageBus__ProvisionTopology: 'false'`, select MMCA.Common's native Azure Service Bus transport
  at startup against the Bicep-declared topology on all four services (see the Service
  Bus section). Locally the AppHost calls `AddSelectedBroker("ADC_BROKER", sqlServer)`, which attaches RabbitMQ by default
  and the Service Bus emulator when that variable selects it.
- the `MessageBus__OriginSigning__*` block (`originSigningEnv`) on the four services, described in the
  Key Vault section.
- `Grpc__ServiceToken__SigningKey` from Key Vault on Identity, Engagement and Notification, the key that
  signs and validates the token on a gRPC call that has no user token to forward (Conference does not get it).
- `HealthProbe__Port` on the four services, a dedicated HTTP/1.1 listener the host adds when the key is
  set, and the target of all three probes (see below).

Three of the four services also carry
`Authentication__JwtBearer__RequireHttpsMetadata: 'false'` (Conference, Engagement, Notification), and
the template explains why in the comment directly above each
one. Their JWKS `Authority` is the ACA
**internal-ingress h2c URL** for Identity, `http://adc-prod-identity`: the apps dial each other over
`http`, and the framework's secure-by-default HTTPS metadata requirement would otherwise reject that
discovery fetch outright. The `http` scheme is what the app sees, not what crosses the network: with
`peerTrafficEncryptionEnabled` at its default of true the platform encrypts calls between apps in the
environment. Identity itself does not carry the key because it issues the tokens rather than
validating them against a remote authority, and the Gateway does no JWT validation at all.

[Rubric §17, DevOps & Deployment] specifically calls out environment parity. The same six
deployables that run under Aspire locally also run as Container Apps in production, with the
transport switch (`RabbitMQ → AzureServiceBus`), the SQL location switch (`SQL Server container
→ Azure SQL`), and the secret management switch (`environment variable → Key Vault secret`) all being
configuration differences, not code differences. Application code is identical in both environments.

#### Ingress transport choices

Two distinct transport configurations appear across the six apps:

**HTTP/2 cleartext (`transport: 'http2'`, `allowInsecure: true`)**: used by Identity, Conference,
and Engagement. These three
services run Kestrel in `Http2`-only on cleartext (h2c prior knowledge), which is required for
cross-service gRPC: Kestrel cannot negotiate HTTP/2 via ALPN without TLS, and the apps see internal
service-to-service traffic as cleartext. `allowInsecure: true` is
required here because h2c is technically cleartext HTTP/2. The field name is misleading: the ingress
is internal (`external: false`), and the platform's peer-to-peer encryption covers the hop.
The operational consequence is in the runbook (`infra/OPERATIONS.md`): probe these three with
`--http2-prior-knowledge`, because a default HTTP/1.1 `curl` reports a failure that is not there.

**HTTP/1.1 (`transport: 'http'`)**: used by Notification, Gateway, and UI. Notification runs
Kestrel in `Http1AndHttp2` because SignalR's WebSocket transport begins with an HTTP/1.1 Upgrade
handshake. Gateway and UI use HTTP/1.1 because they are the external
entry points (Blazor Server also uses the WebSocket upgrade from
HTTP/1.1).

Notification carries a third shape on top: `additionalPortMappings` exposes an internal-only TCP
port 8081 for the cleartext h2c gRPC ingress (`LiveChannelPush`). TCP
passthrough is what sidesteps the envoy HTTP/1.1-versus-HTTP/2 conflict, because the main ingress
must stay `http` for WebSockets while gRPC needs end-to-end HTTP/2 (the
[ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed-transport
profile).

#### Probes on a dedicated HTTP/1.1 listener

Kestrel in HTTP/2 prior-knowledge mode rejects the platform's HTTP/1.1 `httpGet` probe with
a `400 Bad Request`, which would fail the liveness check and cause a restart loop. Rather than
degrading the three h2c services to port-only `tcpSocket` probes, each service opens a
**dedicated HTTP/1.1 probe listener** that is not exposed via ingress: `HealthProbe__Port: '8081'`
on Identity, Conference and Engagement and `'8082'` on
Notification (because 8080 and 8081 are already the ADR-012 pair). ACA probes may
target a port that ingress does not publish, so all six apps use `httpGet` probes and all six carry
the same three, with one deliberate difference in
where the Gateway's readiness probe points:

| Probe | Path | Cadence | Semantics |
|---|---|---|---|
| `startup` | `/alive` | `initialDelaySeconds: 5`, `periodSeconds: 5`, `timeoutSeconds: 3`, `failureThreshold: 30` | up to 150s for a cold container to answer at all |
| `liveness` | `/alive` | `periodSeconds: 30`, `timeoutSeconds: 3`, `failureThreshold: 3` | self-only, so a SQL outage never restarts the container |
| `readiness` | `/health/ready` (Gateway: `/alive`) | `initialDelaySeconds: 3`, `periodSeconds: 30`, `timeoutSeconds: 6` (Gateway: `3`), `failureThreshold: 3` | warmup gate, plus the SQL Server check on the four services (UI: warmup gate only; Gateway: self-only, see below) |

The readiness timeout is the one probe value that differs by path: 6 seconds on the five apps whose
readiness runs `/health/ready`, 3 seconds
everywhere else, including the Gateway's `/alive` readiness probe. On the four services the longer
budget covers a database round trip; the UI has it too although it owns no database.
The template carries no comment giving the specific reason for 6 seconds over 3
(see the last section).

The liveness/readiness split is the load-bearing part: `/alive` checks the
process only, so a database outage does not trigger a restart loop, while `/health/ready` fails when
a service replica cannot reach its database, pulling it out of rotation instead of letting it serve 500s.
Readiness is also gated on `WarmupHostedService` completing: the OIDC discovery fetch on the three services that set a JWKS authority, and a self-request
warm-up task on Identity, Conference and Engagement. A task that fails or times out is logged and does not
keep the gate closed. ACA holds
back user traffic until the replica is warm. Gateway and UI probe their own 8080 because their Kestrel accepts HTTP/1.1 directly.

**The Gateway's readiness probe targets `/alive`.** `/alive` makes no
downstream request, so a probe every 30 seconds never puts traffic on a back-end service. The
comment records the two properties that buys. On the bill, no request from the Gateway's probe keeps
an otherwise idle downstream replica off the Container Apps idle rate (the same idle-line problem the
Live Metrics switch above addresses). On availability, the downstream checks registered by
`AddGatewayDownstreamHealthChecks` are tagged `optional` and sit outside `/health/ready`, so one
failed downstream never marks the only Gateway replica unready and takes the whole site down, healthy
routes included. The choice costs no cold-revision protection: the Gateway registers no JwtBearer
scheme, so the only warm-up task `AddServiceDefaults` gives it (OIDC metadata) has nothing to wait
for. The full downstream aggregate stays on `/health`, which is what the availability web test and
its alert probe.

**Readiness runs every 30 seconds, not every 10, and that is a telemetry-cost decision.** The comment
on Identity's probes gives the arithmetic: the DB-aware readiness check issues a SQL `SELECT 1` per
probe, so a 10-second period comes to 360 request rows plus 360 dependency rows per app per hour of App
Insights ingestion when neither is sampled. That arithmetic leaves out MMCA.Common.Aspire's probe
filter: `Telemetry:FilterProbeTelemetry` is on by default and no ADC
configuration turns it off, so probe requests and the calls beneath them are left out of the exported traces.
`failureThreshold` stays at 3, so the honest trade is stated in the comment: an unhealthy replica
leaves rotation within about 90 seconds instead of 30. That is acceptable precisely because
readiness is not the paging signal, `/alive` (liveness, also 30s) and the outside-in availability
test are. Startup probing stays at 5 seconds, because startup latency is what a deploy
actually waits on.

Readiness is powerful enough to be dangerous, which is the lesson the `revision-activation-failed`
alert encodes: an over-broad readiness check does not take the fleet down, it silently prevents new
code from ever taking traffic. The runbook's guidance on that alert is to look at `/health/ready`
on the named app first, since an untagged infrastructure health check gating readiness is the usual
cause.

#### Service Discovery (`services__<name>__http__0`)

Aspire's service discovery convention uses env vars of the form `services__<service-name>__http__0`
to resolve service endpoints. In production these point at internal ACA hostnames:

- Gateway -> all four services: `conference`, `identity`,
  `engagement`, `notification`, each as `http://${<app>.name}`
- Conference -> `services__engagement__http__0 = http://${prefix}-engagement`
  (using the literal `${prefix}-engagement` rather than `${engagementApp.name}` to avoid a
  Bicep symbolic cycle, Conference and Engagement both reference each other)
- Engagement -> `services__conference__http__0 = http://${prefix}-conference`, literal for the same
  reason
- Engagement -> `services__identity__http__0 = http://${identityApp.name}`, for
  `IVerifiedUserLookupService`: linking roster tickets to accounts that already hold a confirmed
  address
- Notification -> `services__identity__http__0 = http://${identityApp.name}`,
  for the `IAttendeeQueryService` lookup of the attendee user ids a notification goes to
- Notification -> `services__conference__http__0 = http://${conferenceApp.name}`, for the live-channel
  join gate: it asks Conference whether the event or session behind a channel key is one the caller
  already sees on the public agenda
- Identity -> `services__engagement__http__0 = http://${prefix}-engagement`, for the data-subject
  export's Engagement section and for the ticket-invitation lookup behind sign-in links
- Identity -> `services__conference__http__0 = http://${prefix}-conference`,
  for `AddConferenceUserExportClient` (`IUserConferenceExportService`): the Conference section of the
  same export, the feedback answers the user authored. It uses the literal name because
  Conference references `identityApp` for its JWKS authority, and it is a
  best-effort consumer, so an unreachable peer degrades only that section of the export.

Two edges use a **named** endpoint rather than the default `http` one, because they target
Notification's dedicated h2c gRPC port: `services__notification__grpc__0 = http://${prefix}-notification:8081`
from Identity (the Notifications section of the same data-subject export) and
from Engagement (the best-effort live-channel push). Both use the literal
`${prefix}-notification` name so deployment ordering stays unconstrained, since Notification itself
references `identityApp` for its JWKS authority.

The same service names work locally because the AppHost injects them as
service-discovery environment variables of the same form, pointing at the assigned local ports. The
Gateway resolves the names in its YARP clusters with `AddServiceDiscoveryDestinationResolver()`, and the
gRPC clients resolve theirs through `AddTypedGrpcClient`, in both environments.

#### Identity Service specifics

Identity is the JWT issuer and JWKS endpoint. Its JWT configuration:

```bicep
{ name: 'Jwt__SigningAlgorithm',   value: 'RS256' }
{ name: 'Jwt__Issuer',            value: 'https://${prefix}-gateway.${...defaultDomain}' }
{ name: 'Jwt__Audience',          value: 'AtlDevConapi' }
{ name: 'Jwt__AccessTokenExpirationMinutes', value: '15' }
{ name: 'Jwt__RefreshTokenExpirationDays',   value: '7' }
```

`Jwt__SigningAlgorithm` is the literal `'RS256'`, not a ternary: the comment above it says RS256 is the
only signing algorithm because the RSA keys are required parameters. The RSA private key from Key Vault signs tokens and the
public key is published at `/.well-known/jwks.json`, wired by five unconditional env entries:
`Jwt__RsaPrivateKeyPem`, `Jwt__RsaPublicKeyPem`, `Jwks__Enabled: 'true'`,
`Jwks__KeyId` (the `jwksKeyId` parameter) and `Jwks__RsaPublicKeyPem`. A rotation adds one conditional block: while `rsaPreviousPublicKeyPem` is
set (`hasPreviousRsaKey`), Identity declares the `rsa-previous-public-key-pem`
vault secret and publishes and accepts the outgoing key as
`Jwks__AdditionalKeys__0__*` under the old kid (`previousJwksKeyId`, the literal `'mmca-adc-2026'`), so tokens it signed keep validating until they expire.
The same block sets `Jwt__MinimumRsaKeySizeBits` to `'2048'`: MMCA.Common holds
every configured RSA key to a 3072-bit floor outside Development and the pre-rotation key is
2048-bit, so the floor drops for exactly as long as that key is configured and returns with its
removal. The vault secret itself is always written, as `'unused'` when the parameter is empty
(`kvRsaPreviousPublic`), so the vault shape stays stable and the per-secret
grant in `scripts/security/bootstrap-identities.ps1` always has a target. The other three services
fetch the JWKS document
through the internal authority (`Authentication__JwtBearer__Authority = 'http://${identityApp.name}'`)
to validate tokens without a shared secret
([ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html),
cross-service token validation via JWKS). The 15-minute access token lifetime limits the blast radius of a
leaked token.

Identity is also the app that carries the avatar-storage wiring:
`FileStorage__ServiceUri` and `FileStorage__ContainerName`, pointed at the storage account's blob
endpoint and the `avatars` container (Conference carries the same two keys, pointed at
`session-assets`). `AZURE_CLIENT_ID` sits beside them and
pins the app's identity by client id so `DefaultAzureCredential` resolves the intended identity
explicitly rather than relying on discovery order. The other five apps carry that pin too, for the Key
Vault configuration source (see the Key Vault section).

Identity is one of the two apps that persist the **DataProtection key ring**: `DataProtection__BlobStorageUri` points at
`<blob endpoint>dataprotection-keys/keys.xml` in the private container described above, and
`DataProtection__ApplicationName: 'MMCA.ADC'` is the isolation name the ring is scoped by (the same
value on the UI, which is what makes the two apps share one ring rather than two). The comment
above them states the failure mode: Identity does OAuth cookie
cryptography across up to `conferenceScaledMaxReplicas` replicas with no session affinity, so with
a per-replica ring a login started on one replica fails on another. `MMCA.Common.Azure.Startup`'s
`AddAzureDataProtection` reads both keys, and `DataProtection:BlobStorageUri` is the gate: absent,
the method does nothing and the host keeps ASP.NET Core's default ring, local to that process or
machine, which is what local development and the tests want
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`). The call
also registers the marker the framework's startup tripwire checks, so a host given
`DataProtection:BlobStorageUri` without calling it fails at startup rather than running every
replica on its own key ring. Both apps also take `DataProtection__KeyVaultKeyUri` when
`dataProtectionKeyVaultKeyUri` is set, which encrypts the ring at rest.

Identity is also the app that sends the account emails, so it receives the SMTP block
(`Smtp__Host`, `Smtp__Port`, `Smtp__Username`, `Smtp__EnableSsl: 'true'`, `Smtp__From`) with the password arriving separately as a `secretRef` only when one is configured
(gated on `hasSmtpPassword`). Sitting with them is
`PasswordReset__ResetUrl`, the absolute URL of the UI reset page the
forgot-password email links to
([ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html)). It points at
the same UI origin `OAuth__UIBaseUrl` uses but is injected **unconditionally**, and the comment
above it says why: password recovery is a local-credential feature and has
to work whether or not an external OAuth provider is configured, so gating it behind `hasAnyOAuth`
would silently degrade the reset mail to a token-only message on any deployment without social
login. Two more email links are pinned the same way, for the
[ADR-116](https://ivanball.github.io/docs/adr/116-identity-completions-opt-in.html) flows:
`Authentication__EmailConfirmation__ConfirmationUrl` and `Authentication__SignInLinks__SignInUrl`.
`Authentication__EmailConfirmation__RequireConfirmedEmail` is `'false'`, so an attendee who registers on
the conference floor can use the app before reaching their inbox; organizer, content editor and
speaker-linked accounts still need a confirmed address, a rule `AuthenticationService` applies in code.

Identity is the one app that can carry the full configuration of all three external OAuth providers, and each block is
all-or-nothing: GitHub and Google contribute a client id plus a
`secretRef`, while Apple contributes four entries (services id, team id, key id, and the `.p8`
private key as a `secretRef`). `OAuth__UIBaseUrl` follows under `hasAnyOAuth`, because
the post-login redirect target is provider-independent.

Identity is sized at 0.25 CPU / 0.5 Gi at baseline and is the one app that goes to a full vCPU and
2 Gi in conference mode (`conferenceIdentityResources`). JWT operations are CPU-cheap once
the key is loaded; password hashing is not. Every password sign-in and registration is at least one PBKDF2-HMAC-SHA512
hash (210,000 iterations for a new one; a legacy 600,000-iteration hash still verifies and is
rehashed), and the 2026-10-03 rehearsal, run when every hash took 600,000, pinned four replicas at a 0.5 vCPU limit at
about five sign-ins a second.

Conference mode also raises Identity's own per-IP limits, because a venue Wi-Fi reaches the service
through one NAT address: the service-side `auth-ip` window goes from 30 to
1200 a minute and the per-IP registration cap from 10 to 500 an hour, and both keys are absent outside
conference mode. The 1200 is sized against the shared window, not a per-replica one: with
`RateLimiting__Distributed=true` the `auth-ip` window is one Redis window per IP shared by every
Identity replica, so 1200 keeps the capacity a per-replica 300 gives
across four replicas. The comment also pins the exact key name,
`RateLimiting__AuthIpPermitLimit`, because the composed service host (`AddMmcaServiceHost`) calls the
configuration overload of `AddCommonRateLimiting`, which binds the `RateLimiting` section onto
`RateLimitingSettings.AuthIpPermitLimit` (default 30, `MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs`), and a key
nested under an `AuthIp` section would be silently ignored.

#### Conference Service specifics

Conference carries the heaviest surface of the four services: twenty-six API controllers
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/`), an AI scoring path
(Anthropic API), and the role of read-heavy entry point for the event/session catalog. It ran at
0.5 CPU / 1 Gi until 2026-09-02 and runs at 0.25 CPU / 0.5 Gi like every peer at baseline,
doubled in conference mode. The comment above its `resources` line is the model for how a right-sizing decision should
be recorded: CPU averaged 0.012 to 0.017 cores with p95 under 0.03 against
the half-core it held, and the working set ran 320 to 380 MB. It also names itself as **the app to
watch**, because a p95 working set of 376 MB is 73% of the 512 MiB limit, and states the revert
as one line and one deploy. The second-order effect is called out too: a smaller CPU quota throttles
the startup spike, so cold start roughly doubles, which traffic never sees because ACA keeps the
previous revision serving until readiness goes green.

The AI provider key is injected only when `hasAiApiKey = true`. The
secret reference keeps the Key Vault secret's `anthropic-api-key` name, while the env var it feeds is
the provider-neutral `Ai__ApiKey`:

```bicep
secrets: union(
  [ ... sql, redis, origin-signing and service bus ... ],
  hasAiApiKey ? [{ name: 'anthropic-api-key', keyVaultUrl: ..., identity: conferenceAppMi.id }] : []
)
// and in the env union:
hasAiApiKey ? [{ name: 'Ai__ApiKey', secretRef: 'anthropic-api-key' }] : []
```

This is the `union()` + conditional array pattern used throughout `main.bicep` to keep optional
secrets and env vars out of the resource definition when not configured, rather than passing empty
strings to the container.

#### Engagement Service specifics

Three things stand out on Engagement. It has no optional secret: its
`secrets` list is fixed. It holds the gRPC service-token key, which it uses to **sign** the token it
attaches to calls made with no user behind them (the roster import's account link to Identity, the
live-channel publish drain to Notification) and to validate the one Identity presents on the
ticket-invitation lookup. And in conference mode it raises
`Tickets__MaxClaimAttemptsPerClientIp` from 10 to 500 per window, because the venue NAT makes every
attendee one client IP; the per-account claim budget still applies.

Conference, Engagement and Notification also carry `Smtp__EnableSsl: 'true'` although none of them has a
relay configured: the template keeps TLS on for all four services, so one that starts sending mail never
does so in clear. None of the three holds the relay's address or its password: they send no mail, and
[`MailRelaySettingsTests`](group-29-testing-infrastructure.md#mailrelaysettingstests) fails the build when
one of them gets a relay setting or the `smtp-password` reference.

#### Notification Service specifics

Three settings stand out on Notification:

1. `transport: 'http'` instead of `'http2'`, SignalR WebSocket requires an HTTP/1.1 Upgrade
   handshake, plus the extra internal-only h2c port 8081 for gRPC.
2. Its probe listener is on **8082**, because the ADR-012 mixed profile already
   owns 8080 and 8081 and those two endpoints are load-bearing.
3. It receives the native-push env block when `deployNotificationHub` is on. It is
   not the only one: Identity carries the same block, because account erasure deletes the erased user's
   device installations through the same hub.

It runs no scheduler, so unlike the other three it gets no `Scheduler__PollingIntervalSeconds`.
Its readiness probe is what holds back ACA ingress until the
`WarmupHostedService` has finished its OIDC discovery fetch from Identity (or given up on it) and the database answers.
It is the only app that keeps a literal
0.25 vCPU / 0.5 Gi and `maxReplicas: 2` in conference mode, for the
reason given in the shared scale discussion above. Its Redis backplane is watched by the
`signalr-backplane-errors` alert, because a broken Redis link would otherwise silently split the hub
into per-replica islands.

#### Gateway specifics

Gateway is the sole externally-reachable back-end entry point (`external: true`, `allowInsecure: false`). It is a pure YARP reverse proxy: no DbContext, no
JWT issuing, no module. Its env configuration is service-discovery entries, CORS, the vault
reference, two optional rate-limiter keys, the OAuth redirect base and the conference-mode limits:

```bicep
{ name: 'Cors__AllowedOrigins__0', value: 'https://${prefix}-ui.${...defaultDomain}' }
```

CORS is scoped to exactly the UI's FQDN, not a wildcard. Gateway was right-sized
alongside Conference on 2026-09-02 and runs at 0.25 CPU / 0.5 Gi at baseline, doubled in
conference mode because the 2026-10-03 rehearsal ran four replicas at 0.23 of 0.25; its
comment records the easier half of that decision, a 190 to 235 MB working
set comfortably inside the limit because pure YARP forwarding holds no DbContext. Its readiness
probe is the one exception to the fleet's `/health/ready` convention: it targets `/alive`, for the cost and blast-radius reasons given in the probe section above. It
is also the target of the availability web test described above, which is where the full downstream
aggregate on `/health` is still checked. Like the other five deployables it reads Key Vault
configuration at startup through `KeyVault__Uri` plus `AZURE_CLIENT_ID`; the
client id is there because the app carries only the user-assigned identity and the ACA identity
endpoint needs it named, or `DefaultAzureCredential` would fail the startup vault read.

Its two conditional secrets are both rate-limiter keys, unioned rather than kept as one conditional
array because either can be present on its own. The first is the
[ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)
synthetic-traffic bypass. When `hasSyntheticTrafficSecret` is true the app declares a
`synthetic-traffic-secret` Key Vault reference and receives
`GatewayRateLimiting__SyntheticTrafficSecret` as a `secretRef`. A request
presenting that value in the `X-Synthetic-Traffic-Key` header skips both chained edge limiters, so
the monthly k6 run measures backend capacity instead of the per-IP window. The second is the
trusted-internal-caller key, `GatewayRateLimiting__TrustedCallerSecret`. A request carrying that
value in the `X-Internal-Caller-Key` header skips the replica-wide concurrency ceiling. On the per-IP
window it is counted against the visitor named by the `X-Forwarded-For` entry left after the
Gateway's forwarded-headers step, and takes the no-limiter partition only when no entry is left
(`TrustedCallerMode`, default `PerVisitor`). It exists for the UI host, whose server-side
calls all leave from one container address, which the per-IP window would otherwise collapse into a single
partition and throttle for the whole site. Absent, each key's treatment is off and every request
is limited as an ordinary client, which is the correct default for a public entry point.

The Gateway also carries `OAuth__UIBaseUrl` under `hasAnyOAuth`. Its edge
limiter is the one that refuses a throttled external sign-in, and its redirect builder reads
that key, so without it the refusal lands on the Gateway's own `/login` instead of the UI's
throttled message.

Conference mode adds two more limiter keys: the edge window goes from 120 to
3000 a minute per replica and the `auth-tight` policy (login, register and the machine-client token endpoint) from 30 to 300, because
the whole venue Wi-Fi reaches the gateway through one NAT address and windows sized for one person
per IP would return 429 to the crowd. Outside conference mode both keys are absent and the
`appsettings.json` values apply. The Gateway's minimum
replica count also rises to 2 in conference mode (the UI's goes to 4); it holds no database, so a second
always-on replica costs compute only.

The transport contract is the last thing the template records. The Gateway forwards over HTTP/2 to the
three h2c-prior-knowledge backends, whose ACA ingress is `transport: http2`: the `identity`,
`conference` and `engagement` clusters in the Gateway's `appsettings.json` each declare `Version` 2.0
with `VersionPolicy` `RequestVersionExact`, so YARP sends the HTTP/2 preface. The two Notification
clusters state neither and stay on HTTP/1.1. That pairing is why the ingress choice on those three services and the forwarder
policy cannot be changed independently.

#### UI specifics

UI is the other externally-reachable app (`external: true`). Its `secrets` array
holds at most the trusted-caller key, and it is sized at the 0.25 CPU /
0.5 Gi baseline, doubled in conference mode. Its non-obvious configuration points:

**Sticky sessions**:
```bicep
stickySessions: { affinity: 'sticky' }
```
Blazor Server runs the component model as a stateful SignalR circuit on the server. If a request
from a browser is load-balanced to a different replica than the one holding the circuit, the
circuit drops. Sticky session affinity pins each browser session to one replica. The header comment
on the resource states both Blazor Server requirements together: sticky
sessions and `minReplicas >= 1`.

**Dual API endpoints**:
```bicep
{ name: 'Api__ApiEndpoint',     value: 'http://${gatewayApp.name}' }
{ name: 'Api__WasmApiEndpoint', value: 'https://${gatewayApp.properties.configuration.ingress.fqdn}' }
```
Server-side Blazor rendering calls the Gateway by its app name, so the call stays inside the
Container Apps environment and skips public DNS. WebAssembly code in the browser has
no access to the internal ACA DNS, so its API calls go to the UI's own origin (`/api/**`), which the UI
host forwards to the Gateway, and the external FQDN serves full-page navigations such as an external
sign-in. The UI serves both addresses via a `/client-config` endpoint, so the WASM app discovers them
without a URL being baked into the WASM build.

**Shared DataProtection key ring**: the UI carries the same
`DataProtection__BlobStorageUri` and `DataProtection__ApplicationName: 'MMCA.ADC'` pair as Identity,
pointed at the same `dataprotection-keys/keys.xml` blob. The reason is the one above with the
consequence reversed: sticky sessions pin a **circuit** to a replica, but the UI also mints the SSR
session cookie and antiforgery tokens, and those travel with the browser rather than with the
circuit, so across up to `conferenceScaledMaxReplicas` replicas a per-replica ring makes
them undecryptable on another replica. `AZURE_CLIENT_ID` pins the identity that
`DefaultAzureCredential` uses for both the blob access and the vault read.

The UI receives only the OAuth **client ids** when a provider is configured, one per provider
including Apple; every client secret stays on Identity, which is the app
that completes the exchange.

In conference mode the UI host's own per-IP window, which counts page loads and the `/api` proxy and
so is shared by everyone behind the venue NAT, rises from 1200 to 12000 a minute per replica, and its replica floor rises to the conference ceiling so no circuit is lost
to a mid-day scale-in (see the shared scale discussion above).

### Outputs

```bicep
output acrLoginServer     string = acr.properties.loginServer
output gatewayFqdn        string = gatewayApp.properties.configuration.ingress.fqdn
output uiFqdn             string = uiApp.properties.configuration.ingress.fqdn
output sqlServerFqdn      string = sqlServer.properties.fullyQualifiedDomainName
output serviceBusEndpoint string = serviceBus.properties.serviceBusEndpoint
output appInsightsName    string = appInsights.name
```

`gatewayFqdn` and `uiFqdn` are consumed by the Phase 5 gate, the `deploy.yml` step named
"Smoke test (rollback on failure)". It is
**two** gates in a deliberate order, and the comment above them explains why the order matters.

**5a, activation.** For every app, the newest revision (by `createdTime`) must report `healthState`
Healthy, `runningState` Running or RunningAtMaxScale, and `trafficWeight` 100,
polled on one shared budget of about ten minutes for the whole fleet (30 passes, 20 seconds apart). This gate
proves the code just built is the code now serving. The HTTP probes alone cannot prove that: they
all enter through the Gateway, and a healthy Gateway keeps serving from the **previous** backend
revision when the new one never goes ready, so every probe answers from old code and the run goes
green. That is exactly how the Redis readiness regression hid for four days between 2026-08-29 and
2026-09-02.

**5b, reachability.** The same step then probes every service through the Gateway:
Gateway `/health`, Identity via `/.well-known/jwks.json`, Conference via
anonymous `GET /Events`, plus the UI root. For the two auth-gated endpoints, `/Bookmarks` (Engagement) and
`/Notifications/inbox` (Notification), the asserted status is exactly **401**, not 2xx: an anonymous request must
be rejected _by the service_, which only happens when the service is up and serving.
A security-headers check rides along but is explicitly
informational: a missing hardening header is not a "revision not serving"
failure and must not trip the rollback.

If either gate fails, the job fails, and the step rolls back only the apps whose newest revision is
not serving. Two guards are worth
reading. Guard 1 re-checks each app's newest revision and skips the
rollback when it is already serving, so a smoke failure originating elsewhere never takes a healthy
app down. Guard 2 selects the rollback target by `provisioningState == 'Provisioned'` **and**
`healthState == 'Healthy'` **and** `active == true`, excluding the newest by name: a revision that
failed activation is still "Provisioned", so filtering on health is what keeps the choice honest.
It also reports separately when a rollback itself failed, so a partially rolled-back fleet never
looks like a clean auto-revert, and a summary line counts the apps rolled back, skipped, without a
candidate and failed. Both gates stop at a deadline five minutes before the job's 40-minute timeout,
which keeps a reserve for the rollback.

Only after both gates does the job run its one piece of housekeeping, the `buildcache` purge
described in the foundation section. The ordering is the point: a
continue-on-error step placed before the gates would be noise inside the decision; placed after
them, it can only reclaim storage from a deploy that already shipped.

`sqlServerFqdn` is an output of `main.bicep` (each service connects to its own
database via the per-service connection strings written into Key Vault; `deploy.yml` itself does not
run `sqlcmd` against the server, migrations are applied by the services at startup).

---

## Deployment model summary

The complete credential chain:

```
GitHub OIDC token (ephemeral, per-workflow-run)
  → Entra ID federated credential → deploy UAMI access token
    → Bicep deployment (Contributor on acc-rg)
      → writes Key Vault secrets (Key Vault Secrets Officer on adckv…)
      → the build job pushes images to ACR (AcrPush on the deploy side)
        → Container Apps pull images via each app's identity (AcrPull, bootstrapped out-of-band)
          → Container Apps read secrets from Key Vault via the same identity
            (Key Vault Secrets User, bootstrapped out-of-band)
```

No static Azure credential exists at any link in this chain. The GitHub secrets
`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` are the OIDC registration
parameters, public identifiers, not secrets. The genuine secrets (`SQL_ADMIN_PASSWORD`,
`JWT_RSA_*`, `GRPC_SERVICE_TOKEN_SIGNING_KEY`, `OAUTH_APPLE_PRIVATE_KEY_PEM`, `SYNTHETIC_TRAFFIC_SECRET`, etc.) flow from GitHub
Actions encrypted secrets into Key Vault during deployment and from Key Vault into containers at
runtime.

One honest caveat, recorded in
[ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html): the pipeline is
still a plaintext path. Values arrive as `@secure()` Bicep parameters written from GitHub secrets
into `/tmp/deploy-params.json` on the runner at deploy time. The vault removes the
app-configuration copy of a secret, not the CI copy; rotating one still means rotating a GitHub
secret and redeploying. The origin-signing key does not take that path: `deploy.yml` generates it
straight into the vault, once, and it never passes through a GitHub secret or a parameter.

---

## Rubric category cross-reference

| Rubric category | Where it appears in these files |
|---|---|
| §7 Microservices Readiness | Per-service databases ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)); service-discovery env vars (including the two named `grpc` endpoints); gRPC transport selection |
| §8 Data Architecture | Four per-service databases as the whole database estate; LTR policies; the AtlDevCon archive dropped and its bacpac deleted (no rollback source left); the conference-mode S2 tier on all four databases; EF model-drift gate in deploy.yml (migrations applied by services at startup) |
| §11 Security | UAMI/OIDC model; Key Vault-backed secrets ([ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)) plus the `KeyVault__Uri` configuration source on every app under the shared identity (empty under `usePerAppIdentities`); per-app identities behind `usePerAppIdentities`; Entra-only SQL behind a one-way flag; at most one conditional secret on the UI and two on the Gateway; `adminUserEnabled: false`; `@secure()` parameters; required RSA keys with no HS256 fallback; staged `useManagedIdentitySql`; private `dataprotection-keys` container for the shared key ring (at-rest Key Vault encryption of that ring switched on by `dataProtectionKeyVaultKeyUri` once the operator-created key and its grant exist); Shared Key access off on the storage account by default; the scoped `RequireHttpsMetadata: false` on the three internal JWKS consumers; the secret-gated rate-limiter bypass ([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)); database-level `UPDATE`/`DELETE` auditing on `dbo.AuditTrailEntries` in the three databases that carry the trail, so the admin login cannot rewrite it unrecorded ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)); platform encryption of app-to-app traffic on by default; the origin-signing key on the four services; no static Azure credential in the deploy chain |
| §13 Observability | Workspace-based App Insights; per-service `OTEL_SERVICE_NAME`; Application Map coverage; six SLO scheduled query rules (the AI-scoring token ceiling among them, enabled by `hasAiApiKey`) + workbook in the alerts' filtered forms ([ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html)); outbox dead-letter, outbox backlog-age, outbox broker-breaker, internal-command backlog-age, SQL dependency, revision-activation, SignalR backplane, live-broadcast-dropped, native-push-failed, MCP tool-refusal and refused-origin alerts over the same workspace, a Service Bus dead-letter metric alert, always-on log-ingestion-cap, auth-failure-spike, 403-burst and key-ring-access alerts, plus the three default-off security-signal alerts (failed SQL sign-ins, Key Vault secret reads, registry pushes); the 15-minute evaluation cadence and its stated detection-latency trade |
| §17 DevOps & Deployment | Two-phase Bicep split; Incremental mode (and the operator step a template deletion still needs); image sha-tagging + registry build cache, with every image rolled out by the digest the build pinned; service-startup migration (sole migrator, replicas serialized by EF Core's `sp_getapplock` lock); `conferenceMode` switched by a dated repository variable on every deploy; the revision-activation gate followed by the smoke gate, then the post-deploy cache purge |
| §29 Resilience & Business Continuity | LTR on per-service databases; SLO alerts; sev-1 Gateway availability web test with a window that tracks its probe cadence; the `revision-activation-failed` alert for a rollout that silently never took traffic; guarded rollback in the smoke gate; `minReplicas: 1` (front-door floor 2, UI floor 4 in conference mode); Redis-shared rate-limit windows; readiness probes with a self-only liveness split |
| §31 Cost Efficiency / FinOps | `commonTags` on the billable resources plus a per-service `service` tag on the six apps and four databases; monthly budget with 80%/100% thresholds; `cost-guard.yml` surge-drift gate against a `maxReplicas` 2 / SQL Basic baseline that honours the `CONFERENCE_MODE_UNTIL` window; workspace `dailyQuotaGb` parameter (default 5); 25% trace sampling; Warning OTel log floor; the Gateway-only Warning floor on YARP's per-request logs; Basic-tier DB sizing plus the archived-and-dropped AtlDevCon database; 300s outbox and scheduler polls; the three disabled metric groups and disabled Live Metrics, plus the 300s metric export interval; 30-second readiness probes; 15-minute SLO-rule and web-test cadences; the `aiScoringTokenCeiling` two-day AI provider token alert; Defender for Storage off by default (about $10 a month that bought activity monitoring only), declared unconditionally so `false` actively disables a previously enabled plan, with a 50 GB monthly cap on on-upload scanning when switched on; Defender for SQL declared `Disabled` by default on the same reasoning; 0.25 vCPU / 0.5 Gi baseline container sizing with the conference surge confined to a dated window; the daily three-step ACR purge task plus its post-deploy re-run |

---

## Not determinable from source

- The exact `AcrPull` and `Key Vault Secrets User` role-assignment commands used in the out-of-
  band bootstrap are referenced in `main.bicep` comments but the
  commands themselves live in `infra/DISASTER-RECOVERY.md`, which is private to the ADC repo and out
  of scope for this chapter. A distilled version is published in the framework's reference runbook,
  `MMCA.Common/samples/deployment/DEPLOYMENT.md`.
- Whether the Notification Hubs namespace, the `adc-push` hub and its `app-backend` rule actually
  exist in a given subscription is not visible here: the template only references them as
  `existing`, and the out-of-band creation steps live in
  `Docs/MobileReleaseRunbook.md` section 5, which is private to the ADC repo. With
  `deployNotificationHub` defaulting to true, a deploy into an environment where they do not exist
  fails at the `listKeys()` call rather than skipping the wiring.
- Whether the `AtlDevCon` drop, the bacpac deletion and any leftover `sql-archive` container are
  reflected in a given subscription is likewise outside the template: a `main.bicep` comment points
  to `infra/DISASTER-RECOVERY.md` for the outcome, but the resource group is the only place that shows
  what exists.
- Whether `CONFERENCE_MODE_UNTIL` is set, and therefore whether production is at baseline
  or surged, is repository state, not source: only the `deploy.yml`, `cost-guard.yml`
  and `conference-day-load-test.yml` output of a given run shows it.
- The `USE_MANAGED_IDENTITY_SQL`, `SQL_AAD_ADMIN_LOGIN` and `SQL_AAD_ADMIN_OID` repository variables
  are **not visible in the repository**, because they are GitHub repo configuration rather than
  source: the template defaults are `false` and empty. `infra/OPERATIONS.md`
  documents production as running passwordless managed-identity SQL, which is only possible with
  that flag set, so treat the template as the shape and the repository variables as the state;
  neither alone tells you what production is doing. The other staged switches are the same case
  (`USE_PER_APP_IDENTITIES`, `SQL_ENTRA_ONLY_AUTH`, `USE_ENTRA_REDIS`, `USE_ENTRA_SERVICE_BUS` and the
  two key-off flags on top of them). So is
  `AZURE_RESOURCE_GROUP`, whose value the workflows read from a repository variable (the runbooks name
  it `acc-rg`), and the `SMTP_*` set, which
  decides whether the SMTP env block on Identity carries a real relay or empty
  strings (the port alone falls back to `587`). The SQL region is no variable at all: `deploy.yml` sets `SQL_LOCATION` to the literal
  `eastus2`. `SYNTHETIC_TRAFFIC_SECRET` and `TRUSTED_CALLER_SECRET` are the same case for the Gateway's
  two rate-limiter keys.
- Whether the AI-scoring token-ceiling alert is **enabled** in a given environment is not
  determinable from the template: the rule is always provisioned, with `enabled: hasAiApiKey`,
  and `hasAiApiKey` is derived from the `ANTHROPIC_API_KEY`
  GitHub secret, which reaches the parameters file as `aiApiKey` only when it is non-empty.
  An environment without that secret deploys the scoring feature
  inert and the rule disabled.
- Whether Defender for Storage, and on-upload malware scanning in particular, is in effect on the
  storage account is not determinable from source either: the template declares it off by default,
  and on-upload scanning additionally depends on the
  subscription-level `DefenderForStorageV2` plan, which the template does not provision. Only the
  account's live `defenderForStorageSettings` resource and the
  subscription's Defender plans show the state.
- The `azure/arm-deploy` action's `deploymentMode` is not set explicitly in `deploy.yml`, for the
  foundation or the main deployment. The `main.bicep` comments state that deployments are
  Incremental, so the mode rests on the action's default, which the workflow file does not show.
- Why the `/health/ready` readiness probes carry `timeoutSeconds: 6` rather than 3
  is not stated in the template: no comment
  sits on the value, and the probe comment on Identity explains the
  paths and the 30-second period only. What the template does show is that the longer timeout sits on
  exactly the five `/health/ready` probes (the four services and the UI), while every `/alive` probe,
  the Gateway's readiness included, keeps 3 seconds.
