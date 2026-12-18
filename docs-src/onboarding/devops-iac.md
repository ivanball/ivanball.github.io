# Infrastructure as Code, ADC Azure Deployment

This chapter teaches the Azure Infrastructure-as-Code layer for the MMCA.ADC application: what
resources are provisioned, why they are shaped the way they are, how secrets reach running
containers without ever being stored in source control, and how the whole deployment model hangs
together as a repeatable, incremental, credential-free pipeline. By the end you will understand
every resource in the Azure resource group, the two-file Bicep split that separates long-lived
from short-lived infrastructure, the UAMI/OIDC credential model, the Key Vault reference model for
runtime secrets ([ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)),
the alerts-as-data model
([ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html)), the
database-per-service wiring, and the FinOps guardrails that protect against a runaway
conference-day scale-up. The CI/CD workflow that _invokes_ this Bicep, `deploy.yml`, is covered in
the CI/CD chapter (`devops-cicd.md`); cross-references below mark exactly where each phase of that
workflow touches these files. The alert-to-runbook build gate that ADR-062 also decides is a
fitness function and lives in [group 29](group-29-testing-infrastructure.md#observabilityconventiontestsbase).

Everything cited here is **MMCA.ADC**. MMCA.Store has files of the same names (`infra/main.bicep`,
`infra/foundation.bicep`, `deploy.yml`) describing a different topology; where a
decision is shared, this chapter says so explicitly rather than letting the citation imply it.

---

## How the pieces fit together

Before diving into individual files, here is the end-to-end picture:

```
GitHub Actions (deploy.yml)
  │
  ├─ Phase 1 ─ job `foundation` ─ azure/arm-deploy → infra/foundation.bicep
  │               (ACR + its daily three-step image-purge task + Log Analytics,
  │                long-lived, rarely changes)
  │               outputs: acrName, acrLoginServer, logAnalyticsName
  │
  ├─ Phase 2 ─ job `build-images` ─ 6-leg matrix, docker build & push
  │               (sha-tagged + :latest, registry-backed buildx cache)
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
                  orphaned, continue-on-error (deploy.yml:2495-2515)
```

Phases 1 and 2 are their own jobs (`deploy.yml:1461`, `deploy.yml:1522`) rather than steps inside
`deploy`, so they overlap the ~20-minute chromium `e2e-gate` instead of sitting on the critical
path (`deploy.yml:1456-1460`, `:1502-1509`). Nothing is rolled out there: `build-images` only pushes
tags, and the `deploy` job (`deploy.yml:1726`) still waits on every gate before `main.bicep`
points a container app at any of them. That gate list (`deploy.yml:1729`) is `supply-chain`,
`cost-guard`, the `freshness` job with its **four** steps (`dr-freshness`, `load-freshness`,
`cross-service-freshness` and `cross-browser-freshness`), `foundation`, `build-images`, and two
conditional gates: the chromium `e2e-gate` on a UI diff and `ai-eval-gate` on a scoring-code diff
(`deploy.yml:1737-1740`). There is no separate test gate on the push: the PR's `build-and-test` is the
test gate, because branch protection enforces admins and requires an up-to-date branch, so the PR run
covers the exact tree that merges (`deploy.yml:1730-1732`). `cross-browser-freshness` asserts a recent
successful firefox **and** webkit leg on `e2e.yml`, so cross-engine coverage is enforced without putting
either engine back on the per-deploy critical path, and `ai-eval-gate` runs the AI session scorer's paid
live judge only when the diff touches the scoring code (`deploy.yml:757-763`), while its golden-replay
and prompt-contract tiers run in every PR. Both live in `deploy.yml` and belong to the CI/CD chapter;
they matter here because the feature `ai-eval-gate` guards is the same one the token-ceiling alert in
`main.bicep` bounds at runtime (see below).

The **shared resource group** is `acc-rg` in the QiMata Sponsorship subscription (East US 2), read
from the `AZURE_RESOURCE_GROUP` repository variable (`deploy.yml:39`) and named in the SQL-region
comment (`deploy.yml:1912-1915`). Both Bicep files target `resourceGroup` scope (`main.bicep:1`,
`foundation.bicep:1`) and are applied with **Incremental** deployment mode, Azure adds and updates
declared resources but never deletes absent ones. Incremental mode is also why removing a resource
from a template is only half of a decommission: the legacy `AtlDevCon` database left `main.bicep`
on 2026-09-02 and an operator still had to drop it by hand afterwards (`main.bicep:1541-1547`), and it
is why the Notification Hubs namespace can be referenced as an existing resource rather than
declared (see the Notification Hub section below).

[Rubric §17, DevOps & Deployment] assesses whether infrastructure is code-managed, idempotent,
and repeatable. The two-file split, Incremental mode, and the CI-driven invocation sequence across
the `foundation`, `build-images` and `deploy` jobs embody all three: every production change flows
through the same Bicep pipeline, every re-run is safe, and nothing requires clicking in the Azure
portal.

---

## `infra/foundation.bicep`, long-lived shared infrastructure

**File:** `MMCA.ADC/infra/foundation.bicep`

Foundation is deployed first (CI/CD chapter: `deploy.yml:1461-1500`) on every run. It provisions
three resources: the Azure Container Registry, a scheduled purge task on that registry, and the Log
Analytics workspace. The registry and the workspace are what _everything else_ depends on but that
almost never change: the registry stores images that live across many deploys, and the workspace
accumulates days of telemetry that must persist across re-runs of `main.bicep`. The third is a
maintenance job rather than a dependency, and it lives here because it is a child of the registry
it prunes.

### Parameters (`foundation.bicep:3-15`)

| Parameter | Type | Default | Purpose |
|---|---|---|---|
| `environmentName` | `string` | required | Suffix for resource names (`adc-${environmentName}-…`) |
| `location` | `string` | RG location | Primary Azure region |
| `dailyQuotaGb` | `int` | `5` (`@minValue(1)`, `@maxValue(50)`) | Daily Log Analytics ingestion ceiling, the runaway-cost guard on the workspace below |

The `resourceToken` variable (`foundation.bicep:17`) is a stable hash derived from
`uniqueString(resourceGroup().id, environmentName)`. All generated resource names incorporate it,
ensuring uniqueness within the subscription while remaining deterministic across re-runs. That
determinism is also why the `foundation` job has to promote its outputs to job outputs
(`deploy.yml:1479-1481`): `acrName` cannot be recomputed outside Bicep. The same `commonTags` set
used in `main.bicep` is applied here too (`foundation.bicep:22-28`), so cost attribution covers the
foundation resources as well as the application ones.

### Log Analytics Workspace (`foundation.bicep:33-57`)

```
name: '${prefix}-logs-${resourceToken}'
sku:  PerGB2018
retentionInDays: 30
workspaceCapping: { dailyQuotaGb: dailyQuotaGb }   // parameter, default 5
```

PerGB2018 is the pay-as-you-go tier. The 30-day minimum is Azure's floor for this SKU, shorter
retention is rejected (and the memory note `reference_log_analytics_sku_limits.md` records this
hard constraint). All six container apps ship their logs here via the Container Apps environment's
`appLogsConfiguration` (`main.bicep:2244`), and `main.bicep`'s Application Insights component
uses it as its workspace backing store, meaning traces and metrics land in the same workspace. The
same destination is also what makes the platform's own `ContainerAppSystemLogs_CL` table queryable,
which the revision-activation alert below depends on (`main.bicep:721-723`).

`workspaceCapping.dailyQuotaGb` (`foundation.bicep:53-55`) is the workspace's ingestion ceiling, and
it is the one number in this file that is dangerous in **both** directions. It used to be a
hard-coded `1`, a pure FinOps circuit breaker against a runaway telemetry storm. On 2026-09-07 it
became a parameter defaulting to **5** (`foundation.bicep:12-15`), and the comment explains the
reversal (`foundation.bicep:42-52`): reaching the cap does not throttle, it **stops** ingestion for
the remainder of the UTC day, and every scheduled query rule in `main.bicep` (failed requests,
dependency failures, outbox dead-letter, revision activation, and failed SQL sign-ins when that
alert is enabled) then evaluates empty data while the incident that filled the workspace runs unlogged. A ceiling sitting only about
2.5x above the roughly 0.4 GB/day baseline was therefore an attack surface rather than a guard: an
error loop or an outbox failure storm is enough to cross it. Azure exempts only its own fixed
security-table list from a workspace cap, so there is no per-table carve-out to reach for; the
ceiling itself is the only lever. The new default is about 10x the expected total, which now also
carries the platform audit streams added in the same pass (Key Vault `AuditEvent`, storage blob
read/write/delete, Service Bus operational, ACR, SQL security audit: roughly 0.1 to 0.3 GB/day more
at conference scale), so a conference-day spike cannot trip it while a genuine loop still hits a
ceiling. `dailyQuotaGb: -1` removes the cap entirely, and **the cap being reached now pages on its
own**, from the cap-exempt `_LogOperation` table (`main.bicep:869-920`, described below).

[Rubric §13, Observability & Operability] assesses whether the system exposes structured logs,
distributed traces, and metrics in a queryable store. The single workspace is the convergence
point: container-app stdout/stderr, platform system logs, ASP.NET Core structured logs, and
OpenTelemetry traces all land in the same Log Analytics table set, queryable with Kusto.

### Azure Container Registry (`foundation.bicep:62-74`)

```
sku: Basic
adminUserEnabled: false   // #11/#17, managed-identity pull only
```

The `adminUserEnabled: false` setting (`foundation.bicep:72`) is the central credential-hardening
decision for image pull. Without it, every container app would need a stored registry admin
password. With it disabled, images are pulled exclusively via the shared UAMI's `AcrPull` role
assignment (bootstrapped out-of-band, see the UAMI section below). The deploy push likewise uses
the GitHub deploy identity's `AcrPush` role, not the admin credential (`foundation.bicep:70-71`).

[Rubric §11, Security] assesses elimination of long-lived credentials. Disabling the admin user
removes the one static credential that would otherwise be needed for every pull, a concrete,
verifiable hardening choice recorded directly in the Bicep.

### ACR audit logging (`foundation.bicep:87-103`)

A diagnostic setting named `audit-to-log-analytics` is attached to the registry and forwards two
event categories to the foundation workspace: `ContainerRegistryLoginEvents` (authentication
outcomes) and `ContainerRegistryRepositoryEvents` (push, pull, delete, purge). It was added on
2026-09-07 with the rest of the audit pass, and the comment states the gap it closes
(`foundation.bicep:79-86`): the registry is what the six production images are pulled from, so a
principal holding `AcrPush` can replace a deployed image, and before this setting existed that
replacement left no record anywhere. `AllMetrics` is deliberately **not** enabled: platform metrics
carry no security signal and would be pure ingestion cost against the daily cap above. The expected
volume is single-digit MB/day (a handful of deploys plus the one daily purge task), which is the
sizing argument that lets the setting exist without moving the cap.

[Rubric §11, Security] assesses whether privileged actions leave an attributable trail. This is the
supply-chain end of that: the artifact store that feeds production now records who authenticated to
it and which repository mutations ran, in the same workspace the application telemetry lands in, so
an image-substitution incident is scopeable after the fact rather than invisible.

### ACR scheduled purge task (`foundation.bicep:105-178`)

The registry has no garbage collection of its own at Basic tier: the retention policy feature is
Premium-only (`foundation.bicep:108`). Every deploy pushes a `sha` tag plus `:latest` for six images
along with buildx cache layers, and nothing deletes any of them, so the ACR Data Stored meter only
ratchets upward. The comment records the measured shape of that ratchet: $0.49/day climbing to
$0.69/day within nine days in 2026-08 (`foundation.bicep:109-111`).

The answer is an ACR task rather than a workflow step, and it runs **three** purge commands
(`foundation.bicep:139-151`):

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

`acrPurgeTask` (`foundation.bicep:153-178`) is a `Microsoft.ContainerRegistry/registries/tasks`
child of the registry, `status: 'Enabled'`, running the YAML above as a base64 `EncodedTask`
(`foundation.bicep:165-168`) on a Linux/amd64 agent with a 3600-second timeout. Its single
`timerTriggers` entry, `daily-0500-utc`, carries the cron expression `0 5 * * *`
(`foundation.bicep:169-176`), so the whole task fires once a day at 05:00 UTC.

The first command carries the image-tag retention policy (`foundation.bicep:142`). Its filter names
only the six image repositories (all `mmca-adc-*`), so it never touches `buildcache`, and three flags
set the window:

| Flag | Effect | Why |
|---|---|---|
| `--untagged` | deletes manifests with no tag at all | superseded `:latest` targets, pure waste the moment they are orphaned |
| `--ago 3d` | deletes tags not updated in 3 days | three days of deployed history is the retention window |
| `--keep 3` | of the tags already past `--ago`, keeps the 3 most recently updated per repository (`--keep` counts only stale tags, `foundation.bicep:130-131`) | rollback only ever reaches the previous revision, so three kept tags cover it even for a repository nobody has deployed to in a week |

The window is that tight for a reason the template states as a measurement
(`foundation.bicep:113-115`): a wider 30-day / keep-10 window let the registry grow to about 300 GiB
against the 10 GiB the Basic tier includes (measured 2026-08-22), and every GiB above the included
allowance is billed as storage overage.

**The other two steps exist because the build cache needs rules of its own.** The `build-images`
matrix exports `cache-to=type=registry,...,mode=max` into a `buildcache` repository, one tag per
image per framework line (`buildcache:<image>-<net>`, where `<net>` is the run's `MMCA_NET`,
`deploy.yml:1620-1621`), each refreshed on every deploy of that image, plus a large tree of
**untagged** layer manifests behind those tags. A tag refreshed on every deploy is never three days
old, so a tag-age rule aged nothing out and the untagged manifests it orphaned were never swept: they reached about 111 GB,
carrying registry storage to 74 GB against the 10 GiB included allowance, $16.23/month of overage
measured 2026-09-02. Hence the flags on the third line (`foundation.bicep:148`): `--keep 10` spares
the ten most recently written of the cache tags past the one-hour mark, more than the six one
framework line uses, and `--ago 1h --untagged` is the part that reclaims space, because a manifest
the current deploy's cache push has already orphaned is garbage the moment it is written. The second
line (`foundation.bicep:145`) is the only rule that retires a cache tag outright: one not written for
30 days (a retired or renamed image, a framework line long since left) goes, and nothing a regular
deploy reads ever reaches that age. It runs before the untagged sweep so the manifests it orphans
are reclaimed in the same run (`foundation.bicep:129-138`). MMCA.Store's registry carries the same
three rules in the same order, with `mmca-.*:.*` as its first filter
(`MMCA.Store/infra/foundation.bicep:144-156`).

The same purge runs a second time, from `deploy.yml` itself, as the last step of the `deploy` job
(`deploy.yml:2512-2515`): `az acr run` with the same command as the third line, `continue-on-error:
true`. The daily task is the floor; running it again minutes after the deploy that created the
garbage is what keeps a Basic-tier registry under its included storage instead of paying a day's
worth of overage. It is deliberately positioned **after** the rollout and the smoke gate and cannot
fail the run, because housekeeping must never block a deploy that has already shipped
(`deploy.yml:2502-2505`).

Two things make the scheduled version credential-free, which is why it is a task and not another
OIDC job. `acr` in the step command is the registry's built-in task alias for
`mcr.microsoft.com/acr/acr-cli`, and a scheduled task authenticates to its own home registry
automatically, so no credential is configured anywhere in the resource
(`foundation.bicep:116-117`).

[Rubric §31, Cost Efficiency / FinOps] assesses whether infrastructure cost is actively monitored,
bounded, and governed. This is the storage end of that: the purge task bounds a monotonically
growing meter that no alert would have caught (registry storage never fails, it just costs more
every day), and it does so declaratively, in the same template that created the registry, with the
retention window expressed as reviewable flags rather than as a habit somebody has to remember. The
`buildcache` steps are the same lesson learned twice: a retention rule written for image tags left
the largest consumer of the meter, untagged cache layers, entirely unswept, and could not be trusted
with the cache tags themselves.

### Outputs (`foundation.bicep:183-185`)

`acrName`, `acrLoginServer`, and `logAnalyticsName` are the three values threaded from Phase 1
into Phase 2 (docker push target) and then into Phase 3 (`main.bicep` parameters). Because Phases 1
to 3 are separate jobs, they cross the job boundary as job outputs (`deploy.yml:1478-1481`) and
are read as `needs.foundation.outputs.*`: see `deploy.yml:1572-1573`
(`az acr login --name "$ACR_NAME"`), `deploy.yml:1603-1604` (the two
image tags), `deploy.yml:1861-1863` (the `acrName`/`logAnalyticsName` parameter assembly), and
`deploy.yml:2509` (the post-deploy cache purge).

---

## Deployment parameters, assembled at deploy time, not committed

There is **no `infra/main.parameters.json` file** in the repository, the tracked `infra/` directory
holds only `foundation.bicep`, `main.bicep`, `DISASTER-RECOVERY.md`, `OPERATIONS.md`,
`SQL-MANAGED-IDENTITY.md`, and `workbooks/adc-slo-workbook.json`, and there is no `azure.yaml` at
the repository root either: nothing applies these templates except `deploy.yml`, through
`azure/arm-deploy`, never the Azure Developer CLI.
A local `bicep build` also drops `infra/main.json` beside them, which is why `/infra/*.json` is
gitignored (`.gitignore:9`): the compiled ARM template is a build artifact, never a source of
truth. The parameters fed to `main.bicep` are built **from scratch at deploy time** by `deploy.yml`'s
"Build deployment parameters file" step (`deploy.yml:1803-2174`), which writes
`/tmp/deploy-params.json` with `jq`.

How it works:

- **Three fail-fast pre-checks run before any `jq` call**, all for the same reason: catch a missing
  repository setting with an actionable error rather than letting Bicep validation report it as a
  parameter-binding failure minutes later. The first fails when the `ALERT_EMAIL` repository
  variable is empty (`deploy.yml:1868-1871`), because `alertEmailAddress` is a **required**
  `main.bicep` parameter with no default (`main.bicep:154`), and an alert rule wired to no
  notification channel is a silent failure. The second fails when either RSA key secret is empty
  (`deploy.yml:1873-1879`): `rsaPrivateKeyPem` and `rsaPublicKeyPem` are also required parameters
  with no default (`main.bicep:58-62`) because Identity signs RS256 and publishes JWKS, and there
  is no other signing path. The third fails when the `GRPC_SERVICE_TOKEN_SIGNING_KEY` secret is
  empty (`deploy.yml:1881-1889`): `grpcServiceTokenSigningKey` is required with no default
  (`main.bicep:74`), and the step appends it at `deploy.yml:1965`.
- A base `jq -n` invocation (`deploy.yml:1919-1947`) emits the always-present parameters,
  `environmentName`, `sqlLocation`, `acrName`, `logAnalyticsName`, `sqlAdminPassword`, and the six
  `*Image` URLs, into the ARM `deploymentParameters` JSON shape. `acrName` and `logAnalyticsName`
  are the Phase 1 foundation outputs; the image URLs are digest-pinned ACR references
  (`<registry>/<image>@sha256:...`), never the mutable `sha` tag (see the next bullet);
  `sqlAdminPassword` comes from the `SQL_ADMIN_PASSWORD` GitHub secret. `sqlLocation` comes from
  the literal `SQL_LOCATION="westus2"` in the step (`deploy.yml:1916`), not from a repository
  variable, because the sponsor subscription blocks `Microsoft.Sql` in the RG's region. The two RSA keys are appended immediately after, unconditionally
  (`deploy.yml:1951-1954`), because they are required. The outgoing key of a JWKS rotation is the
  optional exception: the `JWT_RSA_PREVIOUS_PUBLIC_KEY_PEM` secret (`deploy.yml:1811`) becomes
  `rsaPreviousPublicKeyPem` only when it is set (`deploy.yml:1959-1962`), and unset leaves the
  template's empty default, which publishes the current key only.
- **Images are deployed by digest** (N-ADC-pipeline-12). Each `build-images` matrix leg resolves the
  digest it produced, from `build-push-action`'s output on a built leg or from
  `az acr repository show` on a re-tagged leg, refuses anything that is not a `sha256:` digest, and
  uploads it as a one-line `image-digest-<image>` artifact kept for one day
  (`deploy.yml:1666-1697`); matrix legs cannot publish per-leg job outputs reliably, hence the
  artifact. This job downloads the six files (`deploy.yml:1793-1798`) and the `image_ref` helper
  turns each into `<registry>/<image>@<digest>`, failing the step before anything rolls when a digest
  is missing or malformed (`deploy.yml:1895-1909`). The reason is that the `sha` tag is mutable:
  anyone holding AcrPush could re-point it between the build and the rollout, and Container Apps
  would pull whatever it names. Because the Trivy scan addresses the same digest
  (`deploy.yml:1720`), the scanned image is the deployed image.
- Optional parameters (GitHub OAuth, Google OAuth, the four Sign in with Apple pieces, the
  AI provider key, the five SMTP settings, the synthetic-traffic bypass key, the alert email, and the
  three staged managed-identity SQL inputs) are conditionally appended with further `jq --arg`
  calls (`deploy.yml:1969-2154`) **only when their env var is non-empty**. The AI key is the one
  whose names differ at each hop: the GitHub secret is still `ANTHROPIC_API_KEY` because the
  credential is an Anthropic one, the step maps it to the provider-neutral `AI_API_KEY` variable
  (`deploy.yml:1824-1825`), and that variable feeds the `aiApiKey` Bicep parameter
  (`deploy.yml:2007-2009`). `jq --arg` JSON-escapes
  multi-line values correctly, critical for the Apple `.p8` PEM, which contains newlines. Anything
  not appended falls back to the `@secure()` parameter's empty-string default in `main.bicep`,
  which the template's feature flags (`hasAiApiKey`, `hasAppleOAuth` and the rest) read to disable the
  corresponding feature.
- `useManagedIdentitySql` is a boolean: it is appended as a literal JSON `true` only when the
  `USE_MANAGED_IDENTITY_SQL` repository variable is exactly `"true"` (`deploy.yml:2070-2073`), keeping
  the Bicep parameter typed. The default-off switches follow the same rule:
  `STORAGE_ALLOW_SHARED_KEY_ACCESS` and `ENABLE_SECURITY_SIGNAL_ALERTS` append a literal `true` only
  when exactly `"true"` (`deploy.yml:2113`, `:2135`), `ENABLE_SECURITY_LOG_ARCHIVE` does the same
  for `enableSecurityLogArchive` (`deploy.yml:1858`, `:2143-2146`), and a non-empty
  `DATA_PROTECTION_KEY_VAULT_KEY_URI` becomes `dataProtectionKeyVaultKeyUri`
  (`deploy.yml:2153-2154`). The two transport-encryption switches run the other way round:
  `ACA_PEER_ENCRYPTION_DISABLED` exactly `"true"` writes `peerTrafficEncryptionEnabled: false`, the
  rollback for a default-on setting, and `ACA_PEER_MTLS_ENABLED` exactly `"true"` writes
  `peerMtlsEnabled: true` (`deploy.yml:1850`, `:1852`, `:2121-2126`). `enableDefenderForSql` has no mapping, so a pipeline deploy always writes
  its `false` default.
- `conferenceMode` is a boolean too, and it is switched by a date rather than a flag
  (`deploy.yml:2158-2173`): when the `CONFERENCE_MODE_UNTIL` repository variable (`yyyy-MM-dd`) is
  set and today's UTC date is on or before it, `jq` writes `conferenceMode: true` into the parameters
  file. The step runs on every deploy, so a push to `main` inside the window keeps the surge and the
  first deploy after it reverts it, and a malformed date fails the deploy rather than silently
  deploying the baseline.
- The origin-signing key never enters the parameters file. A separate step, "Ensure the
  origin-signing key exists" (`deploy.yml:2188`), reads the secret name from the compiled template,
  requires exactly one `adckv*` vault in the resource group (`deploy.yml:2198-2199`), and reuses the
  secret when `az keyvault secret show` finds it (`deploy.yml:2205-2206`). Only a `SecretNotFound`
  answer lets it write 48 random bytes; any other error fails the step (`deploy.yml:2209`). A key
  generated on every deploy would rotate it and fail every message still in flight
  (`main.bicep:2592-2595`).
- One more step runs between the parameters and the template deployment, and it checks a pair no
  compiler can: the "JWKS rotation guard" (`deploy.yml:2220-2267`). The two key ids are template
  literals (`jwksKeyId` and `previousJwksKeyId`, `main.bicep:70`, `:210`) while the previous key is a
  secret. When that secret is set and the deploy changes the current kid, `previousJwksKeyId` must
  equal the kid the live JWKS publishes first, or the outgoing key would be published under a stale
  kid and every live token would stop validating. The guard passes when no previous key is set, and
  only warns when the live JWKS cannot be read, so an outage hotfix can still deploy.

[Rubric §11, Security] is directly served: there is no checked-in parameters file to leak secrets from at
all; the actual secret values flow from GitHub Actions secrets (encrypted at rest, masked in logs, visible
only to the `production` deploy environment) into the ephemeral `jq`-assembled `/tmp/deploy-params.json`
that exists only for the duration of the workflow run.

---

## `infra/main.bicep`, the full application infrastructure

**File:** `MMCA.ADC/infra/main.bicep`

`main.bicep` declares every application-layer Azure resource: Application Insights, six SLO
scheduled query rules (`sloAlertSpecs`, `main.bicep:473-572`, one of them the AI-scoring token
ceiling) and their action group, three operational scheduled query rules, a log-ingestion-cap rule,
a failed-SQL-sign-in rule behind a default-off flag (`main.bicep:1118`), a Gateway availability web
test and its severity-1 alert, a saved SLO workbook (`main.bicep:1338-1350`), the monthly cost
budget, SQL Server with the four per-service databases and its Defender for SQL policy (declared
`Disabled` by default, `main.bicep:1529`), Service Bus, references to the
manually provisioned Notification Hub, the blob storage account with its two declared containers
(public avatars and the private DataProtection key ring), an Azure Managed Redis instance, the
Container Apps environment, twenty-one Key Vault secrets, and all six container apps. All billable
resources receive the same tag set (`main.bicep:253-264`) so Azure Cost Analysis can attribute
spend by application and environment, and the six container apps and four databases add a
`service` tag on top of it (`main.bicep:255-257`) so the same report splits by service.

### Parameters (`main.bicep:1-199`)

Parameters divide into the categories below:

**Infrastructure coordinates** (supplied from Phase 1 foundation outputs):
- `acrName`, `logAnalyticsName` (`main.bicep:17,20`), links back to foundation resources.
- `environmentName`, `location`, `sqlLocation`, `sqlLocation` is separate because the QiMata
  Sponsorship subscription blocks `Microsoft.Sql` in East US 2 (the RG location) but permits it in
  West US 2 (`main.bicep:12-14`). Container Apps stay in the RG region; only SQL lands in West US 2.
- `sqlAdminLogin` (`main.bicep:23`), the SQL server administrator login name, carries a default; the
  login cannot change after the server is created (`main.bicep:1396`).

**Secure parameters** (marked `@secure()`, ARM masks them in deployment logs and does not store
them in deployment history):
- `sqlAdminPassword` (`main.bicep:27`), SQL Server admin password.
- `rsaPrivateKeyPem`, `rsaPublicKeyPem` (`main.bicep:58,62`), PEM-encoded RSA key pair for RS256
  JWT signing and JWKS publishing. Both are declared **REQUIRED**, with no default: RS256 is the
  only signing algorithm the deployment supports, so there is no HS256 fallback key parameter at
  all any more.
- `githubOAuthClientSecret` (`main.bicep:81`), `googleOAuthClientSecret` (`main.bicep:88`),
  `appleOAuthPrivateKeyPem` (`main.bicep:101`), `aiApiKey` (`main.bicep:105`),
  `smtpPassword` (`main.bicep:121`), optional integration secrets. `aiApiKey` is provider-neutral:
  it holds the key for whichever provider `Ai:Provider` names (Anthropic today), and its
  description records why the Key Vault secret it lands in keeps the `anthropic-api-key` name
  (`main.bicep:104`): the credential itself is an Anthropic one, and renaming a live secret buys
  nothing.
- `syntheticTrafficSecret` (`main.bicep:128`), the shared key that lets the monthly k6 capacity
  proof bypass the gateway edge rate limiter
  ([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)
  amendment). Left empty the bypass is entirely off, which is the safe default: it exists so a
  synthetic run measures backend capacity rather than the per-IP window.
- `grpcServiceTokenSigningKey` (`main.bicep:74`), **required** with no default, the key that signs
  the service tokens on the internal gRPC calls (`deploy.yml:1881-1889` names the edges that need
  it). It lands in the `Grpc--ServiceToken--SigningKey` vault secret (`main.bicep:2582-2584`).
- `rsaPreviousPublicKeyPem` (`main.bicep:66`), default empty, is the outgoing key's public half
  during a JWKS signing-key rotation; its partner `jwksKeyId` (`main.bicep:70`, not secure,
  `@maxLength(64)`, default `'mmca-adc-2026-12'`) is the kid the current key is published and signed
  under. Change both in the same deploy, so tokens carrying the old kid keep validating (the Identity
  section below shows the wiring).
- `trustedCallerSecret` (`main.bicep:132`), default empty, stored as the `kvTrustedCallerSecret`
  vault secret (`main.bicep:2636`).

**Image references** (one per deployable, passed as digest-pinned ACR URLs, e.g.
`acrLoginServer/mmca-adc-gateway@sha256:<digest>`, by the deploy-by-digest step described above):
- `gatewayImage`, `uiImage`, `conferenceImage`, `identityImage`, `engagementImage`,
  `notificationImage` (`main.bicep:135-150`).

**Staged-hardening and feature switches**:
- `sqlAadAdminLogin`, `sqlAadAdminObjectId` (`main.bicep:30,33`), default empty, provision the
  additive Entra admin on the SQL server.
- `useManagedIdentitySql` (`main.bicep:36`), default `false`, swaps the app-to-database auth segment
  (see [ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html) below).
- `deployNotificationHub` and `nativePushEnabled` (`main.bicep:160,149`) both default **true**.
  Read the description carefully before assuming that means the template creates the hub: it does
  not. `deployNotificationHub` gates only the **wiring** (the Key Vault connection-string secret
  and the Notification app's secret/env refs), because the namespace, hub and auth rule are
  declared `existing` and provisioned by runbook (see the Notification Hub section).
- `usePerAppIdentities`, `sqlEntraOnlyAuthentication`, `useEntraRedis` and `disableRedisAccessKeys`
  (`main.bicep:39`, `:42`, `:45`, `:48`), all default `false`, are the staged identity switches: one
  managed identity per app instead of the shared one (see the UAMI section), Entra-only SQL sign-in
  (see the SQL section), and Entra sign-in to Redis with its access keys turned off.
- `storageAllowSharedKeyAccess` (`main.bicep:166`), default `false`, keeps account-key and SAS access
  off on the blob storage account, and `dataProtectionKeyVaultKeyUri` (`main.bicep:175`), default
  empty, switches on at-rest encryption of the DataProtection key ring (both described in the storage
  and Key Vault sections). The template declares no role assignment and no switch for one: the deploy
  identity deliberately lacks `Microsoft.Authorization/roleAssignments/write`.
- `conferenceMode` (`main.bicep:198-199`), default `false`, is the one switch no operator sets by
  hand. Its description says so (`main.bicep:198`): `deploy.yml` turns it on from the
  `CONFERENCE_MODE_UNTIL` repository variable on every deploy inside the window, a push to `main`
  included, the first deploy after the window turns it off again, and `cost-guard.yml` reads the
  same variable. What it changes is described under Computed variables below.

**FinOps and alerting controls**:
- `enableBudget` (`main.bicep:190`), `monthlyBudgetAmount` (`main.bicep:193`),
  `budgetStartDate` (`main.bicep:196`), govern the cost budget resource (see below).
- `aiScoringTokenCeiling` (`main.bicep:108`), an `int` defaulting to `2000000`, is the only
  parameter that bounds a **third-party** meter rather than an Azure one: it is the AI provider's
  input-plus-output token envelope of one full AI scoring pass over a conference's submissions,
  times a safety factor, and it is the threshold of the conditional alert described below. Its
  description states the non-obvious part (`main.bicep:107-108`): the number is a **per-window** ceiling
  over any rolling two days, not a monthly one, because two days is the longest range a scheduled
  query rule will evaluate.
- `alertEmailAddress` (`main.bicep:154`) is **required**: it carries `@minLength(3)` and no default, so a template that would provision alerts notifying nobody fails to deploy.
  It is the receiver on both the action group and the budget notifications.
- `enableSecuritySignalAlerts` (`main.bicep:178`) and `enableDefenderForSql` (`main.bicep:187`) both
  default `false`: the first provisions three security-signal rules (failed SQL sign-ins, Key Vault
  secret reads and registry pushes by an unexpected principal), the second sets the server's
  Defender for SQL policy to `Enabled`, a paid plan (described in the SQL and security-signal
  sections). `deployIdentityName` (`main.bicep:181`) names the GitHub deploy identity the registry
  rule expects.
- `enableSecurityLogArchive` (`main.bicep:184`) also defaults `false`, for a different reason: it
  raises a security audit table to 365 days of total retention, and a table update Azure refuses
  fails the WHOLE deployment, so the pipeline passes `true` only when the
  `ENABLE_SECURITY_LOG_ARCHIVE` repository variable says so (see the security audit log archive
  section below).
- `peerTrafficEncryptionEnabled` (`main.bicep:169`) defaults `true` and `peerMtlsEnabled`
  (`main.bicep:172`) defaults `false`. The first has the platform TLS-encrypt every call between apps
  in the environment, the h2c gRPC calls included, while apps keep dialing peers by app name; the
  description records that Microsoft Learn documents enabling it on an existing environment as an
  update, not a re-creation (`main.bicep:168`). mTLS stays off because Learn does not say whether
  turning it on in place is an update, so it is switched on in a deploy of its own after encryption
  has run in production (`main.bicep:171`). Both are used in the Container Apps environment section.

### Computed variables (`main.bicep:201-296`)

Six boolean flags gate optional blocks throughout the template:
- `hasAiApiKey` (`main.bicep:204`), gates the AI provider key's secret reference and its
  `Ai__ApiKey` env var on Conference, and is the `enabled` value of the AI token-ceiling alert.
- `hasSmtpPassword` (`main.bicep:211`), gates the SMTP password `secretRef` on Identity and
  Notification.
- `hasSyntheticTrafficSecret` (`main.bicep:212`), gates the Gateway's only secret and the
  rate-limiter bypass env var.
- `hasGitHubOAuth`, `hasGoogleOAuth`, `hasAppleOAuth` (`main.bicep:215-217`), each requires
  **every** piece of its provider's configuration to be present, so a half-configured provider is
  never wired: Apple needs all four (services id, team id, key id, private key PEM).
- `hasAnyOAuth` (`main.bicep:220`) is the provider-independent one: `OAuth__UIBaseUrl` is the
  post-login redirect target, so it must be injected whenever _any_ external provider is on rather
  than behind one of them.

There is no `useRs256` flag any more. RS256 is unconditional because the RSA parameters are
required, which is why Identity's `Jwt__SigningAlgorithm` is a literal `'RS256'`
(`main.bicep:2778`) rather than a ternary.

**Conference-day sizing is computed, not parameterized per app** (`main.bicep:222-251`). Five
variables turn the single `conferenceMode` boolean into every capacity number the template varies:

- `conferenceScaledResources` (`main.bicep:234`): 0.5 vCPU / 1 Gi in conference mode, the 0.25 vCPU /
  0.5 Gi baseline otherwise. Conference, Engagement, the Gateway and the UI use it.
- `conferenceIdentityResources` (`main.bicep:239`): 1.0 vCPU / 2 Gi in conference mode. The comment
  gives the reason (`main.bicep:235-238`): every sign-in is one PBKDF2-HMAC-SHA512 hash (210,000
  iterations for a new hash; a legacy 600,000-iteration hash still verifies and is rehashed), and the
  2026-10-03 rehearsal, run when every hash took 600,000, pinned all four Identity replicas at a 0.5 vCPU limit at
  about five sign-ins a second.
- `conferenceFrontDoorMinReplicas` (`main.bicep:244`): 2 in conference mode, else 1. Only the two
  database-free front-door apps (Gateway and UI) take it; the three database-owning services stay at
  a minimum of one replica for cost alone (`main.bicep:240-243`).
- `conferenceScaledMaxReplicas` (`main.bicep:245`): 4 in conference mode, else 2.
- `conferenceScaledDatabaseNames` (`main.bicep:246-251`): all four service databases, which move from
  Basic to S2 (see the SQL section).

The comment block above them (`main.bicep:222-233`) records the sizing evidence: the 2026 conference
peaked at about 67 concurrent users, the 2026-10-02 capacity review sized for about 400, and the
2026-10-03 rehearsal (400 attendees, passed) is why Engagement and the Gateway joined the scaled set.
The Notification **app** is deliberately left out, because its hub sat at 0.03 cores; its database is
in the list, because the rehearsals never loaded it and its 400-user size is unproven. Keeping the surge in the
template rather than in a portal change is what lets `cost-guard.yml` tell an intended surge from
drift (see the Cost budget section).

Per-service SQL connection strings (`main.bicep:281-284`) are composed from a shared base: the SQL
server FQDN plus one of two auth segments selected by `useManagedIdentitySql` (`main.bicep:270-276`).
Each is a distinct string pointing at its own database (`ADC_Identity`, `ADC_Conference`,
`ADC_Engagement`, `ADC_Notification`), making the database-per-service boundary explicit in the value
that goes into Key Vault.

The four Service Bus connection strings (`main.bicep:293-296`) are resolved via `listKeys()`, each
against its own service's SAS authorization rule (not `RootManageSharedAccessKey`), so a future
migration to managed identity can revoke them without touching the namespace root and there is no
namespace-wide shared credential (`main.bicep:286-291`, SEC-ADC-26). The Redis
connection string (`main.bicep:2225-2227`) is assembled the same way, from the instance hostname plus a
`listKeys()` primary key.

### Application Insights (`main.bicep:312-329`)

A workspace-based App Insights component backed by the foundation Log Analytics workspace
(`main.bicep:318-328`):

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
Every container app receives `APPLICATIONINSIGHTS_CONNECTION_STRING` (`main.bicep:333-336`) and a
per-service `OTEL_SERVICE_NAME` (e.g. `'identity'`, `'conference'`). The `OTEL_SERVICE_NAME` env
var is what Azure Monitor maps to the Cloud Role Name, without it, all services appear as
`"unknown_service"` in the Application Map.

`MMCA.Common.Azure.Startup`'s `AddAzureMonitorExporter`, which every host calls after
`AddServiceDefaults`, exports to Azure Monitor whenever `APPLICATIONINSIGHTS_CONNECTION_STRING` is
present (`main.bicep:312-317` comment;
`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:55-86`), so
OpenTelemetry spans, logs, and metrics reach Azure Monitor in production with one registration call
per host. The ordering is enforced rather than advised: called before `AddServiceDefaults`, the
method throws, because the outbox-poll and probe filter processors that service defaults register
must run before the exporter's batch processor, or the spans they drop are exported anyway
(`AzureMonitorExporterExtensions.cs:30-33`, `:57-65`). The call also registers the marker the core startup
tripwire checks, so a host that receives the connection string without making the call fails at
startup instead of running with no telemetry export (`AzureMonitorExporterExtensions.cs:74-76`).

Seven more shared env entries ride along with the connection string on every app, and all of them
are cost controls, six on the pay-per-GB workspace and one on the Container Apps compute bill:

- `Telemetry__TracesSampleRatio: '0.25'` (`main.bicep:338-345`), head-based trace sampling that keeps
  25% of traces. `ParentBased` sampling in `MMCA.Common.Aspire` keeps a sampled-in trace intact
  across service boundaries, so a kept trace is still end-to-end rather than a fragment.
- `Logging__OpenTelemetry__LogLevel__Default: 'Warning'` (`main.bicep:347-357`), the floor for what the
  OpenTelemetry logging provider ships to Azure Monitor. Serilog still writes Information to stdout
  (container logs), and it is the only console writer: `AddCommonSerilog` removes the default
  console logger provider, so each line reaches `ContainerAppConsoleLogs_CL` once, in the Serilog
  format, rather than twice in two formats (`main.bicep:347-350`). Only Warning and above bills
  against the workspace. The value is set
  explicitly because `OpenTelemetry` is the `ProviderAlias` of `OpenTelemetryLoggerProvider`, so the
  key gates that provider only, and because the service hosts register Serilog as one provider
  alongside OpenTelemetry instead of calling `UseSerilog()`, which would replace the
  `ILoggerFactory` and drop every application log line before it could reach App Insights.
- `Telemetry__DisableHttpClientMetrics: 'true'` (`main.bicep:376-379`) and
  `Telemetry__DisableRuntimeMetrics: 'true'` (`main.bicep:380-383`), which drop the two
  highest-volume instrument groups from the `AppMetrics` stream. The comment records the
  measurement that motivated them (`main.bicep:369-375`): the `http.client.*` connection gauges
  plus the `dotnet.*` runtime instruments were about 65% of AppMetrics ingestion between
  2026-08-03 and 2026-08-09, roughly 290 MB/day of a roughly 500 MB/day stream, while
  `http.server.request.duration` and the MMCA.Common meters carry the operational signal. Both
  keys are read by `MMCA.Common.Aspire`'s `ConfigureOpenTelemetry`, and the outbound-dependency
  latency the client metrics would have shown is still captured as (sampled) `AppDependencies`
  traces, so this trims volume rather than visibility.
- `Telemetry__DisableAspNetCoreMetrics: 'true'` (`main.bicep:389-392`) drops a third instrument
  group, and the largest one: the ASP.NET Core meter family (`http.server.*`, `kestrel.*`,
  `aspnetcore.*`, `signalr.server.*`) was 73% of workspace ingestion between 2026-09-22 and
  2026-09-28, and no alert reads it (`main.bicep:385-388`). Request latency and failure alerting
  queries `AppRequests`, the request telemetry rather than the metric stream, so this trims volume
  without blinding an alert; it does mean the `http.server.request.duration` histogram named in the
  bullet above no longer ships either. The key is read by `MMCA.Common.Aspire`'s cost knob, which
  drops the whole `Microsoft.AspNetCore.*` meter family through a View
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:381-406`).
- `AzureMonitor__EnableLiveMetrics: 'false'` (`main.bicep:399-402`) is the one entry aimed at
  compute rather than ingestion. Live Metrics is on by default in the Azure Monitor distro and keeps
  every replica talking to the Live Metrics service whether or not anyone has the blade open. On
  Container Apps that chatter decides the bill (`main.bicep:394-398`): measured on 2026-09-28, every
  app sat right on the idle-billing line (about 0.011 cores against the 0.01 threshold, about 950 B/s
  inbound against 1,000), so 64% of vCPU-seconds billed at the active rate, eight times the idle
  rate. The key lives under `AzureMonitor`, not `Telemetry`, because the distro binds its own
  `AzureMonitor` configuration section, and MMCA.Common pins that the key actually reaches it
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Startup.Tests/Telemetry/LiveMetricsConfigurationTests.cs:28-30`),
  so a distro change that stopped honoring it fails a test instead of silently restoring the chatter.
- `OTEL_METRIC_EXPORT_INTERVAL: '300000'` (`main.bicep:410-413`) is the second stage of the
  AppMetrics cost control, and it works on cadence rather than on instrument selection. AppMetrics remained
  about 63% of workspace ingestion after the two instrument groups above were dropped (measured
  2026-08-01 to 2026-08-22, `main.bicep:404-409`). The exporter ships **cumulative** aggregates, so
  stretching the export interval from the SDK default of 60s to 300s drops roughly 80% of the
  remaining datapoints without losing the signal: every alert rule in this template evaluates over a
  15-minute window, so a 5-minute export cadence still lands datapoints in every window.
  This is the standard OpenTelemetry SDK env var, read by the periodic exporting metric reader
  rather than by any MMCA.Common code.

Every one of the six apps gets all seven: Identity (`main.bicep:2717-2724`), Conference
(`:3025-3032`), Engagement (`:3183-3190`), Notification (`:3363-3370`), Gateway (`:3563-3571`),
UI (`:3721-3728`). They are declared once as Bicep variables and spliced into each `env` array by
name, which is what keeps a cost decision from being applied to five apps and forgotten on the
sixth.

The Gateway carries one more, and it is the only per-host entry in the set:
`Logging__LogLevel__Yarp: 'Warning'` (`yarpLogLevelEnv`, `main.bicep:358-367`, spliced at `:3566`).
YARP writes two Information lines per proxied request (`HttpForwarder` events 9 and 56) to stdout,
which Container Apps ships to Log Analytics as `ContainerAppConsoleLogs_CL`. The comment records the
measurement behind it: about 177k lines and 77 MB per week between 2026-09-13 and 2026-09-19, the
largest console-log stream in the workspace, and a duplicate of what `AppRequests` and
`AppDependencies` already record. It is Gateway-only because no other host references YARP, and the
floor is `Warning` rather than anything higher so the forwarder's error lines still ship.

[Rubric §13, Observability & Operability] assesses whether the system ships distributed traces,
structured logs, and metrics to a queryable backend. The workspace-based App Insights with
per-service Cloud Role Names gives full Application Map visibility, end-to-end distributed traces
across all six services, and Kusto-queryable logs, covering this category end-to-end.

### SLO alerts as code (`main.bicep:390-635`), [ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html)

The SLOs are declared as **data**: an array of records named `sloAlertSpecs`
(`main.bicep:473-572`) carrying `key`, `description`, `query`, `timeAggregation`,
`metricMeasureColumn`, `threshold` and `severity`, plus four optional fields that only one entry sets
(`enabled`, `windowSize`, `evaluationFrequency`, `autoMitigate`). A Bicep `for` loop materializes one
Log Analytics `Microsoft.Insights/scheduledQueryRules` per spec (`main.bicep:574-635`). There are
**six** specs today:

| Alert key | KQL source | Threshold | Window | Severity |
|---|---|---|---|---|
| `failed-requests` (`:474-482`) | `AppRequests` where `Success == false`, excluding 401, 404, 429 and 499 | > 10 rows | 15 min | 2 (Error) |
| `request-rejections` (`:483-491`) | `AppRequests` answered 404 or 429, excluding crawler probes on `/robots.txt` and `/sitemap.xml` | > 50 rows | 15 min | 3 (Warning) |
| `server-response-time` (`:492-500`) | HTTP rows of `AppRequests` only: excludes `/hubs/`, `ResultCode` 101 and rows with no `Url`; `avg(DurationMs)` over windows holding at least 5 requests and no Container Apps revision event | > 3000ms | 15 min | 3 (Warning) |
| `dependency-failures` (`:501-509`) | `AppDependencies` where `Success == false`, excluding 401/499 and any call in an operation whose request answered 499 | > 10 rows | 15 min | 2 (Error) |
| `resilience-circuit-open` (`:513-521`) | `AppMetrics` where `Name == "resilience.polly.strategy.events"` and `Properties["event.name"] == "OnCircuitOpened"` | > 0 rows | 15 min | 2 (Error) |
| `ai-scoring-token-ceiling` (`:559-571`) | `AppMetrics` sum of `mmca.ai.input_tokens` and `mmca.ai.output_tokens` | > `aiScoringTokenCeiling` (2,000,000) | 2 days, evaluated every 12h | 3 (Warning) |

**The KQL predicate is the whole point of the migration.** The first three request-side rules
replaced metric alerts on `requests/failed`, `requests/duration` and `dependencies/failed`, which
paged on routine traffic because a metric alert cannot express a status-code or URL predicate. The
template records the real incidents (`main.bicep:437-464`): one window held 8x401 plus 2x499 plus a
single readiness 503 and zero other failures, all from one browser session retrying with an expired
token; five long-lived SignalR hub connections averaging 11.3s dragged the fleet-wide average to
5539ms against a 3000ms threshold while every real request was fast (a hub connection reports its
**connection lifetime** as request duration); a single Azure-hosted crawler produced 12
`robots.txt` / `sitemap.xml` 404s inside one 15-minute window; and the 10/6, 10/9 and 10/10 pages
were scanner and crawler bursts (a caller guessing API paths, a secrets scanner probing `.git/HEAD`,
a crawler sending HEAD to every speaker page until the UI rate limiter answered 429) with no fault
behind them (`main.bicep:452-456`). There is no custom domain, so real users arrive on the same
hosts and the host cannot tell the two populations apart.

**So 404 and 429 moved out of `failed-requests` and into a volume rule of their own**
(`main.bicep:460-464`). `failed-requests` keeps its threshold of 10 over every other failure, so a
genuine 400, 409 or 5xx burst still pages at the same number; `request-rejections` pages at severity 3
only above **50** rejections in a window, a line every scanner burst of the preceding 30 days stayed
under and both 2026-10-03 load-test windows crossed (619 and 1909 rows). The crawler-etiquette paths
moved with it: they are excluded by name inside `request-rejections` (`main.bicep:486`) rather than in
`failed-requests`. The split is a precision fix, not a sensitivity cut: a broken route under real
traffic still pages, as a rejection volume rather than as a failure count.

**`dependency-failures` drops the dependency rows of operations whose request answered 499**
(`main.bicep:457-459`, `:504`). A dependency call cancelled because its caller disconnected logs
`ResultCode` 0 with `TaskCanceledException`, never 499, so the plain 499 exclusion missed it; ten of
the twelve rows in the 10/10 page were that. The query anti-joins on the `OperationId` of 499
requests, so a genuine timeout (a `TaskCanceledException` with no 499 parent) still counts.

`server-response-time` has since been narrowed twice more. It skips any window in which
`ContainerAppSystemLogs_CL` records a `RevisionCreation` or `RevisionUpdate` (`main.bicep:465-467`,
`:495`): during a rollout the window can hold only the post-deploy probes, one of them a cold first
request, so the 5-row floor does not stop the page (Store paged at 3,067 ms on 10/10 from five probe
rows). The template counts what that costs: those events covered 77 windows in the 30 days to
2026-10-10, all deploys, and a slow release still pages in the next window. It is also restricted to
HTTP requests only (`main.bicep:494-495`), because the `/hubs/` name filter was not the whole connection problem. Two
more kinds of `AppRequests` row carry a duration that is not request latency: SignalR hub and
Blazor circuit connections, which surface as `ResultCode` 101 (the WebSocket upgrade) and report
connection lifetime, and the background `InternalCommandExecute` / `OutboxProcess` spans, which are
Consumer-kind and carry no `Url`, so `isnotempty(Url)` drops them. The query also counts rows
alongside the average and keeps a window only when it holds at least 5 requests, so one cold request
on a quiet window cannot page. The threshold is still 3000ms: as with the first fix, what changed is
the population the average is taken over, not the bar it is held to.

**`resilience-circuit-open` is the one request-side SLO spec that reads a metric rather than a
request or dependency row.** `MMCA.Common`'s resilience pipelines emit the standard Polly
`resilience.polly.strategy.events` instrument, and the rule filters it to the `OnCircuitOpened`
event name on the `Properties` bag. Its threshold is **0**, so it fires on the **first** breaker
opening rather than on a rate, and the comment gives the reason (`main.bicep:510-512`): an open
circuit is already the failure mode the retry budget existed to absorb, and every caller behind it
is failing fast until the break window elapses, so there is nothing to average. That puts it in the
same "any hit is the incident" class as the outbox dead-letter rule below.

The `union(...)` in the criteria (`main.bicep:615-627`) supplies `metricMeasureColumn` only for the
aggregate rule. Omitting it (the empty-string case) makes a rule count returned **rows**, which is
what the three row-count SLOs want.

**Evaluation frequency matches the window: `PT15M` over `PT15M` with `autoMitigate: true`**
(`main.bicep:605-609`), as the loop's defaults. These rules used to re-evaluate every five minutes
over the same 15-minute window, and the template records why that changed (`main.bicep:594-598`): a scheduled-query rule is
billed per evaluation, and the 5-minute tier costs $1.47/month per rule against about $0.50 at 15
minutes, across four rules. Because `windowSize` was already `PT15M`, each evaluation still looks at
exactly the same 15 minutes of data, no threshold moves, and no rule is renamed; what disappears is
the overlapping evaluations the 5-minute frequency produced. The cost is detection latency: a breach
is now noticed within 15 minutes rather than 5, which is why the fast path is covered by the deploy
smoke gate rather than by these rules.

**Those three cadence fields, and `enabled`, are read with a safe dereference and a default**
(`spec.?evaluationFrequency ?? 'PT15M'` and its siblings, `main.bicep:592`, `:605-609`), because
exactly one entry needs something else: the AI token ceiling evaluates a two-day window twice a day
and switches itself off when no provider key is deployed (`main.bicep:567-570`). Each of the four
reads carries a `#disable-next-line BCP187`, and the reason is a failed pipeline rather than
tidiness (`main.bicep:585-591`): Bicep infers the array's element type from the entries that omit
the optional fields and reports an **Info** diagnostic on each read, and the deploy action runs with
`failOnStdErr`, so an Info line on stderr failed the step after the deployment itself had already
succeeded (2026-09-21, run 35567591059). It is the ARM-limit lesson of the AI alert below seen from
the other side: a template can be valid and applied while the pipeline that carried it still goes
red.

**The superseded metric alerts are gone from the template, and their `-v2` names are the residue.**
An earlier revision kept the three replaced `metricAlerts` declared under their original names with
`enabled: false`, because Incremental ARM never deletes a resource that simply leaves the template.
They have since been retired in Azure and dropped from the source; what remains is a comment
recording that the scheduled-query rules are now the SLO alerts and that the severity-1
availability metric alert stays because availability has no status-code confound
(`main.bicep:637-638`). The `-v2` suffix on the replacement names is still load-bearing, and the
template says why (`main.bicep:576-577`): the suffix is part of a rule's identity in Azure, so
renaming it would create a second rule alongside the live one rather than update it.

The action group (`main.bicep:421-435`) has an **unconditional** email receiver, which is the direct
consequence of `alertEmailAddress` being a required parameter. Every scheduled query rule routes to
it (`main.bicep:631`, `:798`, `:917`, and `:1321` for the availability metric alert) and so does the
cost budget (`main.bicep:1374-1375`, `:1382-1383`). One group, one
receiver, no severity routing: severity is triage metadata, not a delivery decision.

Each SLO alert is paired with a same-severity triage section in `MMCA.ADC/infra/OPERATIONS.md`
(`OPERATIONS.md:17`, `:33`, `:50`, `:74`, `:94`, `:142`), and that pairing is enforced by a framework fitness test rather
than by discipline: `ObservabilityConventionTestsBase` parses this template between the literal
anchors `var sloAlertSpecs` and `resource sloAlerts`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/ObservabilityConventionTestsBase.cs:137-138`)
and fails the build in both directions. ADC raises the base class's floor of three discovered specs
(`ObservabilityConventionTestsBase.cs:39`) to six
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs:14`),
so a parse-anchor drift that found fewer specs fails rather than passing vacuously. That gate is covered in
[group 29](group-29-testing-infrastructure.md#observabilityconventiontestsbase); it is not
duplicated here. Note the coverage boundary, which the runbook itself spells out
(`OPERATIONS.md:1126-1138`): only alerts inside that parse window are gated, so the operational rules
and the availability alert below are provisioned but ungated, and their triage deliberately sits
under `####` headings so the parser does not read them as SLO runbook sections.

### Operational and availability alerts (`main.bicep:640-920`, `:1250-1325`)

Beyond the six SLOs, `main.bicep` provisions **ten** more scheduled query rules from
`scheduledQueryAlertSpecs` (`main.bicep:704-768`, materialized at `:770-802`), all severity 2 on a
15-minute evaluation over a 15-minute window (`main.bicep:777-781`), each a `Count` of its query's
rows compared against the spec's `threshold` (`main.bicep:786-789`). The comment block above them
(`main.bicep:643-696`) records one rule every query follows: a log call that passes an exception is
exported as an `AppExceptions` row, never an `AppTraces` row, so a rule over a log that can carry an
exception reads both tables.

- `outbox-dead-letter` (`main.bicep:705-713`, comment at `:648-653`) fires on **any** hit
  (`threshold: 0`) of an `AppTraces` or `AppExceptions` row at Error or above containing
  `dead-lettered`. The retries-exhausted line passes the last exception, so it lands in
  `AppExceptions`; the type-unresolvable line does not, so it lands in `AppTraces`. An outbox
  message that exhausted its retries means an integration event was permanently lost. The query
  excludes rows starting `Integration event` (`main.bicep:708-711`), the broker receive pipeline's
  own dead-letter line, because the broker dead-letter metric alert below owns that signal and one
  consumer failure should raise one alert, not two. It fires only once a message has used every
  retry, so a processor that is slow or stuck never trips it: `outbox-backlog-age` below covers that
  case.
- `sql-dependency-failures` (`main.bicep:714-719`) fires above 10 failed SQL dependency calls. Every
  service owns exactly one database, so a burst here means a service cannot reach its own DB, which
  also stalls its outbox drain.
- `revision-activation-failed` (`main.bicep:720-725`) exists to catch a failure the rest of the
  alerting stack is blind to. It queries `ContainerAppSystemLogs_CL` for `Reason_s startswith
  "Deployment Progress Deadline Exceeded"` and fires on any hit. When a revision's readiness probe
  never goes green, Container Apps keeps the **previous** revision serving: nothing outside-in
  degrades, every SLO stays quiet, and the deploy looks fine while the newly built code never takes
  traffic. The comment names the incident that motivated it (`main.bicep:658-663`): the 2026-08-29
  Redis readiness regression. The rule works at all only because the environment's
  `appLogsConfiguration` sends platform system logs to the same workspace.
- `signalr-backplane-errors` (`main.bicep:726-731`, comment at `:664-672`) fires on any
  `AppTraces` or `AppExceptions` row at Warning or above (`SeverityLevel >= 2`) whose
  `Properties.CategoryName` starts with `Microsoft.AspNetCore.SignalR.StackExchangeRedis`; the
  connection-failure line carries its exception, so it lands in `AppExceptions`. The failure it
  catches is silent by design: when the Notification backplane loses Redis, each replica keeps
  serving its own connections, so a push issued on one replica stops reaching clients held by
  another, and readiness stays green on purpose, because making Redis a readiness dependency would
  take the whole hub down during a blip. `otelLogLevelEnv` exports Warning and above, and
  Notification sets no category override below that.
- `outbox-backlog-age` (`main.bicep:732-737`, comment at `:675-681`) reads `AppMetrics` rather than
  `AppTraces`: it fires when `MMCA.Common`'s `outbox.oldest_pending.age` gauge, the age in seconds
  of the oldest deliverable row per data source, reports a `Max` above 900. Delivery normally takes
  seconds and the 300-second fallback poll bounds an idle source, so a row older than 15 minutes
  means the broker is refusing publishes or the drain cannot keep up, neither of which dead-letters
  until every retry is spent. This is the backlog alarm `outbox-dead-letter` cannot be. The comment
  also names its blind spot: the gauge is sampled at the start of each processing cycle, so a
  processor that stops cycling freezes it at its last value, and a dead host is left to the
  availability and SQL rules.
- `outbox-broker-circuit-open` (`main.bicep:738-743`, comment at `:682-685`) fires when the
  `broker.circuit.open.count` metric has a `Sum` above zero. The outbox's own broker circuit breaker
  is built without Polly telemetry, so the resilience-circuit-open SLO rule cannot see it; any
  opening means publishes to Service Bus are failing fast and every service's outbox is backing up
  behind it.
- `live-broadcast-dropped` (`main.bicep:744-749`, comment at `:686-688`) fires on any `AppTraces`
  row at Warning or above containing "Live channel broadcast dropped under backpressure", the line
  Engagement's `LiveChannelPublishQueue` logs each time it drops a live broadcast (poll results,
  question updates). Attendees see a stale live view while nothing fails outright, so that drop line
  is the only signal.
- `native-push-failed` (`main.bicep:750-755`, comment at `:689-692`) fires on any `AppExceptions`
  row at Warning or above whose template contains "native (OS-level) delivery failed", the line
  MMCA.Common's `SendPushNotificationHandler` logs with the send exception. The Notification Hubs
  sender attempts every chunk on both platforms before rethrowing, so one hit means some recipients
  missed the OS notification while the inbox and SignalR legs still delivered.
- `internal-command-backlog-age` (`main.bicep:756-761`, comment at `:693-696`) is the
  internal-command twin of `outbox-backlog-age`: MMCA.Common's `internal_commands.oldest_due.age`
  gauge reporting a `Max` above 900 seconds. Production polls every 60 seconds, so a row 15 minutes
  overdue means the processor is wedged or a handler keeps failing short of its last attempt.
- `mcp-tool-refusals` (`main.bicep:762-767`, comment at `:697-703`) fires above 10 `AppTraces` or
  `AppExceptions` rows at Warning or above under the `MMCA.Common.Mcp.ToolCalls` logger category.
  MMCA.Common writes one line per MCP `tools/call` there, at Warning for a tool error, an exception
  or a refusal (`Mcp.ToolUnavailable`, `Mcp.Forbidden`, `Mcp.RateLimited`), while completed calls
  log at Information and never reach the workspace. A breach is a client probing tools it may not
  call or a tool that keeps failing; the `mmca.mcp.tool.calls` counter, tagged by tool and outcome,
  tells the two apart. The line names the tool, outcome and caller subject, never the arguments.

**The consumer-side twin of `outbox-dead-letter` is a metric alert, not a log query**
(`brokerDeadLetterAlert`, `main.bicep:804-868`). The native transport delivers every event a host
consumes to that host's one queue, and its receive pipeline dead-letters a message it gives up on
(every retry and scheduled redelivery spent, a body that does not deserialize, an event the host has
no subscription for) into that queue's native dead-letter sub-queue, where Service Bus also puts a
message past the queue's max delivery count (`main.bicep:807-814`). The comment explains why the
signal is the namespace metric (`main.bicep:816-824`): `DeadletteredMessages`, split by
`EntityName`, counts what is sitting in each dead-letter sub-queue, so it catches every one of those
causes, while the pipeline's own log covers only the first at Error (the poison and unknown-event
cases log at Warning and the broker's max-delivery dead letters log nothing). The rule is severity 2,
`Maximum > 0` over a `PT15M` window, filtered to the three host queues (`main.bicep:845-855`), so it
fires while anything waits in any of them and resolves once an operator has replayed or discarded
it. The two rules split the delivery path: the outbox rule means an event never left the producer,
this one means an event reached the consuming service and was never applied.

Every one of the ten log rules and the broker dead-letter rule has a `####` triage section in the
runbook (`MMCA.ADC/infra/OPERATIONS.md:203`, `:254`, `:365`, `:391`, `:421`, `:451`, `:472`, `:492`,
`:510`, `:529`, `:548`), and so do the ingestion-cap rule below (`OPERATIONS.md:567`), the three security
rules (`OPERATIONS.md:604`, `:664`, `:687`) and the availability alert (`OPERATIONS.md:785`). They
sit under `####` headings inside "Operational alert runbooks" (`OPERATIONS.md:180`) precisely so the
SLO parser does not read them as SLO sections, which is the ungated coverage boundary described
above.

**A standalone rule watches the detector itself** (`main.bicep:869-920`, SEC-ADC-47).
`logIngestionCapAlert` is named `${prefix}-alert-log-ingestion-cap-reached`, fires at severity 2 on
any hit, and queries `_LogOperation` for an `Ingestion` / `Data collection Status` record whose
`Detail` contains `OverQuota` **or** `ApproachingQuota` (`main.bicep:905`). The second term is the
early warning, the one Store's equivalent rule already reads (`main.bicep:887-888`): it gives an
operator the chance to raise the cap or stop the source before ingestion goes dark, rather than
learning about the blind detector after the fact. Three decisions in it are worth reading:

- **Why it exists at all** (`main.bicep:872-877`). Every other rule on this page queries the Log
  Analytics workspace, and the workspace has a daily ingestion cap (`foundation.bicep:53-55`). Once
  that cap is reached, ingestion stops for the rest of the UTC day and all of those rules evaluate
  empty data: the failure mode is not a missed alert, it is a blind detector that keeps reporting
  healthy. That also makes tripping the cap a viable first move for an attacker, which is why the
  cap itself pages.
- **Why `_LogOperation`** (`main.bicep:879-882`). That table is **cap-exempt**: it keeps recording
  after ingestion stops, which is the only reason a rule can fire at the moment it matters.
  Application tables (`AppRequests`, `AppTraces`, and the rest) cannot be exempted individually, so
  alerting on the cap event is the available control rather than table-level carve-outs.
- **Why `windowSize: 'PT1H'` against `evaluationFrequency: 'PT15M'`** (`main.bicep:884-886`,
  `:899-900`). The cap-reached record is written **once**. Overlapping windows are what stop an
  ingestion-latency skew from dropping that single row between two non-overlapping 15-minute
  buckets.

An outside-in availability signal sits alongside them: a standard URL-ping web test
(`main.bicep:1263-1294`) probes the public Gateway `/health` every **900 seconds** from three Azure
locations (East US, North Central US, South Central US), bound to the App Insights component via a
`hidden-link` tag. The template records the cadence trade (`main.bicep:1257-1262`): standard web
tests bill per location-execution, three locations every five minutes came to $13.39/month on this
subscription, and the **locations are unchanged**, so the 2-of-3 confirmation that keeps a
single-location blip from paging is intact and only detection latency moves, from about 5 minutes
to about 15.

Its severity **1** alert (`main.bicep:1296-1325`) fires on a `failedLocationCount` of 2, and its
window had to move with the probe: `evaluationFrequency: 'PT15M'` over `windowSize: 'PT15M'`. The
reason is worth reading, because it is the failure mode a naive cadence change would have
introduced: at `Frequency: 900` each location reports once
per 15 minutes, so a `PT5M` window would usually be **empty** and the rule would evaluate nothing.
`PT15M` restores exactly one result per location per window, which is what `failedLocationCount`
counts, so the 2-of-3 threshold keeps its meaning without being renumbered. The runbook explains the
other non-obvious part (`OPERATIONS.md:799-806`): `/health` is the Gateway's full health aggregate
and includes one `downstream-{name}` check per service, so a perfectly healthy Gateway can still fail
this probe because a backend is unhealthy. Those downstream checks are tagged `optional`, which keeps
them out of `/health/ready` and means they never take the Gateway out of rotation: the web test sees
a backend failure, the Gateway's own readiness does not.


[Rubric §29, Resilience, Reliability & Business Continuity] assesses whether the system can detect
degradation automatically and notify operators. The request, latency, dependency and circuit SLO rules, the four operational rules,
and the sev-1 availability alert all route to the same action group as the cost budget, giving the
on-call operator an automated signal for error rate, latency, dependency failures, permanent event
loss, database reachability, a silently failed rollout, a SignalR hub split into per-replica
islands, and total entry-point outage. The 2026-09-02
cadence changes are the honest counterweight: this stack now trades roughly ten minutes of detection
latency for a materially smaller monitoring bill, and the deploy-time gates carry the fast path.

### Security signals: auth-failure spike, 403 burst and key-ring access (`main.bicep:922-1104`)

Standalone scheduled-query rules watch the same request traffic from the **security** side, the
first two ported from Store's SEC-Store-54 (`main.bicep:923`). The template states why they exist
(`main.bicep:931-935`): every other request-based rule is an availability signal, and
`failed-requests` deliberately excludes 401 (with 404, 429 and 499). That exclusion is SLO noise
reduction and stays as it is, but its side effect is that a credential-stuffing run against the login
route produces nothing but filtered-out 401s and pages nobody. Watching the traffic separately keeps
the SLO query untouched.

Both request rules measure a **value**, not a row count (`main.bicep:945-956`). Every host samples
traces at 25%, so one `AppRequests` row may stand for several real requests; request rows are
therefore weighted by their `ItemCount` column and still halved for the two hops (Gateway and
service), and failed password sign-ins come from the `mmca.auth.signin` counter, a metric that head
sampling never touches.

- `${prefix}-alert-auth-failure-spike` (`main.bicep:972-1004`) sums two parts (`main.bicep:988`):
  failed password sign-ins from `mmca.auth.signin` with outcome `invalid_credentials` or
  `locked_out` (ADR-029 lockout), counted once at Identity, plus every **other** 401 or 429 on an
  `/Auth` route, `ItemCount`-weighted and halved, with `/Auth/login` left out because its failures
  are already the counter half. It fires at severity 2 above **25** (`main.bicep:992`), the
  real-failure level the rule always meant (`main.bicep:965-971`). The gateway's own auth-tight 429s
  on `/Auth/login` never reach Identity, so a single-IP flood there is the request-rejections rule's
  to page; a distributed low-and-slow campaign, each failure of which reaches Identity, is what this
  rule is for.
- `${prefix}-alert-forbidden-burst` (`main.bicep:1013-1045`) fires on more than **20**
  `ItemCount`-weighted `403` rows (`main.bicep:1029-1033`), roughly 10 real denials after the hop
  double count, at severity **3** (`main.bicep:1020`). A 403 means the caller authenticated and was
  then denied by permission policy, which in normal operation is close to zero because the UI does
  not offer actions a user lacks the permission for; a burst means a replayed token probing
  resources it does not own, or a permission regression shipped by a deploy
  (`main.bicep:1006-1012`). Severity 3 marks it as an investigate signal, not a page-at-night one.
- `${prefix}-alert-key-ring-access` (`main.bicep:1073-1104`) watches the private
  `dataprotection-keys` container, whose `keys.xml` protects every session cookie and antiforgery
  token (`main.bicep:1047-1058`). It reuses the blob audit stream the storage account already sends
  to `StorageBlobLogs`, so it adds no ingestion, and fires at severity 2 on any **successful**
  request there that is not OAuth from one of the three expected identities (the shared apps
  identity kept as the rollback identity, and the identity and UI app identities), which covers the
  account key and a SAS (`main.bicep:1089`). Two query details were measured against the workspace
  (`main.bicep:1061-1066`): `StatusCode` is a string column, so it is cast with `toint()` (a numeric
  comparison is a semantic error that fails the whole deployment at apply time), and `TrustedAccess`
  is excluded with `Anonymous` because it is the storage resource provider acting for a template
  deployment, which would otherwise fire the rule on every deploy. The audit-trail DELETE half is
  deliberately left out until the services sign in with their own SQL identities
  (`main.bicep:1068-1072`).

**Key Vault secret reads and registry pushes.** Two more rules sit behind `enableSecuritySignalAlerts`
beside `sqlAuthFailureAlert`, and both page on a principal that is not on an expected list.
`keyVaultSecretReadAlert` (`main.bicep:1177`, comment at `:1174-1176`) watches `SecretGet` by an
unexpected caller (an operator, a stolen deploy token, or a workload that should not hold the grant).
The expected readers are every app identity plus the shared one kept as the rollback identity
(`main.bicep:1159-1166`); the deploy identity is absent because it writes secrets through ARM and
never reads them on the data plane, and the comment records the measurement behind the list: all
58,033 successful `SecretGet` rows came from the apps identity (`main.bicep:1163-1165`).
`registryPushAlert` (`main.bicep:1217`) exists because an unchanged image's deploy leg re-tags
whatever `:latest` names, so whoever can push under `:latest` decides what a later deploy runs. Only
the deploy identity writes images, as a `Push` under its principal id and an `importImage` re-tag
under its client id, so both ids are expected (`main.bicep:1211-1216`). The deploy identity is an
`existing` reference used only inside the gated rule, so a deploy with the gate off neither reads
nor requires it (`main.bicep:1168-1172`). The queries were run against the production workspace
over 30 days before they were added, because a query that does not resolve fails the whole
deployment at apply time (`main.bicep:1156-1157`).

Three choices are worth noticing. They are standalone resources rather than
`scheduledQueryAlertSpecs` entries because that loop pins severity 2 and the 403 burst is severity 3,
and they are declared outside the `sloAlertSpecs`..`sloAlerts` parse window so the fitness test does
not demand an SLO runbook section for them (`main.bicep:925-929`); their triage sits under `####`
headings instead (`MMCA.ADC/infra/OPERATIONS.md:604`, `:664`, `:687`). There is no dedicated 429 rule, because `request-rejections` already
pages on a sustained 404/429 volume, and the template accepts that a lockout storm on `/Auth` can page
both rules, since the two runbooks read it differently. Both use `PT15M` over `PT15M`
(`main.bicep:982-983`, `:1023-1024`), well inside the P2D window cap: a longer ISO 8601 value compiles but
fails the whole deployment at apply time, after the container apps have already moved.

[Rubric §11, Security] assesses whether attacks against the system are detectable, not only
preventable. These two rules are that detection layer for the authentication and authorization
boundaries: lockout (ADR-029) and the rate limiter prevent, and these page when prevention is being
exercised at an abnormal rate.

### AI-scoring token-ceiling alert (`main.bicep:522-571`)

One rule in the template watches a **third-party** meter, and it is the only alert here that
configuration can switch off. It is the sixth entry in `sloAlertSpecs` (`main.bicep:559-571`), so the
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

- **Why it lives inside the SLO array** (`main.bicep:522-526`). The alert-to-runbook pairing gate
  regex-parses only the text between its two literal anchors, so an entry assembled with a `concat`
  or declared as a standalone resource would be invisible to it. Inside the array it is gated like
  the other five, and its triage is the gated `###` section for
  `adc-prod-alert-ai-scoring-token-ceiling-v2` in the runbook (`OPERATIONS.md:142`). The same
  comment warns that because the anchors are literal strings, neither may appear in a comment inside
  the block either.
- **Why the rule exists at all** (`main.bicep:533-536`). Every scored submission is a paid call to
  the configured provider, and an organizer can trigger a full pass over an entire event's
  submissions. Nothing in the Azure budget resource sees that spend: it lands on the provider's
  invoice, not on the subscription. The cost risk is therefore a repeated or runaway pass, and this
  rule is the only signal that notices one.
- **Why it queries `AppMetrics`** (`main.bicep:528-532`). The counters `mmca.ai.input_tokens` and
  `mmca.ai.output_tokens` come from the **framework** meter `MMCA.Common.AI`: the governed
  `IChatClient` meters every model call, so they are not per-service. In a workspace-based component
  the classic `customMetrics` table surfaces under its workspace-schema name `AppMetrics`, the same
  schema family the other SLO rules query, with `Name` / `Sum` / `ItemCount` as its measure columns.
  The comment also closes the obvious worry (`main.bicep:539-541`): the two metric-group disables
  described in the App Insights section drop only the http-client and runtime instrument **groups**,
  so an application meter like this one keeps exporting.
- **Why `windowSize: 'P2D'` and `evaluationFrequency: 'PT12H'`** (`main.bicep:546-558`). These are the
  entry's overrides of the loop's 15-minute defaults, and both values are pinned by ARM-side limits
  that `az bicep build` cannot see, each learned from a rejected production deployment on 2026-09-05
  (`InvalidRequestContent` both times). Two days is the longest data range a scheduled query rule
  will evaluate: the first cut asked for a 30-day lookback through `overrideQueryTimeRange` and ARM
  rejected the **whole deployment** ("OverrideQueryTimeRange of 43200 minutes is not supported ...
  2880", run 33972401924). Twelve hours is then the least frequent cadence a **stateful** rule
  accepts: the second cut used `P1D` and was rejected with "Stateful rules can not run in a frequency
  greater than 12 hours. Either reduce frequency, or set 'AutoMitigate' property to false" (run
  33975403549). That is the failure mode worth remembering: an unsupported alert property does not
  degrade the alert, it fails the infrastructure deploy that carried it. `autoMitigate: true`
  (`main.bicep:569`) stays on deliberately, so the alert resolves itself once the two-day window
  rolls past the spike, and the second daily evaluation is the price of keeping it. A two-day rolling
  total against a single-pass envelope is the honest runaway signal anyway, since one legitimate pass
  fits inside it and a repeated one does not.
- **Why severity 3 and why `enabled: hasAiApiKey`** (`main.bicep:543-544`, `:537-538`). Nothing is
  down when a budget ceiling is crossed, so it must not page the way the sev-1 availability and sev-2
  failure rules do. And with no API key deployed the feature is inert and emits nothing, so an
  enabled rule could only ever evaluate zero while still billing per evaluation. The rule is
  therefore always provisioned and disabled rather than omitted, which keeps its name and its
  runbook pairing the same whichever way the key is set.

It routes to the same action group as every other SLO rule (`main.bicep:631`). Its runbook
(`OPERATIONS.md:142-178`) walks the triage in four steps: confirm the shape of the spend in
`AppMetrics`, attribute it to passes through the `Conference.ScoreEventSessions.v1` internal-command
rows, decide whether it is one legitimate large pass, a repeat or a runaway, and raise the ceiling
only after the last two are ruled out, since a ceiling raised to silence a loop buys the loop a
bigger budget.
[Rubric §31, Cost Efficiency / FinOps] assesses whether cost is actively monitored, bounded and
governed. This rule extends that discipline past the Azure bill: the budget resource below bounds
subscription spend, `cost-guard.yml` bounds a surge left un-reverted, and this bounds the one meter
that neither of them can see, with the envelope itself expressed as a reviewable Bicep parameter
rather than as an assumption inside the scoring code.

### SLO workbook (`main.bicep:1327-1350`)

A saved Azure Monitor workbook renders the same three SLO signals plus exceptions, grouped per
service by `AppRoleName` (which is the `OTEL_SERVICE_NAME` value). It is bound to the Log Analytics
workspace and embeds `workbooks/adc-slo-workbook.json` at **compile time** via `loadTextContent`
(`main.bicep:1347`), and the JSON stays independently validatable as a file. Its tiles use the
alerts' own filters (`main.bicep:1330-1337`, `workbooks/adc-slo-workbook.json:45`, `:58`, `:76`,
`:94`): the failed-request tiles leave out 401/404/429/499, the latency tile leaves out SignalR hub
rows, `ResultCode` 101 and Url-less spans, and the dependency tile leaves out 401/499 and calls under
a client-aborted (499) request, so a tile counts what its alert counts. The pairing is kept by hand:
the comment says to change `sloAlertSpecs` and the JSON together. MMCA.Store's
`store-slo-workbook.json` uses the same alert forms and adds a 404/429 rejections series
(`MMCA.Store/infra/workbooks/store-slo-workbook.json:45`). A test does hold a workbook in place,
though: ADC's `ObservabilityConventionTests` subclass raises only the spec floor and inherits the
base class's `RequireWorkbook` switch, which is on by default (`ObservabilityConventionTestsBase.cs:60`,
`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/ObservabilityConventionTests.cs:7-15`),
so deleting this resource would fail `MonitoringWorkbookOrDashboard_IsProvisioned_WhenRequired`. It checks that
some workbook or dashboard resource exists, not that the JSON matches the alerts.

MMCA.Common's reference sample reaches the same goal by another route
(`MMCA.Common/samples/deployment/main.bicep:466-531`): it has no workbook JSON file at all and
generates the workbook from its own `sloAlertSpecs`, one KQL table tile per spec that runs that
spec's own query against the workspace the rules scope to (`:470-485`), behind a time-range
parameter defaulting to the 15-minute window the rules evaluate (`:503`). Adding an alert therefore
adds its tile, and a tile cannot drift from the query that pages (`:466-469`). The resource name is a
GUID derived from the resource group and prefix (`:519-520`), because a workbook's name must be a
GUID and deriving it keeps redeploys updating the same workbook. Like ADC, the sample is held by the same
test (`ObservabilityConventionTestsBase.cs:68-79`), and its architecture test also restates the
`RequireWorkbook` default explicitly
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/SampleDeploymentObservabilityTests.cs:48`),
so the build fails if the sample stops declaring a `Microsoft.Insights/workbooks` or `Microsoft.Portal/dashboards`
resource.

### Cost budget (`main.bicep:1352-1387`)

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
address and the SLO action group (`main.bicep:1374-1375`, `:1382-1383`). The primary guard this budget
provides is against an un-reverted conference-day surge: the surge is a manual scale-up of the SQL
tier and the Container App replica caps, and left running for weeks it would push the monthly bill
well past $200 and trigger both thresholds long before the billing cycle closes. The
`cost-guard.yml` workflow is the same guard from the other direction: it is one of `deploy`'s
required gates (`deploy.yml:1763`, job at `:1278`, called with `deploy_gate: true` at `:1290`) and
flags a database off the Basic tier or an app whose `maxReplicas` exceeds the `BASELINE_MAX_REPLICAS`
of 2 (`cost-guard.yml:42`, `:96`, `:111`). Since conference mode, a surge is not always drift, so the
verdict reads the same `CONFERENCE_MODE_UNTIL` variable that switches `conferenceMode`
(`cost-guard.yml:43`, `:67-81`) and has four outcomes (`cost-guard.yml:117-132`): a surged footprint
inside the window passes as expected; after the window it passes only when the caller is the deploy
gate, because that deploy is the one that applies the template at baseline and so reverts it; the
same state from a standalone run fails with the revert instructions; and a surge with no window at
all is out-of-band drift that blocks every deploy. The deploy side applies the identical date rule
(`deploy.yml:2158-2173`), and its comment asks for the two to be kept in step. The recovery move for
the last case routes the revert through an expired window (`OPERATIONS.md:920-928`), because a plain
re-run cannot clear a gate the deploy job itself needs.

`enableBudget: bool` (`main.bicep:190`) allows disabling the resource when the deploy identity
lacks `Microsoft.Consumption/budgets/write` (as is the case in some sponsor subscriptions).
`budgetStartDate` (`main.bicep:196`) is pinned at creation and must not change on an existing
budget, ARM rejects start-date changes on update. The comment in `main.bicep:195` records this
constraint directly so future operators don't hit the ARM error.

[Rubric §31, Cost Efficiency / FinOps] assesses whether infrastructure cost is actively
monitored, bounded, and governed. The budget resource, the `enableBudget` escape hatch, the
workspace daily ingestion cap, the 25% trace sampling, the Warning log floor, the two
metric-group disables, the 300-second metric export interval, the 30-second readiness probes, the
15-minute alert and web-test cadences, the AI-scoring token ceiling on the one meter Azure cannot
see, the 0.25 vCPU baseline container sizing (with its conference surge confined to a dated window), the three-step daily
ACR purge task, the `commonTags` applied to every billable resource (`main.bicep:258-264`), and the per-service
`service` tag on the six container apps and four databases (`main.bicep:255-257`)
together satisfy this category: tags enable cost attribution; the caps bound runaway spend at the
telemetry, storage, monitoring and compute ends; and the budget threshold notifications make the cap
actionable. The August 2026 bill of $256 is what motivated the 2026-09-02 pass, and every reduction
in it carries its measurement in the comment beside it.

### SQL Server and databases (`main.bicep:1390-1677`)

**SQL Server** (`main.bicep:1399-1412`):
```
name: '${prefix}-sql-${resourceToken}'
version: '12.0'
minimalTlsVersion: '1.2'
publicNetworkAccess: 'Enabled'
```

`publicNetworkAccess: 'Enabled'` (`main.bicep:1408`) combined with the firewall rule
`AllowAzureServices` (`main.bicep:1414-1421`, startIpAddress/endIpAddress both `0.0.0.0`) is the
Azure-standard pattern for allowing Container Apps to reach SQL without a VNet/private endpoint.
The `0.0.0.0-0.0.0.0` rule does not allow traffic from arbitrary internet IPs; it enables the
special "allow Azure services" flag. `minimalTlsVersion: '1.2'` (`main.bicep:1407`) ensures all
connections are encrypted at TLS 1.2 minimum.

**Entra (Azure AD) admin** (`main.bicep:1429-1438`), provisioned only when `sqlAadAdminObjectId` is
supplied. It is deliberately **additive**: it enables Entra auth alongside the SQL admin login and
does **not** set `azureADOnlyAuthentication`, so password auth keeps working throughout the
transition (`main.bicep:1423-1428`). Its purpose is to let an operator run the per-database
`CREATE USER [adc-prod-apps-identity] FROM EXTERNAL PROVIDER` grants that managed-identity app auth
depends on. Full sequencing lives in `infra/SQL-MANAGED-IDENTITY.md`; the staged model is described
in the Key Vault section below.

**Entra-only sign-in** (AI-2) is the step after the additive admin. `sqlEntraOnlyEffective`
(`main.bicep:1397`) is true only when `sqlEntraOnlyAuthentication` is set **and** the apps sign in
with their identity (`useManagedIdentitySql`) **and** an Entra admin exists. While it is true the
deploy stops sending the administrator password (`main.bicep:1410`), and `sqlEntraOnlyAuth`
(`main.bicep:1445`) declares the server's `azureADOnlyAuthentications` setting. The resource is
declared only while effective, so a deploy without the flag leaves the server's current value alone:
the template turns Entra-only on but never off, and turning it off again is an explicit CLI step
(`main.bicep:1440-1444`, `infra/SQL-MANAGED-IDENTITY.md`). MMCA.Store writes the flag's value
whenever an Entra admin exists; ADC keeps the one-way shape on purpose, so a deploy can never
reopen password sign-in.

**SQL security auditing** (`main.bicep:1456-1519`, added 2026-09-07 as SEC-ADC-46) is the server-level
half of this section's auditing and closes the gap that made the two facts above uncomfortable together: with the
shipped default the four services connect as the **server admin** over a public endpoint reachable
from any Azure tenant, so a leaked connection string was both fully privileged and completely
unlogged, and post-incident scoping was impossible (`main.bicep:1459-1462`). `sqlServerAuditing`
(`main.bicep:1479`) enables server-level auditing with `isAzureMonitorTargetEnabled: true`, which
targets Azure Monitor rather than a storage account, and the stream reaches the workspace through a
`SQLSecurityAuditEvents` diagnostic setting on the server's **master** database
(`main.bicep:1498-1502` declares `master` as `existing`, `:1506` attaches the setting). That
master-scoped setting is the documented ARM shape for server-level auditing and covers all four
`ADC_*` databases for server-level events. It carries no database-level audit events, which is
why the audit-trail policies below add a setting of their own on each database they audit.

The `auditActionsAndGroups` list (`main.bicep:1485-1493`) is the load-bearing part, and the comment
says why (`main.bicep:1470-1478`): leaving it unset applies the Azure default set, which includes
`BATCH_COMPLETED_GROUP`, one audit row per T-SQL batch, meaning every EF query from six apps. That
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
reader, `sqlAuthFailureAlert` (`main.bicep:1118`), gated on `enableSecuritySignalAlerts`, default
`false` (`main.bicep:178`), which `deploy.yml` sets from the `ENABLE_SECURITY_SIGNAL_ALERTS`
repository variable (`deploy.yml:2135`). When on, it counts `DATABASE AUTHENTICATION FAILED` audit
rows in `AzureDiagnostics` (category `SQLSecurityAuditEvents`), with a fuzzy second leg over the
resource-specific table and `column_ifexists` so the query resolves before the first audit row
exists, and pages at severity 2 on more than 10 in 15 minutes (`main.bicep:1106-1117`). Azure SQL
never locks a login out, so this is the signal for password guessing against the administrator
login through the `AllowAzureServices` rule. It is gated because a query that does not resolve
against the workspace fails the whole deployment at apply time, so it is run once in Logs before the
flag is set. It is the port of MMCA.Store's `sqlAuthFailureAlert`
(`MMCA.Store/infra/main.bicep:891`), which sits behind a flag of the same name. Beside it,
`sqlThreatProtection` (`main.bicep:1529`) declares the server's `securityAlertPolicies` resource
unconditionally with its `state` following `enableDefenderForSql`, default `false`
(`main.bicep:187`): Defender for SQL is a paid plan and a budget decision, and declaring the policy
means every deploy writes `Disabled` rather than leaving a hand-enabled plan billing unseen under
Incremental mode. Vulnerability assessments are deliberately not declared (`main.bicep:1521-1528`).

**Audit-trail DML auditing** (`main.bicep:1607-1677`,
[ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)) closes the one gap the
server-level list leaves by design. The application's own audit trail, `dbo.AuditTrailEntries`,
lives in the same database as the rows it audits, and the services connect with the server
administrator login, so whoever holds that login can rewrite trail rows, and the server-level
policy, which records no statements, would leave no record of it (`main.bicep:1610-1618`). Two
resources close it, both looped over `serviceDatabaseNames` and filtered to
`auditTrailDatabaseNames` (`main.bicep:1636-1643`): `ADC_Identity`, `ADC_Conference` and
`ADC_Engagement`. Notification has no audited entities, so it has no trail table and no policy.

- `auditTrailDmlAuditing` (`main.bicep:1660-1677`) is a **database-level** `auditingSettings`
  with exactly two object-scoped actions, `UPDATE ON dbo.AuditTrailEntries BY public` and
  `DELETE ON dbo.AuditTrailEntries BY public` (`main.bicep:1667-1670`). The
  `{action} ON {object} BY {principal}` form is valid only on a database policy, never on the
  server one, and `BY public` covers every principal, the admin login included
  (`main.bicep:1622-1624`).
- `auditTrailDiagnostics` (`main.bicep:1642-1658`) is the matching `SQLSecurityAuditEvents`
  diagnostic setting scoped to **that** database. Both halves are required: a database-level audit
  routed to Azure Monitor reaches the workspace only through a setting on its own database, since
  the master-scoped setting above carries server-level events only, and the `dependsOn`
  (`main.bicep:1673-1675`) makes the sink exist before auditing is switched on
  (`main.bicep:1632-1635`).

Object-scoped actions rather than `BATCH_COMPLETED_GROUP` is the same volume rule applied again:
the trail is nearly append-only in normal operation (the application inserts and never deletes; it
updates a row in one case only, rewriting the placeholder `EntityKey` of an entity whose key is
store-generated), so `DELETE` fires only on tampering and on the retention purge and `UPDATE` adds one
small event per such audited insert, still low volume that needs no change to `dailyQuotaGb`, where the batch group would record every EF query from six apps
(`main.bicep:1620-1630`). What it buys is a tamper-evident trail: the copy the audited party can
rewrite is no longer the only copy. The server-level comment points at these policies
(`main.bicep:1477-1478`), and `SqlAuditConventionTests`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/SqlAuditConventionTests.cs:12`)
pins both actions and the three databases in the embedded `main.bicep`, so dropping either half
fails a test rather than a later incident review.

[Rubric §11, Security] assesses whether privileged data access is attributable. This is the data end
of the same audit pass as the ACR, Key Vault, Service Bus and blob diagnostic settings: every one of
them trades a small, sized amount of ingestion for a trail, and every one of them is deliberately
scoped to the categories that carry a security signal rather than to everything the platform can
emit.

**The legacy `AtlDevCon` database is gone, and its absence is documented in place**
(`main.bicep:1541-1547`). After the database-per-service cutover it served no application, its data
had already been copied into the four `ADC_*` databases, and it then sat at 32 MB and 0 DTU for a
whole summer while still billing as a Basic database. On 2026-09-02 it was exported to a bacpac
blob and dropped by hand, and on 2026-10-03 the bacpac itself was deleted. Two things about that
sequence are the lesson:

- **Removing the resource from the template did not delete it.** Incremental mode never deletes an
  absent resource, so the drop was a deliberate operator action taken *after* the template stopped
  declaring it. Deleting a line of Bicep is a decommission only when someone finishes the job.
- **There is no rollback source any more.** The archive was deliberately outside PITR and LTR, so
  deleting the bacpac on 2026-10-03 ended the last restore path. The comment says so in as many
  words (`main.bicep:1547`), and
  `infra/DISASTER-RECOVERY.md` records the outcome. The deletion also retired the last
  Shared Key consumer on the storage account (see the Blob storage section).

The comment also flags a trap for anyone scripting against this resource group
(`main.bicep:1548-1550`): a SQL server literally named `atldevcon` (westus2) also lives in `acc-rg`,
predates MMCA entirely, and must never be referenced, scaled or deleted as if it belonged to this
deployment.

**Per-service databases** (`main.bicep:1553-1587`), `[Rubric §8, Data Architecture]`:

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

Since the archive was dropped, these four **are** the entire application data estate
(`main.bicep:1554-1556`). [Rubric §8, Data Architecture] assesses deliberate persistence strategy
including transactions, isolation, migrations, and bounded ownership. The four separate databases
implement [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html): each
service owns exactly its data; no cross-database foreign keys exist; each service's outbox
(`OutboxMessages` table) lives in its own database so the outbox processor never races for another
service's rows. See [primer §2](00-primer.md#2-architectural-styles-this-codebase-commits-to) and
[ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) for the full rationale.

**The tier is conditional, and the migration reasoning beside it changed** (`main.bicep:1554-1559`,
`:1576-1581`). Outside conference mode all four run Basic (5 DTU). In conference mode all four
move to S2 (50 DTU), an online tier change with no downtime, and the comment gives each one its reason
(`main.bicep:228-233`): Conference and Engagement carry the attendee hot path (the rehearsal peaked
Engagement at 6.5 DTU, above what Basic has), Identity reached 11 percent DTU and 38 percent of
Basic's 300 sessions, and Notification was never loaded in a rehearsal, so nothing proves its size for
400 users. The surge costs about $9.20 a day over Basic for the four, or about $83 over a nine-day
window (`MMCA.ADC/infra/OPERATIONS.md:831-840`, which also notes that the monthly budget only alerts
and never blocks). The 2 GB `maxSizeBytes` stays valid on S2, which is why it needs no conditional of
its own. The surge list is written out separately from `serviceDatabaseNames`, so a test keeps the two
equal: `ConferenceScaledDatabases_AreExactlyTheServiceDatabases`
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/SqlAuditConventionTests.cs:79-80`)
fails when a service database is added without its conference tier. `cost-guard.yml` treats any
tier other than Basic outside the conference window as un-reverted surge drift (`main.bicep:1576-1578`). The same comment block
corrects an older assumption about replicas: every replica of a service runs its own startup
migration, and EF Core serializes concurrent replicas with an `sp_getapplock` migrations lock, so
`minReplicas: 1` is a cost floor, not a race guard (`main.bicep:1557-1558`).

Each database also carries a `service` tag derived from its name (`ADC_Conference` becomes
`conference`, `main.bicep:1572-1574`), the same dimension its owning container app carries, so one
tag-grouped cost report covers compute and storage per service.

[Rubric §7, Microservices Readiness] assesses whether the service boundary includes data
autonomy, not just code autonomy. These four Basic-tier databases on one SQL server are the
cheapest expression of full data autonomy: each service has an independent schema, independent
migrations, independent outbox, and can be moved to its own server later without application
changes.

**Long-term backup retention (LTR)** (`main.bicep:1589-1605`):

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
adds weekly (4-week), monthly (12-month), and yearly (1-year) archival on top (`main.bicep:1589-1593`).
The practical value: a corrupted migration or a data-loss bug discovered three weeks after the fact
is still recoverable. The loop covers every database on the server, because after the archive drop
every database on the server is live.

[Rubric §29, Resilience, Reliability & Business Continuity] extends to data recovery. LTR on
the live per-service databases means every production restore scenario, bad migration, silent
corruption, regulatory request for historical data, has a recovery path beyond the 7-day PITR
window. The disaster-recovery runbook at `MMCA.ADC/infra/DISASTER-RECOVERY.md` documents the
drilled restore procedure ([ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)),
and `OPERATIONS.md:911-913` records the measured drill result (2 to 4 minutes through 2026-09 and
25 to 59 minutes since, both inside the 2 hour RTO target) plus the `dr-freshness` gate that keeps the proof current.

### Azure Service Bus (`main.bicep:1679-1953`)

```
sku: Standard   // Basic rejected: one topic per event, Basic supports queues only
minimumTlsVersion: '1.2'
```

The namespace (`main.bicep:1706-1725`) carries the cross-service integration events over
MMCA.Common's native Azure Service Bus transport. The Standard tier comment
(`main.bicep:1700-1702`) explains the constraint: the transport publishes each event on its own
topic and binds each consuming host to it with a subscription that forwards into the host's queue,
and Basic tier has no topics, only queues. Standard costs a flat ~$10/month base for the namespace
plus per-million-operations, and the link/unlink flows are far below 1k messages a month even at
conference scale (`main.bicep:1704-1705`). `disableLocalAuth` is written only once the services
sign in with their identity (`useEntraServiceBus`), so with identity sign-in off (the default) the
PUT carries exactly the properties it always has (`main.bicep:1714-1724`).

**The topology is declared in Bicep, not created at runtime** (`main.bicep:1727-1863`). Every
service shares `Application:Namespace` `adc` (for example
`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:45`), so each event has one
topic named `adc-<event name>`, and each consuming host receives on one queue pinned by
`MessageBus:QueueName` (`appsettings.json:64` in Identity), restated in Bicep as the
`*BrokerQueueName` variables (`main.bicep:1732-1735`) so the app env var and the dead-letter alert
name the same entity. Three tables then describe the whole broker:

- `brokerTopicNames` (`main.bicep:1763-1779`): one topic per published event, ten in all, consumed
  or not, because a publish to a missing topic fails and nothing would create it.
- `brokerQueueNames` (`main.bicep:1782-1786`): one queue per consuming host, three in all.
  Notification consumes nothing, so it has none.
- `brokerSubscriptions` (`main.bicep:1789-1802`): one subscription per (topic, consuming host),
  twelve rows, each named after the host's queue and forwarding into it (`forwardTo`,
  `main.bicep:1848`), with a `dependsOn` on the queues because a subscription cannot forward to a
  queue that does not exist yet (`main.bicep:1858-1862`).

Every property is stated with the value the transport created the live entities with, read back
from the production namespace before the declaration, so the first deploy rewrote nothing: ARM
replaces an entity's whole property set on each PUT, and `requiresSession`,
`requiresDuplicateDetection` and `enablePartitioning` cannot change on an existing entity
(`main.bicep:1752-1759`). Duplicate detection stays off on the queues because a scheduled
redelivery deliberately reuses the original message id. The comment also names the gate that keeps
the tables honest (`main.bicep:1747-1750`): `BrokerTopologyBicepTests` computes the same topology
from the code (each host's `{Module}BrokerConsumers.Register` and every `IIntegrationEvent` type)
and fails on anything missing or extra here, so a new consumer or a new published event lands with
its rows in these tables or the build is red.

**There is no namespace-wide shared credential any more.** The single `app-clients` SAS rule was
replaced (SEC-ADC-26) by **four** per-service authorization rules, one per app that talks to the
bus: `identity-service` (`main.bicep:1888-1897`), `conference-service` (`:1899-1908`),
`engagement-service` (`:1910-1919`) and `notification-service` (`:1921-1930`). Each service's
connection string is composed from its own rule's `listKeys()` result (`main.bicep:293-296`) and
written into its own Key Vault secret (`main.bicep:2528-2547`), so a key is independently revocable
and rotatable, a leak is attributable to one service, and re-keying a compromised container no
longer means re-keying all six apps (`main.bicep:1865-1867`).

**Each rule carries `Send` and `Listen` only, never `Manage`** (`main.bicep:1869-1874`). Because the
topology is declared, every service app runs with `MessageBus__ProvisionTopology=false`
(Identity `main.bicep:2813`, Conference `:3083`, Engagement `:3253`, Notification `:3422`), so no
service creates, inspects or changes an entity. A compromised container can still publish on any
topic and receive from any queue of the namespace (the rules stay namespace-wide, because
entity-scoped rules on this many entities would multiply the secrets), but it can no longer rewrite
the topology or the forwarding. `BrokerTopologyBicepTests` fails the build if any of the four rules
regains `Manage`.

The template carries one rollback caution worth reading before touching a revision
(`main.bicep:1876-1880`): a container app revision from before the declared topology runs with
`ProvisionTopology` on (the default), and against these rules its receiver retries provisioning
forever and never consumes, while its publisher fails on any topic it has not yet seen. Such a
revision is rolled back in only together with `Manage` restored on its rule (the runbook's one-time
cutover section, `MMCA.ADC/infra/OPERATIONS.md:300`).

The Entra path sits beside the SAS rules (`main.bicep:1882-1887`). MMCA.Common 1.313.0 signs the
transport in with a managed identity, `useEntraServiceBus` (`main.bicep:51`, default `false`)
switches the four services to it, writing `MessageBus__AzureServiceBus__FullyQualifiedNamespace` and
`MessageBus__AzureServiceBus__ManagedIdentityClientId` per app (`main.bicep:2317-2318`, `:2327-2328`,
`:2337-2338`, `:2347-2348`) and blanking `MessageBus__ConnectionString` (`main.bicep:2809`), and
`disableServiceBusLocalAuth` (`main.bicep:54`) then turns SAS off, but only when identity sign-in is
also on (`serviceBusLocalAuthOff`, `main.bicep:292`). The operator grants Azure Service Bus Data
Sender and Data Receiver per identity out of band (`scripts/security/bootstrap-identities.ps1`), the
RBAC equivalent of Send and Listen, and the SAS rules stay declared so the rollback path keeps
working.

A namespace diagnostic setting (`main.bicep:1941-1953`) forwards `OperationalLogs` to the workspace,
which records entity create/update/delete and authorization-rule changes, the management trail for
the namespace. It is deliberately narrow (`main.bicep:1935-1940`): `AllMetrics` is off (no security
signal, pure ingestion) and `RuntimeAuditLogs` is left as a follow-up because its tier support
varies and an unsupported category is rejected at deploy time, not at build time.

Integration event flows over Service Bus (documented at `main.bicep:1682-1698`):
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
locally). All four services receive `MessageBus__Provider`, `MessageBus__ConnectionString` and
`MessageBus__QueueName` (Identity `main.bicep:2808-2810`, Conference `:3078-3080`, Engagement
`:3248-3250`, Notification `:3417-3419`). Unlike the topology, adding a consumer is **not** a
code-only change: the subscription row (and, for a new event, its topic) lands in `main.bicep` in
the same change, or `BrokerTopologyBicepTests` fails.

### Azure Notification Hub (`main.bicep:1955-1980`), referenced, never deployed

The [ADR-044](https://ivanball.github.io/docs/adr/044-native-push-delivery.html) native-push fan-out
(FCM v1 and APNs) has a topology that is real in Azure but is **not created by this template**. The
namespace, the `adc-push` hub, and its `app-backend` authorization rule are all declared with the
`existing` keyword (`main.bicep:1966`, `:1970`, `:1978`), and the comment above them records why
(`main.bicep:1958-1965`): ARM PUTs on this namespace never reach a terminal state. It reports status
`Created` rather than `Active`, so a template deployment polls until the deploy job times out, hit
twice on 2026-08-24 across two API versions. The resources are therefore provisioned by hand
(`az rest`, runbook section 5) and merely referenced here.

That changes what the two parameters mean, and it is the single most misreadable part of this
template. `deployNotificationHub` (`main.bicep:160`) defaults to **true** and gates only the
*wiring*: the Key Vault connection-string secret (`main.bicep:2548-2552`), the Notification app's
`secretRef` entry (`:3348`), its three `NativePush__*` env vars (`:3441-3443`), and the same
secret and three env vars on Identity, which deletes an erased user's device installations (`:2698`, `:2867-2869`). When it is true
the hub resources must already exist, or the `listKeys()` call against the auth rule fails.
`nativePushEnabled` (`main.bicep:157`, also default true) is the second switch and only decides
the value of `NativePush__Enabled` (`:3441`, `:2867`). With the vars absent entirely, the service's own
`appsettings` default of `NativePush:Enabled=false` keeps the channel inert. The hub's Free tier
covers 500 devices and 1M pushes per month, far above conference volumes.

### Blob storage: avatars, session assets and the DataProtection key ring (`main.bicep:1983-2138`), [ADR-045](https://ivanball.github.io/docs/adr/045-managed-file-storage-and-avatars.html)

One `Standard_LRS` StorageV2 account (`main.bicep:1991-2031`) carries **three** declared containers on
the same `default` blob service. The first is the public-read `avatars` container
(`main.bicep:2067-2073`). Public read is deliberate: avatar URLs render in `<img>` tags on
anonymous-visible surfaces with no SAS plumbing, and blob names carry a random suffix so they are
not enumerable. The account sets `minimumTlsVersion: 'TLS1_2'` and `supportsHttpsTrafficOnly: true`.

Two account-level switches sit beside them. `allowSharedKeyAccess` is bound to the
`storageAllowSharedKeyAccess` parameter, default `false` (`main.bicep:2017`, parameter at `:166`),
so account-key and account-SAS access are off and RBAC is the only data-plane path. The comment
records why nothing depends on Shared Key (`main.bicep:2009-2016`): the application path is key-free
(apps get `FileStorage__ServiceUri` and `DataProtection__BlobStorageUri` as URIs and authenticate
with their managed identity), nothing in `infra/`, `scripts/` or `.github/workflows/` calls
`listKeys` on this account, the blob audit stream showed no account-key or SAS request over a 30-day
window, and the one former Shared Key consumer, the `AtlDevCon` bacpac restore, went away when that
bacpac was deleted on 2026-10-03. Template deployments of the containers are control-plane calls and
are unaffected. The rollback is the `STORAGE_ALLOW_SHARED_KEY_ACCESS` repository variable: set to
`true`, `deploy.yml` writes `storageAllowSharedKeyAccess: true` (`deploy.yml:2113`). MMCA.Store's
DataProtection storage account has the same default and the same variable
(`MMCA.Store/infra/main.bicep:47`, `MMCA.Store/.github/workflows/deploy.yml:1830-1833`). `defaultToOAuthAuthentication: true` (`main.bicep:2023`) is set unconditionally because it is
portal-scoped only: it makes Entra the default when a data-plane request states no authorization
method, without blocking explicit Shared Key callers and without touching anonymous reads of the
public containers. A third option is documented as deliberately **not** taken
(`main.bicep:2024-2028`): `networkAcls.defaultAction: 'Deny'` would break avatar rendering for every
visitor, because the container is served straight to anonymous browsers and this topology has no
VNet, private endpoint or CDN.

A blob-service diagnostic setting (`main.bicep:2045-2065`) forwards `StorageRead`, `StorageWrite`
and `StorageDelete` to the workspace, and the comment names the single event that justifies the
volume (`main.bicep:2037-2044`): this is the only place a read of `dataprotection-keys/keys.xml` can
ever be observed, so without it a key-ring theft leaves no trace at all. `StorageRead` is the
highest-volume of the three because anonymous avatar GETs dominate it, and the template names it as
the first category to drop if the log-ingestion-cap alert ever fires.

The second container is `session-assets` (`main.bicep:2083-2089`), added with the speaker
session-assets feature: the decks, handouts and archives a speaker uploads for a session. It is
public-read for the same reason as `avatars` and the comment says so plainly
(`main.bicep:2075-2082`): these files exist to be downloaded by anyone browsing the public session
page, so a SAS-per-download path would mint a token on every page render for content that is already
published. What keeps a file from being enumerable is the blob **name**,
`{eventId}/{sessionId}/{assetId}/{file}`, where `assetId` is a server-minted GUID, so knowing one
asset's URL reveals nothing about any other. Nothing personal is stored there; a speaker uploading
material is publishing it.

That container is also the reason for `sessionAssetMalwareScanning` (`main.bicep:2122-2138`), the
Microsoft Defender for Storage setting on the account, whose parameter
`enableSessionAssetMalwareScanning` defaults to **false** (`main.bicep:162-163`). The parameter
description records this as a cost decision dated 2026-10-26: the account-level plan bills about $10
per month (measured at $0.32 a day once the 30-day trial ended on 2026-10-21), yet on-upload malware
scanning never activated on this Sponsorship subscription, because it needs the subscription-level
`DefenderForStorageV2` plan that only the subscription owner can enable, so the bill bought activity
monitoring only. Setting it to `true` is meant only together with that subscription-level plan.

The resource is declared unconditionally rather than behind an `if`, with both `isEnabled` and
`malwareScanning.onUpload.isEnabled` bound to the parameter (`main.bicep:2126-2132`). The comment
gives the reason (`main.bicep:2115-2118`): deployments are Incremental, so dropping the resource
would leave a previously enabled plan running and billing, whereas declaring it always means `false`
actively writes `isEnabled: false`. When the plan is on, `capGBPerMonth: 50` (`main.bicep:2130`)
bounds the per-GB scan bill: a runaway or malicious upload burst stops scanning for the rest of the
month instead of becoming an unbounded bill. Sensitive-data discovery stays off
(`main.bicep:2133`) because the account holds published conference material and avatars, not
records to classify, and it is priced separately. With the plan off, the control on this container
is the ADR-045 upload path: format gated by magic bytes, profile photos re-encoded, and blob names
carrying an unguessable asset id (`main.bicep:162`).

The third container is `dataProtectionKeysContainer` (`main.bicep:2097-2103`), named `dataprotection-keys` and
explicitly `publicAccess: 'None'`. It holds the shared ASP.NET Core DataProtection key ring for the
two apps that mint cookies (Identity and UI), and its privacy is the whole point of declaring it
separately rather than reusing `avatars`: a key ring readable anonymously would hand out the keys
that protect every auth cookie and antiforgery token in the system. The comment above it
(`main.bicep:2091-2096`) states the failure it prevents: both apps scale out to
`conferenceScaledMaxReplicas` (2, or 4 in conference mode), and the default in-memory key ring is per
replica, so a token minted by one replica is undecryptable by another. The per-app wiring is in the Identity and UI subsections below.

The `AtlDevCon` bacpac export wrote an **undeclared** `sql-archive` container into this account
out of band. The bacpac was deleted on 2026-10-03 (`main.bicep:2014-2016`) and the container stays,
empty (`DISASTER-RECOVERY.md:25-29`). The template never manages it: do not assume the declared
containers are the whole account.

The Identity service authenticates to it with `DefaultAzureCredential` resolving the app's managed
identity (the shared apps identity by default), so there is no connection-string secret.
Control-plane ownership of the account does not grant blob writes, though, and the template declares
no data-plane role assignment (`main.bicep:2105-2114`): the deploy identity deliberately lacks
`Microsoft.Authorization/roleAssignments/write` (ADR-061), so a role assignment in the template could
never run from `deploy.yml`. `scripts/security/bootstrap-identities.ps1` owns the
`Storage Blob Data Contributor` grants instead, per identity and per container
(`infra/SQL-MANAGED-IDENTITY.md`). Until they exist, avatar uploads fail cleanly with
`FileStorage.UploadFailed` and everything else deploys.

[Rubric §11, Security] assesses credential and key handling. Encrypting the key ring at rest with a
Key Vault key is split the same way (`main.bicep:2111-2114`): the operator creates the
`dataprotection-kek` key and its Key Vault Crypto User grant once, and the template carries only the
switch-on, the `DataProtection__KeyVaultKeyUri` app setting, gated by `dataProtectionKeyVaultKeyUri`
(see the Key Vault section below). The comment states the reason blob persistence deliberately works without it: a missing or
delayed crypto grant would otherwise be able to break authentication outright, so at-rest
encryption is kept as independent hardening rather than a prerequisite. The framework side is built the same way, with the key-vault
step behind its own gate on `DataProtection:KeyVaultKeyUri`
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs:83-94`),
so the infrastructure gap and the code path agree. When that key is absent outside Development the
method logs one startup Warning naming it rather than failing (`AzureDataProtectionExtensions.cs:95-99`).

### Azure Managed Redis (`main.bicep:2140-2227`)

One shared `Microsoft.Cache/redisEnterprise` instance at the `Balanced_B0` SKU (1 GB, HA disabled,
around $13/month) with a single `default` database on port 10000, encrypted client protocol,
`OSSCluster` clustering, `VolatileLRU` eviction and both persistence modes off
(`main.bicep:2178-2221`). Volatile-only eviction is deliberate: cache entries and idempotency records
carry TTLs, and a key without a TTL must never be silently evicted (`main.bicep:2210-2211`).

Every service gets `ConnectionStrings__redis` from the vault, and three consumers activate on that
key alone with no application change (`main.bicep:2143-2154`):

1. `ICacheService` upgrades from a per-replica `MemoryCache` to `HybridCacheService`: each service
   `Program.cs` calls `AddCommonHybridCacheWhenRedisConfigured`, which puts an in-process L1, capped
   by `Cache:LocalCacheDuration` (30s default), in front of Redis as the shared L2. The
   `IdempotencyFilter`'s 24h replay records become cross-replica (with more than one replica a
   duplicate POST routed to another replica used to execute twice). Invalidation reaches Redis at
   once, but another replica's L1 may serve the old entry until its local expiry, which is the trade
   the 30-second cap bounds; single-use records (OAuth codes, reset tokens) bypass the L1.
2. `AddRedisDistributedCache` in each service `Program.cs`, conditional on the same key.
3. The Notification SignalR backplane auto-wires when the key appears, via
   `MMCA.Common.Infrastructure`'s `AddPushNotifications`.

**Credential and network posture** (`main.bicep:2157-2177`, SEC-ADC-28). The cache is reachable from
the public internet. While identity sign-in is off, its credential is the static `listKeys()`
primary key, which only the four services receive as `redis-connection-string`; the Gateway and UI
hold no Redis secret. The key can be removed with no network change: `useEntraRedis`
(`USE_ENTRA_REDIS`) first, then `disableRedisAccessKeys` (`REDIS_ACCESS_KEYS_DISABLED`) in a later
deploy, with the per-identity access-policy assignments coming from
`scripts/security/bootstrap-identities.ps1` and confirmed by its `-WhatIf` run before the flip
(`main.bicep:2161-2165`). The public endpoint stays on purpose: disabling public access on a
`redisEnterprise` cluster needs a private endpoint, and no `Microsoft.Network` resource exists in
`infra/`, so it would cut all four services off at once, and the SKU has no IP firewall-rule child
to fall back on (`main.bicep:2166-2173`). Closing it needs a VNet-injected rebuild of the Container
Apps environment first, then a private endpoint (`main.bicep:2174-2177`).

The `OSSCluster` clustering policy is worth noting alongside the `revision-activation-failed` alert
above: this is the resource whose readiness interaction silently pinned production to an old
revision for four days in 2026-08 (`deploy.yml:2301-2305`).

### Container Apps environment (`main.bicep:2229-2264`)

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

All six container apps share one managed environment, which means they share the same virtual
network, the same Log Analytics sink for container-level logs (stdout/stderr) and platform system
logs, and the same internal DNS resolution. An app can reach another by its Container App name (e.g.
`http://adc-prod-identity`) because the ACA environment's internal DNS resolves Container App
names as hostnames within the environment.

The environment also carries the transport-encryption settings (`main.bicep:2251-2262`):
`peerTrafficConfiguration.encryption.enabled` follows `peerTrafficEncryptionEnabled` (default
`true`, so in-environment calls, the Gateway's calls to the services and the h2c gRPC calls between
them, are TLS encrypted by the platform), and `peerAuthentication.mtls.enabled` follows
`peerMtlsEnabled` (default `false`). Each has a repository variable as its rollback or switch-on, so
neither change needs a code change (see the deployment parameters section above).

### UAMI and ACR credential model (`main.bicep:2266-2302`)

[Rubric §11, Security] assesses credential handling as one of its primary axes.

```bicep
resource appsIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@…' existing = {
  name: 'adc-prod-apps-identity'
}

var acrRegistry = {
  server: acr.properties.loginServer
  identity: appsIdentity.id    // pull via UAMI, no admin password
}
```

`appsIdentity` is a User-Assigned Managed Identity (UAMI) bootstrapped out-of-band (one-time admin
operation) with `AcrPull` on the registry and `Key Vault Secrets User` on the vault. The Bicep
template only *references* it (`existing` keyword, `main.bicep:2271-2273`), not creates it, because
the deploy identity (also a UAMI, used by GitHub Actions via OIDC) has `Contributor` but not
`Microsoft.Authorization/roleAssignments/write` (`main.bicep:2266-2270`), creating role assignments
requires elevated permissions deliberately withheld from the CI identity.

Each container app declares one identity symbol of its own, `identityAppMi`, `conferenceAppMi`,
`engagementAppMi`, `notificationAppMi`, `gatewayAppMi` or `uiAppMi` (`main.bicep:2275-2302`). All six
are `existing` identities that resolve to the shared `appsIdentity` by default and to the app's own
`adc-<env>-<app>-mi` identity when `usePerAppIdentities` is true. The per-app identities and every
grant they need are created by the operator with `scripts/security/bootstrap-identities.ps1`, for the
same role-assignment reason (`main.bicep:2278-2282`). Identity, for example (`main.bicep:2669-2674`):

```bicep
identity: {
  type: 'UserAssigned'
  userAssignedIdentities: { '${identityAppMi.id}': {} }
}
```

This makes the UAMI the app's runtime identity. At startup, when the host reads the vault as a
configuration source, it authenticates via the UAMI, no connection strings, no certificates,
no long-lived secrets in the container environment. Image pull from ACR works the same way: the
ACA environment presents the UAMI's credentials to ACR when pulling, replacing what would
otherwise be an admin-user password stored in a Container App secret.

The GitHub Actions deploy identity authenticates to Azure via **OIDC** (`deploy.yml:1785-1790`, and
the same block in the `foundation` and `build-images` jobs at `deploy.yml:1487-1492`, `:1562-1567`):
```yaml
- name: Log in to Azure
  uses: azure/login@v3
  with:
    client-id: ${{ secrets.AZURE_CLIENT_ID }}
    tenant-id: ${{ secrets.AZURE_TENANT_ID }}
    subscription-id: ${{ secrets.AZURE_SUBSCRIPTION_ID }}
```

No `client-secret` is present, this is the OIDC federated credential flow: GitHub's OIDC
provider issues a short-lived JWT for the workflow run, Azure AD validates it against the
registered federation, and issues a scoped access token that expires when the workflow ends. There
are zero long-lived Azure credentials in the repository.

One non-obvious constraint: `environment: production` on a job is **required for the OIDC login
itself**, not just for approval gates. The federated identity credential's subject is
`repo:ivanball/ADC:environment:production`, so a job without it presents
`repo:ivanball/ADC:ref:refs/heads/main` instead and `azure/login` fails with AADSTS700213
(`deploy.yml:1466-1472`, which also names the MMCA.Store run that proved it). Every job that runs
`azure/login` therefore declares it, including `cost-guard.yml`'s read-only surge check
(`cost-guard.yml:50-51`).

### Key Vault and runtime secrets (`main.bicep:2352-2660`), [ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)

```bicep
resource keyVault '…/vaults@…' existing = {
  name: 'adckv${resourceToken}'
}
```

**Every production secret lives in Key Vault and reaches a Container App as a reference, never as a
value.** Key Vault is bootstrapped out-of-band like the identity: the template declares it `existing`
(`main.bicep:2363`) and then writes twenty-one secret child resources into it
(`main.bicep:2505-2660`). Each Container App references them by Key Vault URI through its own
identity symbol (`main.bicep:2688-2701` on Identity):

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
consume them only through `secretRef` (for example `main.bicep:2733`, `:3037`, `:3195`, `:3381`,
`:3595`). At runtime ACA fetches the current secret version via the UAMI's Key Vault Secrets User
role, meaning a secret rotation only requires updating the Key Vault secret, no Bicep re-deployment,
no app restart.

Secrets stored in Key Vault (`main.bicep:2505-2660`), nineteen unconditional plus one gated:
- Per-service SQL connection strings (4): `kvIdentitySqlConn`, `kvConferenceSqlConn`,
  `kvEngagementSqlConn`, `kvNotificationSqlConn` (`main.bicep:2505-2524`)
- Per-service Service Bus connection strings (4), one per SAS rule rather than one shared
  namespace credential: `kvIdentityServiceBusConn`, `kvConferenceServiceBusConn`,
  `kvEngagementServiceBusConn`, `kvNotificationServiceBusConn` (`main.bicep:2528-2547`)
- `kvRedisConn` (`:2553`)
- the notification-hub connection string, the one conditional secret, written only when
  `deployNotificationHub` is true (`main.bicep:2548`)
- `kvRsaPrivate`, `kvRsaPublic` (`:2558`, `:2563`), both always real values because the
  parameters are required
- `kvRsaPreviousPublic` (`:2572`), the outgoing public key during a rotation, written as the literal
  `unused` otherwise so the per-secret grant always has a secret to target (`main.bicep:2568-2571`)
- `kvGrpcServiceTokenSigningKey` (`:2582`, vault name `Grpc--ServiceToken--SigningKey` at `:2584`),
  also always real because its parameter is required
- `kvSmtpPassword` (`:2619`), `kvSyntheticTrafficSecret` (`:2626`), `kvTrustedCallerSecret`
  (`:2636`), `kvGitHubOAuthSecret` (`:2641`), `kvGoogleOAuthSecret` (`:2646`),
  `kvAppleOAuthPrivateKey` (`:2651`), `kvAnthropicKey` (`:2656`; still named `anthropic-api-key`,
  and fed from `aiApiKey`)

The origin-signing key is the one vault secret the template only references. `kvOriginSigningKey`
is `existing` (`main.bicep:2609-2612`) because the key is generated by `deploy.yml` and never passes
through a parameter or a repo secret (`main.bicep:2592-2600`). It keys an HMAC over the identity every
background hop restores (a broker message, an outbox row, an internal-command row), so a party that
can write to the Service Bus namespace or a service database cannot run a handler as a user or
permission set it picks (`main.bicep:2587-2590`). The four services share ONE key, because a service
holding a different one fails every origin from the others (`main.bicep:2590-2592`). Each references
it as the `origin-signing-key` secret (`main.bicep:2692`, `:3001`, `:3167`, `:3344`) and receives
`originSigningEnv` (`main.bicep:2613-2618`; spliced at `:2714`, `:3022`, `:3180`, `:3360`): key id
`adc1`, `Mode` `Enforce`, and a fixed `EnforceAfterUtc` of `2026-12-12T18:00:00Z`
(`main.bicep:2606-2608`). Until that instant an unsigned or failed origin still runs with one
Warning, so rows the previous version wrote drain; from it they are refused, with no restart and no
second deployment. It is a literal, never `utcNow()`, which would reopen the grace window on every
deployment (`main.bicep:2601-2605`). Under `usePerAppIdentities` a grant needs the secret to exist,
so before the first deploy that references it an operator creates the key and runs
`bootstrap-identities.ps1`, whose per-app `Secrets` lists now carry `origin-signing-key-adc1`
(`scripts/security/bootstrap-identities.ps1:89-90`, `:94-95`, `:99-100`, `:105`). The script
reads role assignments straight from ARM with an az access token rather than through `az rest` or
`az role assignment`, because on Windows `az` is `az.cmd` and cmd.exe drops the `&` in the filter
(`scripts/security/bootstrap-identities.ps1:117-138`).

One more vault-scoped resource sits with them. `keyVaultDiagnostics` forwards the
vault's `AuditEvent` category to the workspace, so a secret read is attributable in the same place
the ACR, Service Bus, blob and SQL audit streams land, and also writes a year-long copy to
`auditArchiveStorage[0]` (`main.bicep:2457-2459`; see the archive section below). The `dataprotection-kek` RSA key that would
encrypt the DataProtection key ring at rest is not declared: an operator creates it once
(`main.bicep:2498-2504`). It is the first of three independently reversible steps: create the key,
run `bootstrap-identities.ps1 -IncludeDataProtectionKek` for the Key Vault Crypto User grant (a
role-assignment write the deploy identity deliberately lacks), and only then set the
`DATA_PROTECTION_KEY_VAULT_KEY_URI` repository variable, which `deploy.yml` maps to
`dataProtectionKeyVaultKeyUri` (`main.bicep:175`, `deploy.yml:2153-2154`) and which injects
`DataProtection__KeyVaultKeyUri` on Identity and the UI. The same comment records production
carrying that variable since 2026-09-07. With the URI set and the role missing, both hosts fail to
wrap the key ring and authentication breaks, which is why the switch-on is separate from the key.
MMCA.Store keeps a template switch for the key instead, `createDataProtectionKeyVaultKey`
(`MMCA.Store/infra/main.bicep:142`), mapped from the `CREATE_DATA_PROTECTION_KEY_VAULT_KEY`
repository variable (`MMCA.Store/.github/workflows/deploy.yml:1843-1845`).

The composite strings (Redis, Service Bus, and the four SQL connection strings) are assembled at
deploy time from `listKeys()` results and the SQL server FQDN, and written straight into the vault,
so the assembled value never lands in app configuration at all.

All `@secure()` parameters that arrive as `''` (empty) are stored as `'unused'` rather than empty
string, because Key Vault rejects empty-string secret values. The application code never reads a
`'unused'` value: the `hasGitHubOAuth`, `hasAppleOAuth`, `hasSyntheticTrafficSecret` and similar
flags control which `secrets` entries and env vars are injected into each container, so the
`'unused'` placeholder is never reachable by running code. The cost is that the vault is a poor
inventory: an `unused` secret is indistinguishable from a configured one, and only an app's
`secrets` list says which credentials are actually live.

**The two front-door apps hold almost nothing, and both hold it conditionally.** The UI's whole
`secrets` array is one entry behind `hasTrustedCallerSecret` (`main.bicep:3708-3710`): the
trusted-internal-caller key it presents to the Gateway on its server-side calls. Those calls all
leave from one container address, so without the exemption the Gateway's per-IP rate-limit window
would collapse the whole site into a single partition (`main.bicep:3705-3707`). The Gateway holds
the two rate-limiter keys and nothing else, unioned rather than kept as one conditional array so
either can be present on its own (`main.bicep:3532-3544`): the synthetic-traffic bypass key
(`:3536-3538`) and the same trusted-caller key from the other end (`:3541-3543`), both resolved
through the shared identity. A pure YARP proxy needs no credential to forward a request; it needs
one only to recognise the monthly capacity proof's bypass header and its own front end.

**Both role assignments are bootstrapped out of band, deliberately.** The deploy identity holds Key
Vault Secrets Officer to write the values; the apps hold Key Vault Secrets User to read them; the
vault and both grants are created outside the template because the deploy principal has Contributor
without `Microsoft.Authorization/roleAssignments/write` (`main.bicep:2355-2358`). A template that
created its own role assignments would need exactly the permission the deployment deliberately does
not have. The trade-off is stated in the ADR: one shared identity means any app carrying it can read
**every** secret in the vault, not only the ones its own `secrets` list names, and the template
cannot report that a grant is missing.

**The same grant also backs a second, different consumption path.** Alongside the platform-resolved
`keyVaultUrl` secret references above, every app carries `KeyVault__Uri`
(`main.bicep:2833` Identity, `:3088` Conference, `:3258` Engagement, `:3435` Notification, `:3589`
Gateway, `:3745` UI), set to the vault URI under the shared identity and to empty under
`usePerAppIdentities`. Set, it turns the vault into an ASP.NET Core **configuration source**:
`MMCA.Common.Azure.Startup`'s `AddAzureKeyVaultConfiguration`
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs:80`) is a
no-op without the key, and with it the host reads the vault
synchronously at startup through `DefaultAzureCredential`. The Gateway is in that list as well, and
the template comment names all six deployables (`main.bicep:2359-2362`). The two paths differ in
who resolves the value: the platform does it for `secretRef` entries, the host process does it for
the configuration source, and both authenticate as the shared `appsIdentity`, which holds Key Vault
Secrets User on the vault. A per-app identity holds per-secret grants instead (`main.bicep:2279`),
which is why the configuration source is off for it. Secret names use a double dash for the configuration separator, so the existing
single-dash secrets arrive as flat keys and shadow nothing the container already sets
(`main.bicep:2829-2832`).

That startup read is why `AZURE_CLIENT_ID` is on all six apps (`main.bicep:2825` Identity, `:3087`
Conference, `:3257` Engagement, `:3434` Notification, `:3588` Gateway, `:3742` UI), not only on
Identity, where it was introduced for avatar blob access. Each app carries only that identity, and
the ACA identity endpoint needs that identity **named**, so without the pin `DefaultAzureCredential`
fails the startup vault read rather than falling back.

**The staged SQL auth completed its migration, but only the staging is visible in source.**
`useManagedIdentitySql` (`main.bicep:36`) defaults to `false` and selects one of two auth segments
for the shared connection string base (`main.bicep:277-281`): either
`Authentication=Active Directory Managed Identity;User Id=<apps identity client id>` with no
password at all, or `User ID=...;Password=...`. Reading the template alone suggests every
app-to-database string still carries a login and password (`main.bicep:277`), and that is what a
fresh environment gets. It is not what ADC production runs. The deployed value comes from a
repository variable: `deploy.yml:1837` reads `vars.USE_MANAGED_IDENTITY_SQL`, and
`deploy.yml:2070-2073` rewrites the parameter to `true` when it is set. The runbook states the
result as an operational fact in two separate triage paths (`OPERATIONS.md:81`, `:379-381`):
production SQL is passwordless managed identity, so an operator connects as an identity the server
knows, and a single service failing SQL is a missing database user before it is anything else. The
migration runs in three stages, all driven by repository variables that are absent by default:
supply the Entra admin (`deploy.yml:2055-2066`), run the per-database external-provider grants by
hand, then set `USE_MANAGED_IDENTITY_SQL=true` (`deploy.yml:2070-2073`). Because the Entra admin is
additive and the flag defaults off, stage 1 changes nothing observable and a bad flip rolls back by
the same one parameter. Whether a given deployment has already set that variable is not determinable
from source.

**Where the other repos stand.** MMCA.Store implements the identical Key Vault model with its own
identity (`mmca-prod-apps-identity`, `MMCA.Store/infra/main.bicep:1876-1877`) and sixteen vault secrets
written by its template (`MMCA.Store/infra/main.bicep:2060-2152`).
MMCA.Common ships the shape as a compile-only reference sample under `samples/deployment/`, not a
deployment: it creates an RBAC-authorized vault (`MMCA.Common/samples/deployment/main.bicep:100`,
`:107`), attaches the identity for both ACR pull and secret reads, composes the SQL connection string
from the server and database it just declared, authenticating as the app UAMI
(`Authentication=Active Directory Managed Identity`, so no SQL password enters the secret) (`:172`), writes it into that vault as the
`sql-conn` secret (`:174-178`), declares it on the Container App as a `keyVaultUrl` + UAMI reference
(`:272`) and consumes it through `secretRef` (`:284`), which is the same end-to-end shape ADC runs.
Its own header note records the two out-of-band grants that make it work: Key Vault Secrets Officer
for the deploy principal to write the secret, Key Vault Secrets User for the app UAMI to read it
(`:168-171`). Worth knowing before trusting the sample as a template, though: CI only runs
`az bicep build` over it, and a `secretRef` naming a secret that no `secrets` array declares
type-checks clean and fails only at ARM submit time, which is exactly the defect this file carried
until 2026-09-05. MMCA.Helpdesk has no `infra/` directory and no deploy workflow at all (its
`.github/workflows/` holds `ci.yml`, `release-templates.yml`, and the two Claude workflows), so
there is nothing there to adopt.

### Security audit log archive (`main.bicep:2367-2445`, `:2469-2496`)

The workspace keeps 30 days of interactive retention (`foundation.bicep`), too short to scope a
slow-burn compromise noticed weeks later. `securityAuditTableRetention` (`main.bicep:2488-2496`)
sets `totalRetentionInDays: 365` (`main.bicep:2493`) on each table in `securityAuditTableNames`
(`main.bicep:2485-2487`), and only when `enableSecurityLogArchive` is true. It does not send
`retentionInDays`, so the interactive window keeps following the workspace default and days 31 to
365 sit in the archive tier, reached through a search job or restore and billed per GB stored, far
below interactive retention (the comment block at `main.bicep:2469-2484`). The list holds exactly
one table, `StorageBlobLogs` (the avatar and key-ring account's read, write and delete log). The
classic tables that also carry audit streams (`AzureDiagnostics` for Key Vault, the SQL audit and
Service Bus, plus the two container app log tables) are deliberately absent: Azure refused them on
2026-12-04 until they are migrated, and one refused table fails the whole deployment, which is also
why the parameter defaults off and the pipeline turns it on only through the
`ENABLE_SECURITY_LOG_ARCHIVE` repository variable (`deploy.yml:2143-2146`). Whether that variable is
set in the repository is Not determinable from source.

The Key Vault and SQL audit get their year a different way, unconditionally. Their diagnostic
settings also write to dedicated storage accounts that keep every log blob for 365 days and then
delete it (`main.bicep:2367-2377`). `auditArchiveAccounts` (`main.bicep:2383-2394`) declares TWO,
because a diagnostic setting writes only to storage in its source's region (the 2026-12-06 deploy
failed on "Resources should be in the same region"): index 0 in `location` for the vault, index 1 in
`sqlLocation` for the SQL server and per-database audit (`main.bicep:2379-2382`). The settings point
at them: `keyVaultDiagnostics` at index 0 (`main.bicep:2459`), and `sqlAuditDiagnostics` and
`auditTrailDiagnostics` at index 1 (`main.bicep:1511`, `:1649`). `auditArchiveStorage`
(`main.bicep:2395-2411`) is Cool tier, Shared Key off and OAuth by default, and
`auditArchiveLifecycle` (`main.bicep:2413-2445`) deletes append and block blobs 365 days after their
last write (`main.bicep:2434`). Two choices are deliberate. The accounts are separate from
`avatarStorage` and no app identity holds a data-plane role on them, so a compromised app cannot
rewrite its own audit trail (`main.bicep:2371-2373`). Shared Key is off even though Microsoft does
not document whether Azure Monitor's storage writer needs it, so the runbook asks the operator to
confirm the `insights-logs-*` containers appear after a deploy that touches the accounts
(`main.bicep:2373-2377`, `MMCA.ADC/infra/OPERATIONS.md:1083`). The Service Bus operational logs and
the container console and system logs stay at 30 days (`main.bicep:2482-2484`).

[Rubric §30, Compliance/Privacy] assesses whether audit evidence is retained long enough to
support an investigation; this resource keeps a year of storage access history at archive-tier
cost, and records in the template itself which tables are excluded and why.

### Container Apps, the six deployables

Six `Microsoft.App/containerApps` resources are declared in `main.bicep`. They share structural
patterns but differ in ingress transport, probe port, and environment variables. At baseline
**all six run at 0.25 vCPU / 0.5 Gi**; in conference mode five of them grow and Notification keeps
the baseline (`main.bicep:222-251`).

#### Common structural patterns

All six apps (`main.bicep:2665`, `:2974`, `:3141`, `:3307`, `:3511`, `:3681`) share:

- one user-assigned identity, the app's own identity symbol (`main.bicep:2285-2302`), which resolves
  to the shared UAMI unless `usePerAppIdentities` is true.
- `activeRevisionsMode: 'Single'` (`main.bicep:2678`, `:2987`, `:3154`, `:3320`, `:3524`, `:3694`),
  one active revision at a time; new deploys create a new revision and traffic flips atomically
  rather than gradually. This is exactly what the post-deploy revision-activation gate asserts:
  the newest revision must be Healthy, Running and holding `trafficWeight` 100
  (`deploy.yml:2296-2298`).
- `tags: union(commonTags, { service: '<name>' })` on **all six** (`main.bicep:2667`, `:2976`,
  `:3143`, `:3309`, `:3513`, `:3683`): the shared cost tags plus the one dimension that splits the
  bill by deployable (`main.bicep:255-257`). `CostTagConventionTests`
  (`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Governance/CostTagConventionTests.cs:10`)
  pins the tag on every container app and on the database loop.
- A 0.25 vCPU / 0.5 Gi baseline on **all six**, the smallest Container Apps allocation, expressed
  through the conference variables: `conferenceIdentityResources` on Identity (`main.bicep:2711`),
  `conferenceScaledResources` on Conference, Engagement, the Gateway and the UI (`main.bicep:3019`,
  `:3177`, `:3559`, `:3717`), and a literal `{ cpu: json('0.25'), memory: '0.5Gi' }` on Notification
  (`main.bicep:3357`), the one app the surge leaves alone. Conference and the Gateway were the last
  two at 0.5 vCPU / 1 Gi and were right-sized on 2026-09-02 from measured production utilization;
  the two comments carry the measurements and the revert instruction.
- An `http-scale` rule at 50 concurrent requests on **all six** apps, with replica bounds that depend
  on the role. The three database-owning services use `minReplicas: 1` with
  `maxReplicas: conferenceScaledMaxReplicas` (`main.bicep:2966`, `:3133`, `:3299`); Notification keeps
  a literal `maxReplicas: 2` (`main.bicep:3499`); the Gateway uses `conferenceFrontDoorMinReplicas` and
  `conferenceScaledMaxReplicas` (`main.bicep:3658-3659`); and the UI raises its floor to the ceiling in
  conference mode (`main.bicep:3809-3810`). At baseline that is 1 to 2 replicas everywhere, which is
  what makes `cost-guard.yml`'s single `BASELINE_MAX_REPLICAS` of 2 a meaningful whole-fleet
  assertion. `minReplicas: 1` prevents scale-to-zero (which would destroy Blazor Server circuits and
  outbox in-flight messages); HTTP scale-out at 50 concurrent requests gives the headroom needed for
  a conference-day load (historically about 67 peak concurrent). The UI floor has its own reason
  (`main.bicep:3805-3808`): a scale-in kills the Blazor Server circuits on the removed replica, so
  for the conference window the UI never scales in mid-day. Notification used to be capped at 1 and
  no longer is: the comment above its scale block (`main.bicep:3480-3498`) records the two conditions
  that make more than one replica safe (a WebSockets-only client that skips negotiate, so no sticky
  session is needed, and `TwoReplicaHubFanOutTests` in
  `Tests/Integration/MMCA.ADC.CrossService.IntegrationTests`, which boots two Notification replicas
  against one Redis container nightly over that same transport), states that deleting or skipping the
  test or going back to negotiate puts the cap back to 1, and explains why it stays off the conference
  ceiling: the hub sat at 0.03 cores in the 2026-10-03 rehearsal.
- `ASPNETCORE_ENVIRONMENT: 'Production'`, switches ASP.NET Core to the production configuration,
  which among other things disables the OpenAPI endpoint (it is only mapped outside Production per
  the ADC CLAUDE.md).
- `ApplicationSettings__DatabaseInitStrategy: 'Migrate'` on the four database-owning services
  (`main.bicep:2783`, `:3066`, `:3223`, `:3402`), each service auto-applies its own database's
  pending migrations at startup as the **sole migrator**. `deploy.yml` deliberately has *no*
  separate `sqlcmd` migration step (a backstop would race the container's startup `Migrate()`,
  which is exactly what wedged MMCA.Store's first per-service deploy). Every replica of a service
  runs that migration at startup, and EF Core serializes concurrent replicas with an `sp_getapplock`
  migrations lock, so a second replica is safe and `minReplicas: 1` is a cost floor rather than a
  race guard (`main.bicep:1557-1558`). The build-time
  EF model-drift gate (`deploy.yml:602-628`) still guarantees a migration exists for every model
  change, across all four migrations projects.
- `RateLimiting__Distributed: 'true'` on the four back-end services (`main.bicep:2769`, `:3057`,
  `:3215`, `:3394`). Once a service can run more than one replica, a per-replica fixed window
  multiplies the effective budget by the replica count; this switch makes the global, per-user and
  hub windows Redis-backed so one budget is shared, and a Redis outage fails those windows open,
  logged per partition (`main.bicep:2761-2768`). The `auth-ip` policy is shared too: with
  `Distributed` on and a Redis client registered, every Identity replica counts one client IP
  against one allowance, and a Redis fault falls back to a per-instance count rather than failing
  open, because a login throttle that fails open is worse than a local one
  (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/WebApplicationBuilderExtensions.RateLimiting.cs:318-341`,
  `countLocallyOnRedisFault: true` at `:340`). The comment above this key and the conference-mode
  block on Identity say the same (`main.bicep:2761-2768`, `:2909-2913`): only the gateway limiters
  remain per replica, so their effective limits still scale with replica count.
- `RateLimiting__AnonymousPermitLimit: '0'` on the same four (`main.bicep:2776`, `:3059`, `:3217`,
  `:3396`), which turns off MMCA.Common's anonymous per-address window (300 a minute by default).
  Their ingress is internal, so every request arrives from the Gateway or a peer service, and a window
  keyed on that address would count every visitor as one client; the Gateway meters anonymous traffic
  per visitor at the edge instead (`main.bicep:2770-2775`).
- `InternalCommands__LeaseSeconds: '900'` on Engagement (`main.bicep:3207`), as on Conference: a
  roster import attempt may run up to its 10-minute timeout, so the 300-second default claim lease
  could expire mid-attempt and let a second replica re-claim the row (`main.bicep:3203-3206`).
- `Outbox__PollingIntervalSeconds: '300'` (`main.bicep:2745`, `:3043`, `:3201`, `:3387`), the outbox
  signal + smart wait in MMCA.Common ≥ 1.50.0 delivers real messages in ~5 seconds regardless of the
  poll interval; the 300-second poll only governs idle polling. This cuts App Insights SQL dependency
  telemetry that would otherwise flood the workspace around the clock (the
  `OutboxPollFilterProcessor` suppresses the poll spans from App Insights per the memory note
  `project_outbox_cost_optimization.md`). The runbook turns the same number into a triage
  instruction: allow five minutes before concluding a manual outbox reset did not take
  (`OPERATIONS.md:243-244`).
- `Outbox__DeadLetterRetentionDays: '30'` on the four database-owning services (`main.bicep:2736`,
  `:3040`, `:3198`, `:3384`; Gateway and UI own no database and therefore no outbox). A
  dead-lettered row (retries exhausted, never delivered) keeps `ProcessedOn` null forever, so the
  processed-row sweep never reaches it and it stays in the pending index that every poll re-scans.
  `OutboxCleanupService` purges those rows on their own window, falling back to `RetentionDays`
  (default 7) when the key is `0`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Administration/OutboxCleanupService.cs:66-71`,
  `Administration/OutboxSettings.cs:77`, `:130`). Setting 30 in production deliberately keeps a failed
  payload longer than a delivered one: four weeks to diagnose or replay it by hand before the row
  is abandoned.
- `Scheduler__PollingIntervalSeconds: '300'` on Identity, Conference and Engagement only
  (`main.bicep:2756`, `:3051`, `:3209`), the same reasoning as the outbox interval applied to the
  scheduled-job runner: it smart-waits until the earliest due job, so the interval only bounds an
  idle sleep, and the 30-second default woke every runner twice a minute per database for nothing.
  Notification does not get the key because it runs no scheduler: `Scheduler:Enabled` is `true` in
  exactly the three services that do
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:66-67`,
  `MMCA.ADC.Conference.Service/appsettings.json:79-80`,
  `MMCA.ADC.Engagement.Service/appsettings.json:102-103`), and the Notification service declares no
  `Scheduler` section at all. The template's own note says the same
  (`main.bicep:2752-2755`): the audit-trail cleanup job runs daily, which is what the interval
  paces.
- `InternalCommands__PollingIntervalSeconds: '60'` on Identity (`main.bicep:2751`), the ADR-114
  internal-command runner, and the one interval deliberately set *below* the default. A row
  scheduled outside a transaction is signalled the moment it is written, and one enrolled in a
  transaction is signalled once that transaction commits, so the interval mainly bounds the retry
  of a failed row (`main.bicep:2746-2750`); 60 seconds keeps a deferred account or blob operation
  from sitting for five minutes, and the idle cost is one small indexed query per minute per
  database (`main.bicep:2749-2750`).
- `ConnectionStrings__redis` from Key Vault on all four services (`main.bicep:2760`, `:3055`,
  `:3213`, `:3392`), which is the single key that turns on the distributed cache, cross-replica
  idempotency, and the SignalR backplane.
- `MessageBus__Provider: 'AzureServiceBus'` + `MessageBus__ConnectionString` from Key Vault (blank
  when `useEntraServiceBus` is on), plus `MessageBus__QueueName` and
  `MessageBus__ProvisionTopology: 'false'`, select MMCA.Common's native Azure Service Bus transport
  at startup against the Bicep-declared topology (Identity `main.bicep:2808-2813`; see the Service
  Bus section). Locally the AppHost injects `WithBroker(rabbit)` for RabbitMQ instead.
- `HealthProbe__Port`, a dedicated HTTP/1.1 listener that `Program.cs` adds when the key is set, and
  the target of all three probes on the four services (see below).

Three of the four services also carry
`Authentication__JwtBearer__RequireHttpsMetadata: 'false'` (`main.bicep:3065` Conference, `:3222`
Engagement, `:3401` Notification), and the template explains why in the comment directly above each
one (`main.bicep:3062-3064`, `:3219-3221`, `:3398-3400`). Their JWKS `Authority` is the ACA
**internal-ingress h2c URL** for Identity, `http://adc-prod-identity` (`:3061`, `:3218`, `:3397`):
TLS terminates at the platform edge, so traffic inside the environment is cleartext, and the
framework's secure-by-default HTTPS metadata requirement would otherwise reject that discovery
fetch outright. Identity itself does not carry the key because it issues the tokens rather than
validating them against a remote authority, and the Gateway does no JWT validation at all.

[Rubric §17, DevOps & Deployment] specifically calls out environment parity. The same six
services that run under Aspire locally also run as Container Apps in production, with the
transport switch (`RabbitMQ → AzureServiceBus`), the SQL location switch (`localhost SQL container
→ Azure SQL`), and the secret management switch (`environment variable → Key Vault URI`) all being
configuration differences, not code differences. Application code is identical in both environments.

#### Ingress transport choices

Two distinct transport configurations appear across the six apps:

**HTTP/2 cleartext (`transport: 'http2'`, `allowInsecure: true`)**: used by Identity, Conference,
and Engagement (`main.bicep:2679-2686`, `:2988-2995`, `:3155-3162`). These three
services run Kestrel in `Http2`-only on cleartext (h2c prior knowledge), which is required for
cross-service gRPC: Kestrel cannot negotiate HTTP/2 via ALPN without TLS, and internal ACA
service-to-service traffic does not pass through the TLS terminator. `allowInsecure: true` is
required here because h2c is technically cleartext HTTP/2, it is not "insecure" in the
architectural sense (traffic stays within the ACA virtual network) but the field name is misleading.
The operational consequence is in the runbook (`OPERATIONS.md:803-806`): probe these three with
`--http2-prior-knowledge`, because a default HTTP/1.1 `curl` reports a failure that is not there.

**HTTP/1.1 (`transport: 'http'`)**: used by Notification, Gateway, and UI. Notification runs
Kestrel in `Http1AndHttp2` because SignalR's WebSocket transport begins with an HTTP/1.1 Upgrade
handshake (`main.bicep:3324-3325` comment). Gateway and UI use HTTP/1.1 because they are the external
entry points (`main.bicep:3524-3530`, `:3694-3700`; Blazor Server also uses WebSocket upgrade from
HTTP/1.1, `main.bicep:3678-3680` comment).

Notification carries a third shape on top: `additionalPortMappings` exposes an internal-only TCP
port 8081 (`main.bicep:3331-3337`) for the cleartext h2c gRPC ingress (`LiveChannelPush`). TCP
passthrough is what sidesteps the envoy HTTP/1.1-versus-HTTP/2 conflict, because the main ingress
must stay `http` for WebSockets while gRPC needs end-to-end HTTP/2 (the
[ADR-012](https://ivanball.github.io/docs/adr/012-grpc-host-transport.html) mixed-transport
profile).

#### Probes on a dedicated HTTP/1.1 listener

Kestrel in HTTP/2 prior-knowledge mode rejects the platform's HTTP/1.1 `httpGet` probe with
`GOAWAY HTTP_1_1_REQUIRED`, which would fail the liveness check and cause a reboot loop. Rather than
degrading the three h2c services to port-only `tcpSocket` probes, each service opens a
**dedicated HTTP/1.1 probe listener** that is not exposed via ingress: `HealthProbe__Port: '8081'`
on Identity, Conference and Engagement (`main.bicep:2729`, `:3035`, `:3193`) and `'8082'` on
Notification (`main.bicep:3377`, because 8080 and 8081 are already the ADR-012 pair). ACA probes may
target a port that ingress does not publish, so all six apps use `httpGet` probes and all six carry
the same three (`main.bicep:2938-2963` Identity, `:3105-3130` Conference, `:3271-3296` Engagement,
`:3452-3477` Notification, `:3622-3654` Gateway, `:3776-3801` UI), with one deliberate difference in
where the Gateway's readiness probe points:

| Probe | Path | Cadence | Semantics |
|---|---|---|---|
| `startup` | `/alive` | `initialDelaySeconds: 5`, `periodSeconds: 5`, `timeoutSeconds: 3`, `failureThreshold: 30` | up to 150s for a cold container to answer at all |
| `liveness` | `/alive` | `periodSeconds: 30`, `timeoutSeconds: 3`, `failureThreshold: 3` | self-only, so a SQL outage never restarts the container |
| `readiness` | `/health/ready` (Gateway: `/alive`) | `initialDelaySeconds: 3`, `periodSeconds: 30`, `timeoutSeconds: 6` (Gateway: `3`), `failureThreshold: 3` | warmup gate plus the DB-aware `AddSqlServer` check (Gateway: self-only, see below) |

The readiness timeout is the one probe value that differs by path: 6 seconds on the five apps whose
readiness runs `/health/ready` (`main.bicep:2959`, `:3126`, `:3292`, `:3473`, `:3797`), 3 seconds
everywhere else, including the Gateway's `/alive` readiness probe (`main.bicep:3650`). The longer
budget sits only on the probe that runs a database round trip; the self-only `/alive` probes keep
the shorter one. The template carries no comment giving the specific reason for 6 seconds over 3
(see the last section).

The liveness/readiness split is the load-bearing part (`main.bicep:2929-2931`): `/alive` checks the
process only, so a database outage does not trigger a restart loop, while `/health/ready` fails when
a replica cannot reach its database, pulling it out of rotation instead of letting it serve 500s.
Readiness is also gated on `WarmupHostedService` completing (OIDC discovery fetched), so ACA holds
back user traffic until the replica is warm. Gateway and UI probe their own 8080 (`main.bicep:3622-3654`,
`:3776-3801`) because their Kestrel accepts HTTP/1.1 directly.

**The Gateway's readiness probe targets `/alive`** (`main.bicep:3638-3654`). `/alive` makes no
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

**Readiness runs every 30 seconds, not every 10, and that is a telemetry-cost decision**
(`main.bicep:2932-2937`). The DB-aware readiness check issues a SQL `SELECT 1` per probe, and
neither the probe request nor its dependency row is sampled, so a 10-second period cost 360 request
rows plus 360 dependency rows per app per hour of App Insights ingestion, on six apps, forever.
`failureThreshold` stays at 3, so the honest trade is stated in the comment: an unhealthy replica
now leaves rotation within about 90 seconds instead of 30. That is acceptable precisely because
readiness is not the paging signal, `/alive` (liveness, also 30s) and the outside-in availability
test are. Startup probing is untouched at 5 seconds, because startup latency is what a deploy
actually waits on.

Readiness is powerful enough to be dangerous, which is the lesson the `revision-activation-failed`
alert encodes: an over-broad readiness check does not take the fleet down, it silently prevents new
code from ever taking traffic. The runbook's guidance on that alert is to look at `/health/ready`
on the named app first, since an untagged infrastructure health check gating readiness is the usual
cause (`main.bicep:722`).

#### Service Discovery (`services__<name>__http__0`)

Aspire's service discovery convention uses env vars of the form `services__<service-name>__http__0`
to resolve service endpoints. In production these point at internal ACA hostnames:

- Gateway -> all four services: `conference` (`main.bicep:3579`), `identity` (`:3580`),
  `engagement` (`:3581`), `notification` (`:3582`), each as `http://${<app>.name}`
- Conference -> `services__engagement__http__0 = http://${prefix}-engagement` (`main.bicep:3073`)
  (using the literal `${prefix}-engagement` rather than `${engagementApp.name}` to avoid a
  Bicep symbolic cycle, Conference and Engagement both reference each other)
- Engagement -> `services__conference__http__0 = http://${prefix}-conference` (`main.bicep:3227`)
- Notification -> `services__identity__http__0 = http://${identityApp.name}` (`main.bicep:3405`),
  for the `IAttendeeQueryService` email-recipient lookup
- Identity -> `services__engagement__http__0` (`main.bicep:2790`), for the PRIVACY.md data-subject
  export's Engagement section
- Identity -> `services__conference__http__0 = http://${prefix}-conference` (`main.bicep:2800-2803`),
  for `AddConferenceUserExportClient` (`IUserConferenceExportService`): the Conference section of the
  same export, the feedback answers the user authored. It uses the literal name for the same reason
  as the Engagement entry (Conference references `identityApp` for its JWKS authority), and it is a
  best-effort consumer, so an unreachable peer degrades only that section of the export.

Two edges use a **named** endpoint rather than the default `http` one, because they target
Notification's dedicated h2c gRPC port: `services__notification__grpc__0 = http://${prefix}-notification:8081`
from Identity (`main.bicep:2797`, the Notifications section of the same data-subject export) and
from Engagement (`main.bicep:3232`, the best-effort live-channel push). Both use the literal
`${prefix}-notification` name so deployment ordering stays unconstrained, since Notification itself
references `identityApp` for its JWKS authority.

The same service names work locally because the AppHost's `WithReference` injects them as
`services__engagement__http__0 = http://localhost:<assigned-port>`. The application code calls
`AddHttpForwarderWithServiceDiscovery()` or `AddTypedGrpcClient<T>(serviceName)` in both
environments and resolves the endpoint from that env var key.

#### Identity Service specifics (`main.bicep:2665-2968`)

Identity is the JWT issuer and JWKS endpoint. Its JWT configuration (`main.bicep:2778-2782`):

```bicep
{ name: 'Jwt__SigningAlgorithm',   value: 'RS256' }
{ name: 'Jwt__Issuer',            value: 'https://${prefix}-gateway.${...defaultDomain}' }
{ name: 'Jwt__Audience',          value: 'AtlDevConapi' }
{ name: 'Jwt__AccessTokenExpirationMinutes', value: '15' }
{ name: 'Jwt__RefreshTokenExpirationDays',   value: '7' }
```

`Jwt__SigningAlgorithm` is the literal `'RS256'`, not a ternary, because the RSA key parameters are
required and the HS256 fallback path no longer exists in this template (the comment at
`main.bicep:2777` says exactly that). The RSA private key from Key Vault signs tokens and the
public key is published at `/.well-known/jwks.json`, wired by five unconditional env entries:
`Jwt__RsaPrivateKeyPem`, `Jwt__RsaPublicKeyPem`, `Jwks__Enabled: 'true'`,
`Jwks__KeyId` (the `jwksKeyId` parameter, `main.bicep:2856`) and `Jwks__RsaPublicKeyPem`
(`main.bicep:2853-2857`). A rotation adds one conditional block: while `rsaPreviousPublicKeyPem` is
set (`hasPreviousRsaKey`, `main.bicep:207`), Identity declares the `rsa-previous-public-key-pem`
vault secret (`main.bicep:2703`) and publishes and accepts the outgoing key as
`Jwks__AdditionalKeys__0__*` under the old kid (`previousJwksKeyId`, the literal `'mmca-adc-2026'`,
`main.bicep:210`), so tokens it signed keep validating until they expire (`main.bicep:2879-2884`).
The same block sets `Jwt__MinimumRsaKeySizeBits` to `'2048'` (`main.bicep:2883`): MMCA.Common holds
every configured RSA key to a 3072-bit floor outside Development and the pre-rotation key is
2048-bit, so the floor drops for exactly as long as that key is configured and returns with its
removal. The vault secret itself is always written, as `'unused'` when the parameter is empty
(`kvRsaPreviousPublic`, `main.bicep:2568-2576`), so the vault shape stays stable and the per-secret
grant in `scripts/security/bootstrap-identities.ps1:88` always has a target. Other services
fetch the JWKS document
through the internal authority (`Authentication__JwtBearer__Authority = 'http://${identityApp.name}'`)
to validate tokens without a shared secret
([ADR-004](https://ivanball.github.io/docs/adr/004-authentication-dual-fetch.html)
"authentication dual-fetch"). The 15-minute access token lifetime limits the blast radius of a
leaked token.

Identity is also the app that carries the avatar-storage wiring (`main.bicep:2817-2818`):
`FileStorage__ServiceUri` and `FileStorage__ContainerName`, pointed at the storage account's blob
endpoint and the `avatars` container. `AZURE_CLIENT_ID` (`main.bicep:2825`) sits beside them and
pins the apps identity's client id so `DefaultAzureCredential` resolves the intended identity
explicitly rather than relying on discovery order. That pin started here for blob access, but it is
no longer avatar-specific: four other apps carry it for the Key Vault configuration source (see
the Key Vault section).

Identity is one of the two apps that persist the **DataProtection key ring**
(`main.bicep:2823-2824`): `DataProtection__BlobStorageUri` points at
`<blob endpoint>dataprotection-keys/keys.xml` in the private container described above, and
`DataProtection__ApplicationName: 'MMCA.ADC'` is the isolation name the ring is scoped by (the same
value on the UI, which is what makes the two apps share one ring rather than two). The comment
above them (`main.bicep:2819-2822`) states the failure mode: Identity does OAuth cookie
cryptography across up to `conferenceScaledMaxReplicas` replicas with no session affinity, so with
the default per-replica in-memory ring a login started on one replica fails on another. `MMCA.Common.Azure.Startup`'s
`AddAzureDataProtection` reads both keys, and `DataProtection:BlobStorageUri` is the gate: absent,
the method does nothing and the host keeps the in-memory default, which is what local development
and the tests want
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs:56-67`). The call
also registers the marker the core startup tripwire checks, so a host given
`DataProtection:BlobStorageUri` without calling it fails at startup rather than running every
replica on its own key ring (`AzureDataProtectionExtensions.cs:69-71`).

Identity is also the app that sends the account emails, so it receives the SMTP block
(`main.bicep:2834-2838`: `Smtp__Host`, `Smtp__Port`, `Smtp__Username`, `Smtp__EnableSsl: 'true'`,
`Smtp__From`) with the password arriving separately as a `secretRef` only when one is configured
(`main.bicep:2871`, gated on `hasSmtpPassword`). Sitting with them is
`PasswordReset__ResetUrl` (`main.bicep:2843`), the absolute URL of the UI reset page the
forgot-password email links to
([ADR-091](https://ivanball.github.io/docs/adr/091-cache-backed-password-reset.html)). It points at
the same UI origin `OAuth__UIBaseUrl` uses but is injected **unconditionally**, and the comment
above it says why (`main.bicep:2839-2842`): password recovery is a local-credential feature and has
to work whether or not an external OAuth provider is configured, so gating it behind `hasAnyOAuth`
would silently degrade the reset mail to a token-only message on any deployment without social
login.

Identity is the one app that can carry all three external OAuth providers, and each block is
all-or-nothing (`main.bicep:2885-2898`): GitHub and Google contribute a client id plus a
`secretRef`, while Apple contributes four entries (services id, team id, key id, and the `.p8`
private key as a `secretRef`). `OAuth__UIBaseUrl` follows at `:2900` under `hasAnyOAuth`, because
the post-login redirect target is provider-independent.

Identity is sized at 0.25 CPU / 0.5 Gi at baseline and is the one app that goes to a full vCPU and
2 Gi in conference mode (`main.bicep:2711`, variable at `:239`). JWT operations are CPU-cheap once
the key is loaded; password hashing is not. Every sign-in and registration is one PBKDF2-HMAC-SHA512
hash (210,000 iterations for a new one; a legacy 600,000-iteration hash still verifies and is
rehashed), and the 2026-10-03 rehearsal, run when every hash took 600,000, pinned four replicas at a 0.5 vCPU limit at
about five sign-ins a second (`main.bicep:235-237`).

Conference mode also raises Identity's own per-IP limits, because a venue Wi-Fi reaches the service
through one NAT address (`main.bicep:2909-2923`): the service-side `auth-ip` window goes from 30 to
1200 a minute and the per-IP registration cap from 10 to 500 an hour, and both keys are absent outside
conference mode. The 1200 is sized against the shared window, not a per-replica one: with
`RateLimiting__Distributed=true` the `auth-ip` window is one Redis window per IP shared by every
Identity replica (MMCA.Common 1.325.0), so 1200 keeps the capacity the old per-replica 300 gave
across four replicas (`main.bicep:2912-2913`). The comment also pins the exact key name,
`RateLimiting__AuthIpPermitLimit`, because the composed service host (`AddMmcaServiceHost`) calls the
configuration overload of `AddCommonRateLimiting`, which binds the `RateLimiting` section onto
`RateLimitingSettings.AuthIpPermitLimit` (default 30,
`MMCA.Common/Source/Presentation/MMCA.Common.API/RateLimiting/RateLimitingSettings.cs:35`), and a key
nested under an `AuthIp` section would be silently ignored (`main.bicep:2914-2917`).

#### Conference Service specifics (`main.bicep:2974-3135`)

Conference carries the heaviest surface of the four services: seventeen API controllers
(`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.API/Controllers/`), an AI scoring path
(Anthropic API), and the role of read-heavy entry point for the event/session catalog. It ran at
0.5 CPU / 1 Gi until 2026-09-02 and now runs at 0.25 CPU / 0.5 Gi like every peer at baseline,
doubled in conference mode (`main.bicep:3019`). The comment above that line is the model for how a right-sizing decision should
be recorded (`main.bicep:3012-3018`): CPU averaged 0.012 to 0.017 cores with p95 under 0.03 against
the half-core it held, and the working set ran 320 to 380 MB. It also names itself as **the app to
watch**, because a p95 working set of 376 MB is 73% of the new 512 MiB limit, and states the revert
as one line and one deploy. The second-order effect is called out too: a smaller CPU quota throttles
the startup spike, so cold start roughly doubles, which traffic never sees because ACA keeps the
previous revision serving until readiness goes green.

The AI provider key is injected only when `hasAiApiKey = true` (`main.bicep:3004`, `:3099`). The
secret reference keeps the Key Vault secret's `anthropic-api-key` name, while the env var it feeds is
the provider-neutral `Ai__ApiKey`:

```bicep
secrets: union(
  [ ... sql, redis and service bus ... ],
  hasAiApiKey ? [{ name: 'anthropic-api-key', keyVaultUrl: ..., identity: appsIdentity.id }] : []
)
// and in the env union:
hasAiApiKey ? [{ name: 'Ai__ApiKey', secretRef: 'anthropic-api-key' }] : []
```

This is the `union()` + conditional array pattern used throughout `main.bicep` to keep optional
secrets and env vars out of the resource definition when not configured, rather than passing empty
strings to the container.

#### Notification Service specifics (`main.bicep:3307-3504`)

Notification differs from the other three back-end services in four ways:

1. `transport: 'http'` instead of `'http2'`, SignalR WebSocket requires an HTTP/1.1 Upgrade
   handshake (`main.bicep:3324`), plus the extra internal-only h2c port 8081 for gRPC
   (`main.bicep:3331-3337`).
2. Its probe listener is on **8082** (`main.bicep:3377`), because the ADR-012 mixed profile already
   owns 8080 and 8081 and those two endpoints are load-bearing (`main.bicep:3372-3376`).
3. It receives the native-push env block when the hub wiring is on (`main.bicep:3441-3443`). It is
   not the only one: Identity carries the same block for account erasure (`main.bicep:2867-2869`).
4. It is the second app with an SMTP block (`main.bicep:3426-3430` plus the conditional
   `Smtp__Password` `secretRef` at `:3445` and its vault-backed secret entry at `:3349`), because
   the notification service is the one that fans a notification out to email as well as to the hub.

It runs no scheduler, so unlike the other three it gets no `Scheduler__PollingIntervalSeconds`.
Its readiness probe (`main.bicep:3468-3476`) is what holds ACA ingress until the
`WarmupHostedService` has fetched the JWKS document from Identity (`main.bicep:3447-3451`). Without
it, SignalR connections made during warmup would fail because the JWT validator is not yet
initialized. It is now the outlier in the other direction: the only app that keeps a literal
0.25 vCPU / 0.5 Gi and `maxReplicas: 2` in conference mode (`main.bicep:3357`, `:3499`), for the
reason given in the shared scale discussion above. Its Redis backplane is watched by the
`signalr-backplane-errors` alert, because a broken Redis link would otherwise silently split the hub
into per-replica islands (`main.bicep:3494-3495`).

#### Gateway specifics (`main.bicep:3511-3671`)

Gateway is the sole externally-reachable back-end entry point (`external: true`,
`allowInsecure: false`, `main.bicep:3526-3529`). It is a pure YARP reverse proxy: no DbContext, no
JWT issuing, no module. Its env configuration is service-discovery entries, CORS, the vault
reference, and two optional rate-limiter keys:

```bicep
{ name: 'Cors__AllowedOrigins__0', value: 'https://${prefix}-ui.${...defaultDomain}' }
```

CORS is scoped to exactly the UI's FQDN (`main.bicep:3573`), not a wildcard. Gateway was right-sized
alongside Conference on 2026-09-02 and now runs at 0.25 CPU / 0.5 Gi at baseline, doubled in
conference mode because the 2026-10-03 rehearsal ran four replicas at 0.23 of 0.25
(`main.bicep:3558-3559`); its
comment records the easier half of that decision (`main.bicep:3551-3557`), a 190 to 235 MB working
set comfortably inside the new limit because pure YARP forwarding holds no DbContext. Its readiness
probe is the one exception to the fleet's `/health/ready` convention: it targets `/alive`
(`main.bicep:3638-3654`), for the cost and blast-radius reasons given in the probe section above. It
is also the target of the availability web test described above, which is where the full downstream
aggregate on `/health` is still checked. Like the other five deployables it reads Key Vault
configuration at startup through `KeyVault__Uri` plus `AZURE_CLIENT_ID` (`main.bicep:3583-3589`); the
client id is there because the app carries only the user-assigned identity and the ACA identity
endpoint needs it named, or `DefaultAzureCredential` would fail the startup vault read.

Its two conditional secrets are both rate-limiter keys, unioned rather than kept as one conditional
array because either can be present on its own (`main.bicep:3532-3544`). The first is the ADR-088
synthetic-traffic bypass. When `hasSyntheticTrafficSecret` is true the app declares a
`synthetic-traffic-secret` Key Vault reference (`main.bicep:3536-3538`) and receives
`GatewayRateLimiting__SyntheticTrafficSecret` as a `secretRef` (`main.bicep:3595`). A request
presenting that value in the `X-Synthetic-Traffic-Key` header skips both chained edge limiters, so
the monthly k6 run measures backend capacity instead of the per-IP window. The second is the
trusted-internal-caller exemption (`main.bicep:3539-3543`, env at `:3602`): a request carrying that
value in the `X-Internal-Caller-Key` header takes the no-limiter partition on both chained edge
limiters (`main.bicep:3596-3601`). It exists for the UI host, whose server-side token refresh calls
all leave from one container address, which the per-IP window would otherwise collapse into a single
partition and throttle for the whole site. Absent, each key's exemption is off and every request
stays rate limited, which is the correct default for a public entry point.

The Gateway also carries `OAuth__UIBaseUrl` under `hasAnyOAuth` (`main.bicep:3603-3609`). Its edge
limiter is the one that refuses a throttled Google or GitHub sign-in, and its redirect builder reads
that key, so without it the refusal lands on the Gateway's own `/login` instead of the UI's
throttled message.

Conference mode adds two more limiter keys (`main.bicep:3610-3619`): the edge window goes from 120 to
3000 a minute per replica and the `auth-tight` policy (login and register) from 30 to 300, because
the whole venue Wi-Fi reaches the gateway through one NAT address and windows sized for one person
per IP would return 429 to the crowd. Outside conference mode both keys are absent and the
`appsettings.json` values apply. The Gateway is also one of the two front-door apps whose minimum
replica count rises to 2 in conference mode (`main.bicep:3658`); it holds no database, so a second
always-on replica costs compute only.

The template also records the transport contract the Gateway holds up (`main.bicep:3574-3577`):
`ForwardHttp2` defaults to true in the gateway code and YARP uses `VersionPolicy=RequestVersionExact`,
so it sends the HTTP/2 preface to the three h2c-prior-knowledge backends whose ACA ingress is
`transport: http2`. That pairing is why the ingress choice on those three services and the forwarder
policy here cannot be changed independently.

#### UI specifics (`main.bicep:3681-3821`)

UI is the other externally-reachable app (`external: true`, `main.bicep:3696`). Its `secrets` array
holds at most the trusted-caller key (`main.bicep:3708-3710`), and it is sized at the 0.25 CPU /
0.5 Gi baseline, doubled in conference mode (`main.bicep:3717`). Three non-obvious configuration points:

**Sticky sessions** (`main.bicep:3700-3702`):
```bicep
stickySessions: { affinity: 'sticky' }
```
Blazor Server runs the component model as a stateful SignalR circuit on the server. If a request
from a browser is load-balanced to a different replica than the one holding the circuit, the
circuit drops. Sticky session affinity pins each browser session to one replica. The header comment
on the resource (`main.bicep:3678-3680`) states both Blazor Server requirements together: sticky
sessions and `minReplicas >= 1`.

**Dual API endpoints** (`main.bicep:3731`, `:3733`):
```bicep
{ name: 'Api__ApiEndpoint',     value: 'http://${gatewayApp.name}' }
{ name: 'Api__WasmApiEndpoint', value: 'https://${gatewayApp.properties.configuration.ingress.fqdn}' }
```
Server-side Blazor rendering uses the internal Gateway URL (skipping public DNS, TLS termination,
and the Envoy round-trip). WebAssembly code running in the browser must use the external FQDN,
it has no access to the internal ACA DNS. The UI serves the WASM endpoint URL via a `/client-config`
endpoint so the WASM app can discover the gateway without the URL being baked into the WASM build.

**Shared DataProtection key ring** (`main.bicep:3740-3741`): the UI carries the same
`DataProtection__BlobStorageUri` and `DataProtection__ApplicationName: 'MMCA.ADC'` pair as Identity,
pointed at the same `dataprotection-keys/keys.xml` blob. The reason is the one above with the
consequence reversed: sticky sessions pin a **circuit** to a replica, but the UI also mints the SSR
session cookie and antiforgery tokens, and those travel with the browser rather than with the
circuit, so across up to `conferenceScaledMaxReplicas` replicas a per-replica in-memory ring makes
them undecryptable on another replica (`main.bicep:3734-3737`). `AZURE_CLIENT_ID` (`main.bicep:3742`) pins the identity that
`DefaultAzureCredential` uses for both the blob write and the vault read.

The UI receives only the OAuth **client ids** when a provider is configured, one per provider
including Apple (`main.bicep:3747-3755`); every client secret stays on Identity, which is the app
that completes the exchange.

In conference mode the UI host's own per-IP window, which counts page loads and the `/api` proxy and
so is shared by everyone behind the venue NAT, rises from 1200 to 12000 a minute per replica
(`main.bicep:3769-3772`), and its replica floor rises to the conference ceiling so no circuit is lost
to a mid-day scale-in (see the shared scale discussion above).

### Outputs (`main.bicep:3829-3834`)

```bicep
output acrLoginServer     string = acr.properties.loginServer
output gatewayFqdn        string = gatewayApp.properties.configuration.ingress.fqdn
output uiFqdn             string = uiApp.properties.configuration.ingress.fqdn
output sqlServerFqdn      string = sqlServer.properties.fullyQualifiedDomainName
output serviceBusEndpoint string = serviceBus.properties.serviceBusEndpoint
output appInsightsName    string = appInsights.name
```

`gatewayFqdn` and `uiFqdn` are consumed by the Phase 5 gate (`deploy.yml:2292-2493`), which is
**two** gates in a deliberate order, and the comment above them explains why the order matters
(`deploy.yml:2292-2313`).

**5a, activation.** For every app, the newest revision (by `createdTime`) must report `healthState`
Healthy, `runningState` Running or RunningAtMaxScale, and `trafficWeight` 100
(`deploy.yml:2295-2298`), polled on one shared ten-minute budget for the whole fleet (`deploy.yml:2376-2393`). This gate
proves the code just built is the code now serving. The HTTP probes alone cannot prove that: they
all enter through the Gateway, and a healthy Gateway keeps serving from the **previous** backend
revision when the new one never goes ready, so every probe answers from old code and the run goes
green. That is exactly how the Redis readiness regression hid for four days between 2026-08-29 and
2026-09-02 (`deploy.yml:2300-2302`).

**5b, reachability.** The smoke step then probes every service through the Gateway
(`deploy.yml:2306-2312`): Gateway `/health`, Identity via `/.well-known/jwks.json`, Conference via
anonymous `GET /Events`, plus the UI root. For the two auth-gated endpoints, `/Bookmarks` and
`/Notifications/inbox`, the asserted status is exactly **401**, not 2xx: an anonymous request must
be rejected _by the service_, which only happens when the service is up and serving
(`deploy.yml:2336-2339`, `:2418-2421`). A security-headers check rides along but is explicitly
informational (`deploy.yml:2425-2433`): a missing hardening header is not a "revision not serving"
failure and must not trip the fleet-wide rollback.

On failure the step rolls every app back and still fails the job, with two guards that are worth
reading (`deploy.yml:2449-2471`). Guard 1 re-checks each app's newest revision and skips the
rollback when it is already serving, so a smoke failure originating elsewhere never takes a healthy
app down. Guard 2 selects the rollback target by `provisioningState == 'Provisioned'` **and**
`healthState == 'Healthy'` **and** `active == true`, excluding the newest by name: a revision that
failed activation is still "Provisioned", so filtering on health is what keeps the choice honest.
It also reports separately when a rollback itself failed, so a partially rolled-back fleet never
looks like a clean auto-revert.

Only after both gates does the job run its one piece of housekeeping, the `buildcache` purge
described in the foundation section (`deploy.yml:2496-2515`). The ordering is the point: a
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
  → Azure AD federated credential → deploy UAMI access token
    → Bicep deployment (Contributor on acc-rg)
      → writes Key Vault secrets (Key Vault Secrets Officer on adckv…)
      → pulls images from ACR (AcrPush on deploy side)
        → Container Apps pull images via apps UAMI (AcrPull, bootstrapped out-of-band)
          → Container Apps read secrets from Key Vault via apps UAMI
            (Key Vault Secrets User, bootstrapped out-of-band)
```

No static credential exists at any link in this chain. The GitHub secrets
`AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID` are the OIDC registration
parameters, public identifiers, not secrets. The only genuine secrets (`SQL_ADMIN_PASSWORD`,
`JWT_RSA_*`, `OAUTH_APPLE_PRIVATE_KEY_PEM`, `SYNTHETIC_TRAFFIC_SECRET`, etc.) flow from GitHub
Actions encrypted secrets into Key Vault during deployment and from Key Vault into containers at
runtime, never touching disk or appearing in logs.

One honest caveat, recorded in
[ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html): the pipeline is
still a plaintext path. Values arrive as `@secure()` Bicep parameters written from GitHub secrets
into `/tmp/deploy-params.json` at deploy time (`deploy.yml:1803-1947`). The vault removes the
app-configuration copy of a secret, not the CI copy; rotating one still means rotating a GitHub
secret and redeploying.

---

## Rubric category cross-reference

| Rubric category | Where it appears in these files |
|---|---|
| §7 Microservices Readiness | Per-service databases ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)); service-discovery env vars (including the two named `grpc` endpoints); gRPC transport selection |
| §8 Data Architecture | Four per-service databases as the whole estate; LTR policies; the AtlDevCon archive dropped and its bacpac deleted (no rollback source left); the conference-mode S2 tier on all four databases; EF model-drift gate in deploy.yml (migrations applied by services at startup) |
| §11 Security | UAMI/OIDC model; Key Vault-backed secrets ([ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)) plus the `KeyVault__Uri` configuration source on every app under the shared identity (empty under `usePerAppIdentities`); per-app identities behind `usePerAppIdentities`; Entra-only SQL behind a one-way flag; at most one conditional secret on the UI and two on the Gateway; `adminUserEnabled: false`; `@secure()` parameters; required RSA keys with no HS256 fallback; staged `useManagedIdentitySql`; private `dataprotection-keys` container for the shared key ring (at-rest Key Vault encryption of that ring switched on by `dataProtectionKeyVaultKeyUri` once the operator-created key and its grant exist); Shared Key access off on the storage account by default; the scoped `RequireHttpsMetadata: false` on the three internal JWKS consumers; the secret-gated rate-limiter bypass ([ADR-088](https://ivanball.github.io/docs/adr/088-gateway-edge-responsibilities.html)); database-level `UPDATE`/`DELETE` auditing on `dbo.AuditTrailEntries` in the three databases that carry the trail, so the admin login cannot rewrite it unrecorded ([ADR-075](https://ivanball.github.io/docs/adr/075-audit-trail.html)); no static credentials |
| §13 Observability | Workspace-based App Insights; per-service `OTEL_SERVICE_NAME`; Application Map coverage; six SLO scheduled query rules (the AI-scoring token ceiling among them, enabled by `hasAiApiKey`) + workbook in the alerts' filtered forms ([ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html)); outbox dead-letter, outbox backlog-age, outbox broker-breaker, SQL dependency, revision-activation, SignalR backplane, broker error-queue and live-broadcast-dropped alerts over the same workspace, plus the default-off failed-SQL-sign-in alert; the 15-minute evaluation cadence and its stated detection-latency trade |
| §17 DevOps & Deployment | Two-phase Bicep split; Incremental mode (and the operator step a template deletion still needs); image sha-tagging + registry build cache, with every image rolled out by the digest the build pinned; service-startup migration (sole migrator, replicas serialized by EF Core's `sp_getapplock` lock); `conferenceMode` switched by a dated repository variable on every deploy; the revision-activation gate followed by the smoke gate, then the post-deploy cache purge |
| §29 Resilience & Business Continuity | LTR on per-service databases; SLO alerts; sev-1 Gateway availability web test with a window that tracks its probe cadence; the `revision-activation-failed` alert for a rollout that silently never took traffic; guarded rollback in the smoke gate; `minReplicas: 1` (front-door floor 2, UI floor 4 in conference mode); Redis-shared rate-limit windows; readiness probes with a self-only liveness split |
| §31 Cost Efficiency / FinOps | `commonTags` on every resource plus a per-service `service` tag on the six apps and four databases; monthly budget with 80%/100% thresholds; `cost-guard.yml` surge-drift gate against a `maxReplicas` 2 / SQL Basic baseline that honours the `CONFERENCE_MODE_UNTIL` window; workspace `dailyQuotaGb` parameter (default 5); 25% trace sampling; Warning OTel log floor; the Gateway-only Warning floor on YARP's per-request logs; Basic-tier DB sizing plus the archived-and-dropped AtlDevCon database; 300s outbox and scheduler polls; the two disabled metric groups plus the 300s metric export interval; 30-second readiness probes; 15-minute SLO-rule and web-test cadences; the `aiScoringTokenCeiling` two-day AI provider token alert; Defender for Storage off by default (about $10 a month that bought activity monitoring only), declared unconditionally so `false` actively disables a previously enabled plan, with a 50 GB monthly cap on on-upload scanning when switched on; Defender for SQL declared `Disabled` by default on the same reasoning; 0.25 vCPU / 0.5 Gi baseline container sizing with the conference surge confined to a dated window; the daily three-step ACR purge task plus its post-deploy re-run |

---

## Not determinable from source

- The exact `AcrPull` and `Key Vault Secrets User` role-assignment commands used in the out-of-
  band bootstrap are referenced in comments (`main.bicep:2268-2270`, `main.bicep:2357-2358`) but the
  commands themselves live in `infra/DISASTER-RECOVERY.md`, which is private to the ADC repo and out
  of scope for this chapter. A distilled version is published in the framework's reference runbook,
  `MMCA.Common/samples/deployment/DEPLOYMENT.md`.
- Whether the Notification Hubs namespace, the `adc-push` hub and its `app-backend` rule actually
  exist in a given subscription is not visible here: the template only references them as
  `existing` (`main.bicep:1958-1973`), and the manual `az rest` provisioning lives in
  `Docs/MobileReleaseRunbook.md` section 5, which is private to the ADC repo. With
  `deployNotificationHub` defaulting to true, a deploy into an environment where they do not exist
  fails at the `listKeys()` call rather than skipping the wiring.
- Whether the `AtlDevCon` drop, the bacpac deletion and any leftover `sql-archive` container are
  reflected in a given subscription is likewise outside the template: a `main.bicep` comment points
  to `infra/DISASTER-RECOVERY.md` for the outcome (`main.bicep:1547`), but the resource group is the only place that says what exists now.
- Whether `CONFERENCE_MODE_UNTIL` is set right now, and therefore whether production is at baseline
  or surged, is repository state, not source: only `deploy.yml:2159-2169` and the `cost-guard.yml`
  summary of a given run show it.
- The `USE_MANAGED_IDENTITY_SQL`, `SQL_AAD_ADMIN_LOGIN` and `SQL_AAD_ADMIN_OID` repository variables
  are **not visible in the repository**, because they are GitHub repo configuration rather than
  source: the template defaults are `false` and empty. `infra/OPERATIONS.md:81` and `:166`
  document production as running passwordless managed-identity SQL, which is only possible with
  that flag set, so treat the template as the shape and the repository variables as the state;
  neither alone tells you what production is doing. The same split applies to
  `AZURE_RESOURCE_GROUP`, whose value (`acc-rg`) appears only in workflow comments (the SQL region
  is no variable at all: `deploy.yml:1916` sets it literally), and to the whole `SMTP_*` set (`deploy.yml:1826-1830`), which
  decides whether the SMTP env block on Identity and Notification carries a real relay or empty
  strings. `SYNTHETIC_TRAFFIC_SECRET` (`deploy.yml:1831`) is the same case for the Gateway's
  synthetic-traffic bypass key.
- Whether the AI-scoring token-ceiling alert is **enabled** in a given environment is not
  determinable from the template: the rule is always provisioned, with `enabled: hasAiApiKey`
  (`main.bicep:570`), and `hasAiApiKey` (`main.bicep:204`) is derived from the `ANTHROPIC_API_KEY`
  GitHub secret, which reaches the parameters file as `aiApiKey` only when it is non-empty
  (`deploy.yml:1825`, `:2007-2009`). An environment without that secret deploys the scoring feature
  inert and the rule disabled.
- Whether Defender for Storage, and on-upload malware scanning in particular, is in effect on the
  storage account is not determinable from source either: the template declares it off by default
  (`main.bicep:162`, `:2122-2133`), and on-upload scanning additionally depends on the
  subscription-level `DefenderForStorageV2` plan, which no file in the repository provisions
  (`main.bicep:162`). Only the account's live `defenderForStorageSettings` resource and the
  subscription's Defender plans show the state.
- The `azure/arm-deploy@v2` action's `deploymentMode` is not set explicitly in `deploy.yml`
  (`deploy.yml:1494-1500` for foundation, `deploy.yml:2269-2275` for main), the action defaults to
  Incremental, but this is not stated in the workflow file; it is inferred from the Incremental intent
  documented in the `main.bicep` comments and the ADC CLAUDE.md.
- Why the `/health/ready` readiness probes carry `timeoutSeconds: 6` rather than 3
  (`main.bicep:2959`, `:3126`, `:3292`, `:3473`, `:3797`) is not stated in the template: no comment
  sits on the value, and the probe comment above each block (`main.bicep:2929-2937`) explains the
  path and the 30-second period only. What the template does show is that the longer timeout sits on
  exactly the probes that run the DB-aware check, while every `/alive` probe, the Gateway's readiness
  included, keeps 3 seconds.
