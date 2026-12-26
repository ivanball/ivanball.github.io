# Operational Scripts & Runbooks

This chapter covers the operational scripts and runbooks in `MMCA.ADC`: the one-time Azure
bootstrap, the database-per-service cutover story (how the legacy `AtlDevCon` monolith DB was split
into four per-service databases, and why its scripts no longer exist), the SQL server's move between
regions, the disaster-recovery posture, the automated restore drill, the day-2 alert-triage runbook,
the staged SQL managed-identity migration, the archive-and-drop of the legacy database, the Play
Store asset pipeline, and the mobile store-submission runbook. For each artifact you will learn what
it does, when an operator runs it, how it works step by step, and why each gate or design choice
exists. Architecture rubric categories are tagged inline; cross-links reach the IaC and CI/CD
chapters and the ADRs that recorded the underlying decisions.

> **Architectural context.** The database-per-service split ([ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html)) and the resilience/recovery
> posture ([ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)) are the two decisions that make this chapter necessary. Read both ADRs before
> running any of these scripts against production.

> **Which repo.** Unless a path says otherwise, every file named here lives in `MMCA.ADC`. `MMCA.Store`
> ships same-named twins (`infra/DISASTER-RECOVERY.md`, `infra/OPERATIONS.md`,
> `infra/SQL-MANAGED-IDENTITY.md`, `.github/workflows/dr-drill.yml`, `scripts/dr-restore-drill.ps1`,
> `scripts/security/bootstrap-identities.ps1`) with different contents. The quick tell: ADC's copies
> name the `acc-rg` resource group and the four `ADC_*` databases; Store's name `ib_rg`, `MMCAStore`
> and three `Store_*` databases. Reading the wrong one hands an operator the other application's
> recovery procedure. The two differ in substance too: Store's DR runbook keeps its legacy `MMCAStore`
> bacpac, and its one manual import turns storage shared-key access on for the import and off again as
> soon as it succeeds; Store has no `azure-setup.sh` and documents its deploy-identity bootstrap as
> steps in its `OPERATIONS.md`; and both apps carry a credential-compromise runbook and a JWKS
> signing-key overlap procedure in `OPERATIONS.md` (ADC's are walked below).

> **What `scripts/` contains.** Five files and one folder: `azure-setup.sh`,
> `dr-restore-drill.ps1`, `play-store-capture.ps1`, `play-store-compose.ps1`,
> `set-local-jwt-secrets.ps1`, and `security/` (`bootstrap-identities.ps1`,
> `check-template-policy.ps1`). `set-local-jwt-secrets.ps1` is a
> local-development helper rather than an operational runbook and is not walked here, and
> `check-template-policy.ps1` is a CI check on templates (the workflow lint is MMCA.Common's shared
> `lint-workflows` action, not a script here). The other,
> `bootstrap-identities.ps1`, is operational: the out-of-band bootstrap for one identity per app. It
> creates the six per-app identities and every grant they need: AcrPull, Key Vault Secrets User on
> each secret an app reads, Storage Blob Data Contributor on the containers an app writes (two for
> Identity, one each for Conference and the UI), and for the four services Service Bus Data Sender and Receiver
> plus a Redis access-policy assignment. With `-IncludeDataProtectionKek` it also grants Key Vault
> Crypto User on the key-ring encryption key to Identity and the UI. It prints the T-SQL for the
> per-database SQL users (`-ApplySql` runs it) and reads every role assignment back at the end. Its
> procedure is the "One identity per app (AI-1)" section of `SQL-MANAGED-IDENTITY.md`, walked below.
> The one-time cutover scripts and their workflow were deleted once the cutover completed (see the
> cutover section below), so do not go looking for them.

---

## azure-setup.sh, One-time Azure bootstrap

**File:** `MMCA.ADC/scripts/azure-setup.sh` (247 lines)

**What it is.** A bash script that creates the deploy pipeline's Azure identity, its role assignments
and its OIDC credential. It is idempotent: each step either is a no-op on an existing resource or
checks for existing state before creating anything.

**When to run.** Once per environment: when standing up a fresh Azure deployment for the first
time, or when rebuilding after a disaster recovery scenario where the identity objects were lost.
Never run it as part of a regular deploy; `deploy.yml` consumes the outputs but never re-runs this
script.

[Rubric §11, Security] assesses whether secrets are managed safely and whether OIDC / managed
identities replace long-lived credentials. This script is the bootstrap for that posture: it creates
a User-Assigned Managed Identity (UAMI) and a federated GitHub OIDC credential, so the pipeline never
holds a client secret.

[Rubric §17, DevOps & Deployment] assesses whether the provisioning and deployment pipeline is
automated, repeatable, and documented. The bootstrap being a single idempotent script that also
prints its own post-run checklist is the embodiment of that principle.

### Walkthrough

**Configuration block.** Hard-codes the target subscription ID, the tenant ID, the resource group
(`acc-rg`), location (`eastus2`), UAMI name (`mmca-adc-github-deploy`) and the GitHub coordinates
(org `ivanball`, repo `ADC`, branch `main`, environment `production`). Edit these before running in
a different environment. The inline comment on `GITHUB_REPO` is the one that saves an hour: the
GitHub repo is named `ADC`, not `MMCA.ADC`, and an OIDC subject built from the wrong repo name
authenticates nothing.

**Why UAMI instead of an App Registration.** AAD App Registration creation
is blocked in the tenant for non-admin users (`Graph Authorization_RequestDenied`). UAMIs are
ARM resources, so RG-level Contributor plus role-assignment rights is sufficient to create them. The
choice is forced by tenant policy, not preference.

**Resource group.** `az group create` is a no-op when the group already
exists. The comment notes that `acc-rg` is shared with unrelated production
resources and that the create call is kept only for disaster recovery. That shared-RG fact is what
makes `mode=Complete` forbidden for every Bicep deploy in this repo: Complete mode deletes resources
absent from the template, which here would mean someone else's production.

**UAMI creation and ID retrieval.** Creates the identity, then queries both `clientId` and
`principalId` and echoes them. The `clientId` becomes the GitHub secret `AZURE_CLIENT_ID`; the
`principalId` is what the role assignments below key on.

**`assign_role` and the az-cli 2.84.x workaround.** Azure CLI 2.84.x returns a spurious
`MissingSubscription` error on `az role assignment create` even when the write succeeds. The function
therefore hits the ARM REST API directly with `az rest --method PUT`. It also checks for an existing
assignment first (an `az rest` GET plus a JMESPath filter), so a re-run is a no-op rather than a
duplicate grant.

**Role assignments.** Two roles are granted to the UAMI at RG scope:
- `Contributor` (GUID `b24988ac-...`), which deploys ARM/Bicep and manages Container Apps, SQL and
  the rest.
- `AcrPush` (GUID `8311e382-...`), which pushes container images. The ACR admin user is disabled
  (`infra/foundation.bicep`), so there is no admin password to push with.

Note what is absent: `Microsoft.Authorization/roleAssignments/write`. That omission is
a least-privilege decision with a visible downstream consequence: every data-plane grant the apps
need is applied out of band by an operator who holds role-assignment rights, either by hand (the
avatar grant, section 6 of the mobile runbook below) or through
`scripts/security/bootstrap-identities.ps1` for the per-app identities.

**Federated credential.** One OIDC federated credential is created on the UAMI:
`github-env-production`, subject `repo:ivanball/ADC:environment:production`. Every workflow job that
runs `azure/login` declares `environment: production` (the deploy's foundation, build-images and
deploy jobs, `cost-guard`, the two load tests and `dr-drill`), which is the subject GitHub mints for
it. There is deliberately no branch-scoped `ref:refs/heads/main` credential: it would let a job without
the environment, and so without the environment's branch policy, mint a production token. A job
that fails `azure/login` with AADSTS700213 is missing `environment: production`, and the fix belongs
in that job, never in a second credential. When the retired `github-ref-main` credential still
exists, the script reports it and prints the delete command, but leaves the deletion to the operator.

`create_or_replace_fic` does what its name says: it reads the existing credential's subject, keeps it
when it matches, replaces it with `az identity federated-credential update` when it differs, and
creates the credential only when the read reports not-found. Any other read failure stops the script
instead of falling through to a create that would mask the real error. The issuer
`https://token.actions.githubusercontent.com` and the audience `api://AzureADTokenExchange` are fixed.
The subject string is the entire security boundary here: it is why a fork, or any other repo, cannot
mint a token Azure will accept.

**Post-run checklist.** The script prints everything the operator must still do by hand. First,
create the GitHub environment. Then set:

- **Seven required secrets:** `AZURE_CLIENT_ID`, `AZURE_TENANT_ID`, `AZURE_SUBSCRIPTION_ID`,
  `SQL_ADMIN_PASSWORD`, `JWT_RSA_PRIVATE_KEY_PEM`, `JWT_RSA_PUBLIC_KEY_PEM` and
  `GRPC_SERVICE_TOKEN_SIGNING_KEY`. There is no HS256 fallback signing key for user tokens: RS256 is
  the only signing path, which is why both RSA PEMs are listed as required.
- **Two required variables:** `AZURE_RESOURCE_GROUP` and `ALERT_EMAIL`.
- **Two recommended secrets**, without which the deploy runs but production degrades silently.
  Without `TRUSTED_CALLER_SECRET` the UI container's server-side calls share one address in the
  gateway's per-IP window, so real users get 429s under load. Without `SYNTHETIC_TRAFFIC_SECRET` the
  k6 load tests run inside that window and fail on 429s, so the `load-freshness` gate goes stale and
  blocks deploys.
- **Optional secrets and variables:** the OAuth client ids and secrets (`OAUTH_GITHUB_*`,
  `OAUTH_GOOGLE_*`, `OAUTH_APPLE_*`; a provider turns on only when all of its values are set),
  `ANTHROPIC_API_KEY` and `SMTP_PASSWORD`, plus the variables `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`
  and `SMTP_USERNAME`.

**Create what the template only references, before the first deploy.**
Step 7 of the checklist has the operator create the shared apps identity, the Key Vault and the
Notification Hub first, in the order of steps 2 to 5 of the "Rebuild from nothing" procedure
in `DISASTER-RECOVERY.md`, because `main.bicep` only references them and the first deploy fails
without them; step 8 then deploys and finishes steps 7 to 9 of that procedure (blob grant, data,
staged switches). The script is one half of standing up an environment, and that runbook procedure
is the other.

**What the deploy checks, and what it does not.** The checklist warns that the deploy refuses to
start when a required secret or variable is unset. The explicit guards sit in `deploy.yml`'s
"Build deployment parameters file" step and cover four of the nine required entries: `ALERT_EMAIL`
(`main.bicep` declares `alertEmailAddress` with no default, because alerts that notify nobody are
silent failures), both RSA PEMs, and the gRPC service-token key (`main.bicep` has no default either,
since Engagement, Identity and Notification share it to sign and validate service-to-service gRPC
tokens). The three `AZURE_*` identifiers, `AZURE_RESOURCE_GROUP` and `SQL_ADMIN_PASSWORD` have no such
guard, so a missing one surfaces later as a failed login or deployment rather than as a named error.
One soft spot remains in `assign_role`: its existence check discards the GET's errors,
so a transient read failure falls through to the PUT.

---

## The database-per-service cutover, and why its scripts are gone

Before the surviving artifacts make sense, the story behind them does.

**Before [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html).** All four modules (`Identity`, `Conference`, `Engagement`, `Notification`)
pointed at a single shared SQL database called `AtlDevCon`. That caused an outbox race: every
service's `OutboxProcessor` polled the same `dbo.OutboxMessages` table and could claim another
service's rows (the defect documented in [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html), accepted 2026-06-07).

**The [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) decision.** Adopt database-per-service. Each service owns `ADC_Identity`,
`ADC_Conference`, `ADC_Engagement` or `ADC_Notification`, locally on the Aspire SQL container and in
Azure as four databases on the same SQL server, generated from a single `serviceDatabaseNames` array
in `main.bicep` (Basic, 5 DTU, with a 2 GB cap each; conference mode lifts all four to S2 for its
window). Cross-service references become scalar IDs (no cross-database foreign keys);
`CrossDataSourceDegradeConvention` removes the relationship and its FK constraint from the EF model;
consistency flows through the outbox and broker
([ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html)).

[Rubric §8, Data Architecture] assesses data modeling quality, isolation, and whether services own
their own schema. The per-service database design addresses this directly: each service has its own
schema, its own migrations project
(`Source/Hosting/MMCA.ADC.Migrations.SqlServer.{Identity,Conference,Engagement,Notification}`), and
its own `dbo.OutboxMessages`, so no service ever sees another's rows. The comment above that array
states the ownership rule as an invariant rather than a convention: each service is the sole migrator
of exactly one of these databases, and adding a service means adding its database name there.

**How the cutover ran, and what remains of it.** The Azure cutover was staged to prevent data loss:
a first deploy provisioned the four `ADC_*` databases empty while the apps kept reading `AtlDevCon`;
a one-time manual workflow then migrated them, copied the data and verified row counts, only ever
reading `AtlDevCon`; and a second deploy flipped the container-app connection strings.

What the template declares today is the finished state:

- Per-service connection strings are built from shared server and option segments, each ending in its
  own `Database=ADC_<Module>`, and reach each container app as a Key Vault secret reference (Identity
  reads its own through `DataSources__Identity__SQLServerConnectionString`).
- The comment above those strings records the invariant plainly: each service connects only to
  its own database, and `AtlDevCon` is not referenced there.
- Those four databases are the entire application data estate, and the template says so in as
  many words.

**`AtlDevCon` itself is gone (2026-09-02).** The archive database that the cutover left behind was
exported to a bacpac blob, then dropped by hand after its resource had been removed from the template.
What sits in `main.bicep` in its place is a comment block, not a resource: it records the drop, and
then that the bacpac itself was deleted on 2026-10-03, so no restore path remains. Reading that block
is the fastest way to learn that the "NEVER delete" instruction older documents carry was deliberately
superseded rather than forgotten. The archive section below summarizes the record.

**One SQL server, and an old warning that no longer has a target.** The same comment block still warns
about an unrelated SQL server named `atldevcon` (westus2) in this shared resource group. The DR
runbook is the current record: that server is gone (checked 2026-12-21), and ADC's
`adc-prod-sql2-<token>` in eastus2 is the only SQL server in the subscription. The resource group is
still shared, so the habit the warning teaches still holds: confirm that a resource is ADC's before
you scale or delete it.

**The cutover scripts were deleted on purpose (2026-08-30, commit `6323a7b9`).** Four artifacts do not
exist in the tree: `.github/workflows/cutover-per-service-dbs.yml`,
`scripts/copy-atldevcon-to-per-service-dbs.azure.ps1`,
`scripts/migrate-atldevcon-to-per-service-dbs.ps1` and
`scripts/migrate-atldevcon-to-per-service-dbs.sql`. They were single-use tooling whose own guard
rails made a second run wrong rather than merely redundant: the copy skipped any target table that
already had rows, so a re-run could not pick up anything written after the first one. Keeping a
dangerous single-use script in `scripts/` invites exactly that run. Git history before that commit
keeps the text, but their source database no longer exists, so they are a record and not a recovery
tool.

[Rubric §34, Architecture Governance] assesses whether the repository's contents reflect current
policy rather than accumulated history. Deleting spent one-time tooling, and then retiring the
archive database the cutover left behind, is that principle applied twice: first to `scripts/`, then
to `main.bicep`. Note the ordering the template records: Incremental mode never deleted the database
when the declaration left the template, so removing the resource and dropping the database were two
separate, deliberate acts.

---

## infra/SQL-REGION-MOVE.md, moving the SQL server between regions

**File:** `MMCA.ADC/infra/SQL-REGION-MOVE.md` (187 lines)

**What it is.** The runbook, and the record, of moving the four `ADC_*` databases from westus2 to
eastus2 on 2026-12-21. The apps run in eastus2, but the subscription blocked SQL there until Microsoft
lifted the restriction on request, so every SQL round trip crossed the country: a median of 66.8 ms
before the move, about 1 ms after it.

**When to consult.** When you meet `sql2` in a server name and wonder what happened to the first one,
when you look for a backup taken before the move, or before you change `sqlLocation` or the SQL server
name again. The template's comment on `sqlServer` gives the warning in one sentence: changing either
without a data copy first would start every service against an empty database.

**Why it is a runbook and not a parameter change.** An Azure SQL server cannot change region, so the
move needs a new server with a new name (`adc-prod-sql2-<token>` replaced `adc-prod-sql-<token>`). The
deploy that points the apps at the new server does not bring the data, and the services migrate and
seed at startup, so against an empty server they would serve an empty conference. The databases are
therefore copied before the pull request merges, and the deploy adopts them.

**The sequence.**

1. **Create the server** once with `az sql server create`, outside the template. The next deploy
   adopts it and applies the rest (firewall rule, auditing, retention policies, tags).
2. **Rehearse on one database** under a throwaway name. The rehearsal timed one copy at 205 s and
   showed that a copy of a read-only database is itself read-only.
3. **Stop writes:** set the four old databases `READ_ONLY WITH ROLLBACK IMMEDIATE`. Without a
   termination clause the statement waits indefinitely behind the apps' pooled connections.
4. **Copy the four databases** together with `az sql db copy`, wait until all are Online, set each
   copy back to `READ_WRITE`, and compare row counts.
5. **Merge.** The deploy rewrites the four connection-string secrets and rolls new revisions. The
   managed-identity users are contained in each database, so they travel with the copy.
6. **Verify:** the smoke step is green, SQL dependency targets name the new server, a write succeeds,
   and `dr-drill.yml` restores from the new server.

**What the record adds.** The first window was backed out: the deploy stopped at the chromium E2E gate
because a test still expected the old privacy effective date, so the old databases went back to
read-write and the apps never moved. The runbook keeps the lesson: before a cutover merge, search
`Tests/E2E` for every literal the pull request changes. The second window succeeded. Each one refused
writes for about 33 minutes, and no data was lost. The old server was deleted the same day, which also
deleted its point-in-time backups, so the runbook's own rollback section no longer applies. Its
long-term backups remain in westus2 until they expire (see the DR runbook below).

**What guards the region.** `deploy.yml` passes `SQL_LOCATION` as a committed literal (`eastus2`), and
`DataResidencyTests` checks that the region `PRIVACY.md` publishes matches it
([ADR-105](https://ivanball.github.io/docs/adr/105-data-residency-build-gate.html)), so the next move
cannot merge without its privacy statement.

[Rubric §12, Performance & Scalability] assesses whether latency is measured and the biggest cost
removed first. Putting the database next to the apps took about 65 ms off every SQL call without a
change to any query.

---

## infra/DISASTER-RECOVERY.md, DR runbook

**File:** `MMCA.ADC/infra/DISASTER-RECOVERY.md` (327 lines; not the Store file of the same name)

**What it is.** The authoritative disaster-recovery runbook for the ADC production environment.
Mandated by [ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html): every consuming app must declare RTO/RPO per failure scenario, document the
backup/restore mechanism, accept single-region risk in writing, and record restore drills in a
drill-result table that cannot stay empty.

**When to consult.** On any data-loss event, corruption, failed deployment, or region outage. Also
consult it when changing backup or retention settings, to see what the targets are. Day-2 alert
triage (what to do when an SLO alert fires) is the companion `infra/OPERATIONS.md`, not this file.

Cross-link: see the [IaC chapter](devops-iac.md) for how `infra/main.bicep` provisions the LTR
policies and alerts, and the [CI/CD chapter](devops-cicd.md) for the deploy rollback mechanism and
the freshness gates.

[Rubric §29, Resilience & Business Continuity] assesses whether the system has documented RTO/RPO
targets and a drilled restore procedure. The DR file addresses both: the objectives table and a
maintained drill ledger of ten rows, whose newest entry is a PITR restore of `ADC_Conference` on
2026-11-30 that completed in 58.7 min against the 2 h RTO and came back Online. The status block
reads that ledger as a rotation rather than as a single success: every `ADC_*` database carries a
recovery proof, and the number it quotes is the **slowest** measured restore in the ledger
(58.7 min), not the fastest. A second status paragraph is retained for the record; it closes TD-10 on
the strength of the original 2026-06-20 drill plus the Polly fault-injection tests in MMCA.Common and
the Azure Monitor SLO workbook (the `sloWorkbook` resource in `main.bicep`, embedding
`infra/workbooks/adc-slo-workbook.json`). The ledger is filled by hand from the drill's job summary,
so its newest row can trail the workflow's run history; the deploy gate reads the run history, not
the ledger.

[Rubric §11, Security] assesses credential hardening. The "Credential hardening" section documents
the out-of-band bootstrap for the shared `adc-prod-apps-identity` UAMI and its AcrPull grant, and for
the Key Vault (`adckv<resourceToken>`, RBAC-authorized) and its two role grants (Secrets User for
the apps, Secrets Officer for the deploy identity). The ACR admin user is disabled; runtime secrets
reach the container apps as `keyVaultUrl` references, so no plaintext secrets exist in Container App
environment variables. The runbook names the main contents of that vault: the SQL and Service Bus
connection strings, the RSA/JWT keys, the SMTP, OAuth and Anthropic secrets, and the gateway
synthetic-traffic key that lets the k6 load test bypass rate limiting. The full list is the set of
vault secret resources in `main.bicep`, which adds the Redis and Notification Hub connection strings,
the gRPC service-token key, the trusted-caller key and the origin-signing key. The bootstrap is
out-of-band for the same least-privilege reason the avatar grant is: the deploy identity has
Contributor but not role-assignment write, so `main.bicep` references the identity and the vault as
`existing` rather than creating them.

Two warnings in that section deserve a read before you type its commands. Purge protection on the
vault stops a Contributor from deleting and then purging every secret, and it is irreversible: a
deleted vault's name stays reserved for the 90-day retention window. And because the template only
references the vault, neither a deploy nor `what-if` sees drift in its RBAC mode, purge protection or
network access; the `az keyvault show` line in the section is the manual check, and as written it
reads purge protection only. Production runs one
identity per app (`USE_PER_APP_IDENTITIES`), so a rebuild that reaches that switch also needs
`bootstrap-identities.ps1`.

### Alerts and rollback, read against the template

The runbook's alerting and rollback paragraphs are summaries; the template and the workflow carry
the detail a first responder needs.

**Alert resource type, count and cadence.** The runbook lists six SLO scheduled-query rules over the
Log Analytics workspace, five evaluated every 15 minutes over a 15-minute window and the AI token
ceiling every 12 hours over two days. In `main.bicep` they are the `sloAlertSpecs` array,
materialized by the `sloAlerts` loop as `scheduledQueryRules` named `adc-prod-alert-<key>-v2` and
scoped to the Log Analytics workspace, not to the App Insights component. Beside the three
request-path rules sit `request-rejections`, `resilience-circuit-open` and
`ai-scoring-token-ceiling`, and `evaluationFrequency` and `windowSize` both fall back to `PT15M`. The
thresholds in the runbook's table match the specs. The operational and security rules outside that
array are only named there; `OPERATIONS.md` owns them.

The 15-minute cadence is a deliberate FinOps trade and the template shows its arithmetic: a
scheduled-query rule is billed per evaluation, and the 5-minute tier costs about $1.47/month per rule
against about $0.50 at 15 minutes. Because `windowSize` is also `PT15M`, consecutive evaluations
cover the data once with no overlap. The cadence fields are overridable per entry because one rule
genuinely needs a different shape: the AI token ceiling evaluates a two-day window twice a day, both
values pinned by ARM-side limits.

Two metric alerts sit beside the log-search rules. The Sev 1 gateway-availability rule
(`gatewayAvailabilityAlert`) is a metric rule because availability has no status-code confound and
never produced a false page. The broker dead-letter rule (`brokerDeadLetterAlert`) is a metric over
the Service Bus namespace rather than a log query because the dead-letter count sees causes that log
nothing at Error, or nothing at all.

[Rubric §13, Observability] assesses alerting and monitoring. The six SLO signals and their
severities are: failed requests (sev 2), request rejections (sev 3), average server response time
(sev 3), dependency failures (sev 2), a resilience circuit breaker opening (sev 2) and the AI scoring
token ceiling (sev 3). The request-path queries carry tuning a metric alert could not express: 401
and 499 are excluded from the failure counts; 404 and 429 are counted separately as rejection volume,
with the two crawler etiquette paths (`/robots.txt`, `/sitemap.xml`) excluded there; SignalR hub and
other WebSocket connections are excluded from the average-duration rule because they report
connection lifetime as request duration, as are background spans with no URL; that rule needs at
least five requests in its window; and a window in which a revision was deploying is skipped by both
the response-time and the dependency rule. The comments beside the specs name the pages that forced
the exclusions, which is the right level of evidence for a change that loosens an alert. Per-alert
triage lives in `infra/OPERATIONS.md` below.

**`ALERT_EMAIL` is required.** The runbook and the template agree: `alertEmailAddress` is a required
parameter with `@minLength(3)` and no default, it feeds the action group, and `deploy.yml` fails the
deploy when `vars.ALERT_EMAIL` is unset. A deployed environment therefore always has a configured
receiver.

**Deploy rollback.** The runbook describes the post-deploy gate as a revision-activation check on
every app followed by six HTTP probes through the Gateway and the UI, with an automatic
`az containerapp revision copy` back to the previous revision. The comments in `deploy.yml` hold the
reasoning for the activation gate: the HTTP probes alone cannot prove the new code is serving,
because a healthy Gateway keeps answering from the previous backend revision when the new one never
goes ready, which is exactly how a readiness regression stayed hidden for four days.

The rollback is narrower than the runbook's "auto-reverts every container app". The workflow
re-checks each app first: one whose newest revision is healthy and serving all traffic is left alone,
and the others go back to their newest active, healthy revision. Every failed smoke run ends with one
counted summary line (rolled back, skipped because the newest revision is live, no candidate revision,
rollback failed), because a probe failure on a fleet whose newest revisions all activated rolls
nothing back, and the summary has to say so rather than claim a revert. The run fails either way.

### Recovery objectives

The DR file targets three failure scenarios:

| Scenario | RPO | RTO |
|---|---|---|
| Accidental data loss / bad migration (within the retention window) | about 10 min | 2 h |
| Single service DB corruption | about 10 min | 1 h (PITR restore-as-new, swap name) |
| Full region loss | 1 h (geo-redundant backup replication lag) | 4 h (geo-restore plus redeploy) |

These are deliberately modest: ADC is a regional, non-24x7 conference app. Sub-hour multi-region
failover is explicitly not a goal.

### Accepted single-region risks

`DISASTER-RECOVERY.md` lists three knowingly-accepted single points of failure. Note the topology it
records: one resource group (`acc-rg`) and one region, eastus2, for the apps and the SQL server alike.
The SQL region is its own bicep parameter (`sqlLocation`) and stays separate because the server ran in
westus2 until the 2026-12-21 move.

- One Azure SQL server, `publicNetworkAccess: Enabled` with the Azure-services firewall rule,
  mitigated by geo-redundant PITR and LTR. This is also where the runbook records the end of the
  archive: the `AtlDevCon` database was exported to a bacpac and dropped on 2026-09-02, and that
  bacpac was itself deleted permanently on 2026-10-03, so no pre-cutover rollback copy exists. The
  next item in the runbook names the server, `adc-prod-sql2-<token>`, and records that its westus2
  predecessor was deleted on 2026-12-21 together with its point-in-time backups.
- One Container Apps environment, all apps `minReplicas: 1` **outside conference mode**. A zonal
  outage drops the app until Azure reschedules. The mitigation is declared rather than a judgment call
  made on the day: conference mode (`conferenceMode`, switched by the `CONFERENCE_MODE_UNTIL`
  repository variable on every deploy) keeps a second Gateway replica always on and holds the UI at
  its scaled maximum of four, so the two database-free front-door apps survive a single replica loss
  during the event; the first deploy after the window reverts it, and `cost-guard.yml` fails while an
  expired surge is still live. The procedure is the "Conference day" section of `OPERATIONS.md`,
  walked below.
- One Service Bus namespace (Standard) and one ACR.

### Backup posture

Two tiers, and nothing outside them:
- **PITR**: the Basic tier's 7 days of point-in-time restore on geo-redundant storage (the Azure
  default). Covers the "undo the last bad change" case with an RPO of minutes.
- **LTR**: long-term retention on all four live per-service databases, weekly P4W, monthly P12M and
  yearly P1Y at week 1, declared as the `serviceDatabaseLtr` resource in `main.bicep`.

The runbook says in the same section that the four `ADC_*` databases are the only databases on the
server, and that nothing of the retired `AtlDevCon` archive remains to back up.

### Recovery procedures

**Single database PITR restore.** Restore to a new name, validate, then rename or repoint via a
redeploy. The worked example uses `ADC_Conference`.

**LTR restore.** List available backups with `az sql db ltr-backup list`, then restore with
`az sql db ltr-backup restore`. Backups taken before the 2026-12-21 region move belong to the deleted
westus2 server: list them by location and old server name
(`az sql db ltr-backup list -l westus2 -s adc-prod-sql-<token> -d ADC_Conference`) and restore one with
the same command and its backup id. The last of them expires on 2027-12-02.

**Full region loss.** The deploy pipeline is region-parameterized (`sqlLocation` plus the RG
location), so recovery is the ordered "Rebuild from nothing" procedure run in a healthy region, with
the `AZURE_RESOURCE_GROUP` variable pointed at the new RG and that procedure's step 8 geo-restoring
each `ADC_*` database. There is no last-resort source for pre-cutover data: the runbook records that
the bacpac was deleted on 2026-10-03. The live `ADC_*` databases already hold that data, copied in at
cutover.

**Rebuild from nothing.** Nine ordered steps, for a new environment or a lost region. They exist
because `main.bicep` only references the shared apps identity, the Key Vault and the Notification Hub,
so `azure-setup.sh` plus a push is not enough: (1) resource group, deploy identity and OIDC;
(2) the foundation template once, to read the resource token from its `acrName` output; (3) the shared
apps identity with AcrPull; (4) the Key Vault and its two grants; (5) the Notification Hub, created
with `az rest` because template writes on that namespace never finish; (6) the first deploy, with
`skip_freshness_gates` and a justification when it is dispatched, since a new environment has no drill
or load history; (7) the blob grant, then a second deploy; (8) the geo-restore, for a region loss only;
(9) the staged switches, one at a time.

**What the drill does not cover.** The weekly drill exercises PITR only (see the drill section
below). Neither the geo-restore behind the 4 h full-region RTO nor an LTR restore has ever been
drilled, and that gap is accepted rather than closed: [ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)
records the decision not to add a quarterly geo-restore or LTR drill. Read the full-region row of the
objectives table and the LTR procedure as documented, not demonstrated.

**Storage account Shared Key.** The only consumer of the storage account key was the bacpac import
(`az sql db import --storage-key-type StorageAccessKey`), and the bacpac is deleted, so Shared Key is
off: `storageAllowSharedKeyAccess` in `main.bicep` defaults to `false`. The apps reach blob storage as
their managed identity over OAuth (`FileStorage__ServiceUri`, `DataProtection__BlobStorageUri`), and no
workflow calls `listKeys` on the account. Operators doing ad-hoc data-plane reads need **Storage Blob
Data Reader** (or Contributor) on the account and `--auth-mode login`. A restore that genuinely needs
the account key sets the `STORAGE_ALLOW_SHARED_KEY_ACCESS=true` repository variable and redeploys for
that restore only (the "Key-ring storage: Shared Key off (AI-4)" section of `SQL-MANAGED-IDENTITY.md`
has the evidence and the rollback). MMCA.Store, whose runbook keeps its legacy bacpac, does its one
manual import with `az storage account update` instead: shared-key access on for the import, off again
as soon as it succeeds.

[Rubric §11, Security] assesses credential hardening. An account key is a bearer credential to the
whole account; recording which single procedure kept it alive is what turns "disable Shared Key"
from a risky guess into a change with a known blast radius.

### Restore drill

`DISASTER-RECOVERY.md` defines the drill: PITR-restore a throwaway copy, confirm it comes
back Online, record the measured restore time, then delete the copy. Only a copy is ever created, so
the live databases are never touched. The file documents three ways to run it and names the scheduled
one as the enforcing path:

- **Scheduled**, the weekly cron, which rotates across the four live per-service databases by ISO week
  number so each earns a recovery proof roughly monthly. The retired `AtlDevCon` archive was never in
  the rotation and no longer exists as a database at all.
- **One-click**, the `dr-drill.yml` workflow's manual `workflow_dispatch`, for a chosen database (the
  four live `ADC_*` databases, defaulting to `ADC_Identity`) and a chosen point in time. It prints the
  drill-result row in the job summary, ready to paste into the ledger.
- **Local / CLI**, `pwsh ./scripts/dr-restore-drill.ps1 -SourceDatabase ADC_Conference` after
  `az login`.

All three wrap the same `az sql db restore`, verify, `az sql db delete` sequence; there is no `sqlcmd`
anywhere in the drill path.

The stated SLO is at least one successful drill per release train and after any backup or retention
change, with the restore completing inside the 2 h RTO; a missed or failed drill is called a
release-blocking regression for §29. A restore that passes but runs past the 1 h single-database
objective is flagged, never failed: the script prints a `WARN` line and a workflow warning, because a
failed drill blocks deploys and restore time is platform-side. The drill-result table is where the
SLO is cashed, and it carries ten rows:

| Drill date | Source | Result |
|---|---|---|
| 2026-06-20 | ADC_Conference (PITR) | PASS in 2.6 min, Online |
| 2026-07-20 | ADC_Identity (PITR) | PASS in 1.8 min, Online |
| 2026-07-20 | ADC_Engagement (PITR) | PASS in 2.3 min, Online |
| 2026-07-27 | ADC_Notification (PITR) | PASS in 2.1 min, Online |
| 2026-08-03 | ADC_Identity (PITR) | PASS in 4.4 min, Online |
| 2026-08-10 | ADC_Conference (PITR) | PASS in 2.1 min, Online |
| 2026-11-09 | ADC_Engagement (PITR) | PASS in about 26 min, Online |
| 2026-11-16 | ADC_Notification (PITR) | PASS in 25.6 min, Online |
| 2026-11-23 | ADC_Identity (PITR) | PASS in 45.9 min, Online |
| 2026-11-30 | ADC_Conference (PITR) | PASS in 58.7 min, Online |

Read the shape of that table, not just the last row. The first entry is the pre-rotation drill in
which one database stood in for all four; everything from 2026-07-20 onward is the rotation, and those
rows are the first recovery proofs `ADC_Identity`, `ADC_Engagement` and `ADC_Notification` ever had.
In the runbook each row also carries its `dr-drill.yml` run id, so every claim in the ledger is
traceable to an Actions run instead of resting on the author's word. The ledger has no rows between
2026-08-10 and 2026-11-09; the drills in that span exist only in the Actions history, which is the
record the deploy gate reads.

The spread is the other lesson, and it is large. Restores took 2 to 4 minutes through 2026-09-21 and
25 to 59 minutes from 2026-09-28 on, for every database, including `ADC_Notification`, which carries
no DML audit policy; the time is spent inside `az sql db restore` itself rather than in the workflow,
MMCA.Store's identical drill stays in minutes, and the cause is not established. Every drill in the
ledger passes the 2 h RTO, but the newest (58.7 min) sits at the **1 h** single-database-corruption
target, so the runbook records that row of the objectives table as one the drill does not demonstrate
with margin, and the status block quotes that slowest number. A ledger that keeps growing is what
makes a claim like "restores take about two minutes" falsifiable, and this one falsified it.

The proof is gated, not remembered. `dr-freshness` fails a deploy on either of two conditions: the
newest successful `dr-drill.yml` run is older than 8 days, or a drill job concluded `failure` or
`timed_out` and no newer run of the same job name succeeded (`failure-key-job-prefix: 'drill ('`). The drill job is named
`drill (<database>)`, so the failure key is per database: a red `drill (ADC_Notification)` keeps the
gate red until a newer `drill (ADC_Notification)` goes green, and a green run against another database
(next week's rotation, or a default `ADC_Identity` dispatch) cannot clear it. The rotation itself is
prose here but arithmetic in the workflow, which is the source of truth. The next section walks it.

---

## dr-drill.yml and dr-restore-drill.ps1, the ADR-009 restore drill

**Files:** `MMCA.ADC/.github/workflows/dr-drill.yml` (175 lines),
`MMCA.ADC/scripts/dr-restore-drill.ps1` (119 lines)

**What it is.** The automation behind the drill requirement above, in two jobs: `select` picks and
validates the target database and holds no credentials, and `drill` logs in to Azure via OIDC and
runs the PowerShell script, which does the restore, the timing, the verification and the cleanup,
and prints a drill-result row ready to paste into `infra/DISASTER-RECOVERY.md`.

**When it runs.** Both on a schedule and on demand, and the scheduled half is the one that carries
the §29 weight:

- **Weekly cron**, Mondays 06:00 UTC. This is the enforcing path: a throwaway-copy restore is cheap and
  is deleted immediately after, so recovery is proven continuously rather than whenever somebody
  remembers.
- **`workflow_dispatch`** for an ad-hoc drill against a specific database and restore point. The
  dispatch default is `ADC_Identity` with a 10-minutes-ago restore point.

The workflow grants only `contents: read` at the top level; `id-token: write` goes to the `drill` job
alone, beside `contents: read`, so the `select` job, which reads the dispatch inputs, can never mint
an Azure token. The `drill` job runs under `environment: production`, so its OIDC token carries the
environment subject that the deploy identity's single federated credential accepts (see the
`azure-setup.sh` section above), and it logs in with the same three `AZURE_*` secrets
`azure-setup.sh` printed. Both third-party actions it uses are pinned to a full commit SHA with the
human-readable version parked in a trailing comment: `actions/checkout@3d3c42e5...` and
`azure/login@a641126d...`.

[Rubric §32, Dependency & Supply-Chain] assesses whether third-party dependencies are pinned,
scanned, and cannot change underfoot. A Git tag is mutable, so `@v3` in a job that mints an Azure
OIDC token means a repointed tag could run new code with production credentials; the SHA pin removes
that path, and the `# v7.0.1` / `# v3.1.0` comments keep the pin readable and updatable.

**Why the drill shares the deploy's concurrency group.** The workflow joins the `prod-azure` group
with `cancel-in-progress: false`. Its comment gives the reason: the drill creates and deletes a
database on the production SQL server, and `deploy.yml` declares that every workflow mutating
production Azure state joins that same group, so a drill and a deploy (which migrates those very
databases) never run at the same time. Never cancelling an in-flight drill matches the deploy side,
for the reason the cleanup sweep below exists: a drill killed mid-restore never reaches the script's
own cleanup. The cost is queueing. A push to `main` that lands during a drill waits behind it, and the
drill job can take up to its 90-minute timeout. And because GitHub Actions keeps only one pending run
per concurrency group, a scheduled drill still waiting behind a deploy can be displaced by a newer
pending deploy; the 8-day `dr-freshness` window, wider than the weekly cadence and counted in whole
days, leaves about two days to notice, and a manual dispatch restores the proof.

[Rubric §17, DevOps & Deployment] assesses whether deployments are safe and repeatable. Serializing
every production-mutating workflow on one group turns "do not drill during a migration" from an
operator habit into a property of the pipeline.

Scheduled runs **rotate** across the four live per-service databases by ISO week number modulo 4, so
each live database gets a recovery proof roughly monthly. Which branch runs is decided purely by
whether the dispatch input is present, which is what lets one workflow serve both triggers. The chosen
database is echoed into the step summary and, more usefully, into the drill job's name: the job is
named `drill (<database>)` from the `select` job's output, so the run list records which database
every run proved, and the deploy gate keys a failure to that name (walked below). Note how the input
is read: the step declares `DISPATCH_DATABASE: ${{ inputs.source_database }}` and
`DISPATCH_RESTORE_POINT` as environment variables and the shell tests `"${DISPATCH_DATABASE:-}"`
instead of expanding the `${{ }}` expression inline, and the whole script runs under
`set -euo pipefail`, so an unset variable or a failed command stops the step rather than silently
rotating to the wrong database.

**How the inputs reach the PowerShell script.** The `select` job validates both dispatch inputs
before anything uses them. The database must be one of the four live names. The restore point must be
a whole number from 1 to 10000 minutes, with 10 as the scheduled default: 0 asks for a point newer
than the latest log backup, and anything past the 7-day PITR window cannot restore. Either would fail
inside the `drill` job, whose failure blocks the next deploy, while a refusal in `select` does not. It
publishes the validated values as job outputs. The drill step reads those outputs, never the raw
inputs, through its own `env` block: `DRILL_RESOURCE_GROUP` from `vars.AZURE_RESOURCE_GROUP`, and
`DRILL_SOURCE_DATABASE` and `DRILL_RESTORE_POINT_MINUTES_AGO` from the `select` job, then passes those
variables to the script. The workflow's own comment states the reason: values reach the script through
the environment rather than being interpolated into the command line, so a dispatch input cannot
inject extra PowerShell. This matters more here than in most jobs, because the step runs with an Azure
session that holds Contributor on the production resource group.

[Rubric §11, Security] assesses credential handling and injection resistance. Workflow expression
interpolation is textual substitution into the shell command before the shell ever sees it, so a
hostile input value becomes code; routing every input through `env` and quoting it turns the same
value back into data. The `type: choice` input constrains only the dispatch form: the REST API accepts
any string for a dispatch input, which is why the allow-list is re-applied in the `select` job rather
than trusted. Validation, `env` routing and quoting are three layers, and the job that sees the raw
input holds no Azure credential at all.

**Why the job gets 90 minutes.** The `drill` job carries a 90-minute `timeout-minutes`, and the
comment above it records why: the restore is platform time on Azure SQL, and it has grown from 2 to 4
minutes (every drill through 2026-09-21) to 25 to 59 minutes since 2026-09-28; the 2026-11-30 run
against `ADC_Conference` took 58.7 minutes, within two minutes of a 60-minute cap (run 46364439098). A
cap is a spend guard that costs nothing unless it is reached. The first raise, from 30 to 60, followed
the 2026-09-14 scheduled run (run 34838047421), which was killed at the 30-minute limit and recorded
no freshness proof. The limit matters beyond the drill itself, because the `dr-freshness` deploy gate
reads this workflow's run history. GitHub recorded that killed job as cancelled, not failed, so a
timeout does not trip the gate's per-database failure key, but it proves nothing either: unless a
newer drill succeeds, the last good proof ages past 8 days and the gate blocks the deploy (walked
below).

**The sweep that runs even when the drill does not finish.** A job cancelled at its `timeout-minutes`
is killed mid-step, so the script's own `finally` cleanup never runs. The workflow comment records the
incident that exposed this: the 2026-09-14 scheduled run was cancelled mid-restore and left
`ADC_Engagement-drill` behind, and the weekly rotation meant the next run targeted a different
database, so the script's name-specific stale-copy check would not have removed it either; the copy
sat at Basic-tier cost for five days. The last step, `Remove leftover drill copies`, therefore runs
under `if: always()`, which fires on success, failure and cancellation alike. It resolves the server
by the same `adc-prod-sql2-` name prefix the script uses, exits 0 with a workflow warning when no
server matches, and deletes every database whose name ends in `-drill`, not just the copy this run
created. The suffix filter is what keeps the sweep safe on a production server: the live `ADC_*`
databases never end in `-drill`, so the only names it can match are throwaway copies. One consequence
for a local run: a copy kept with the script's `-KeepCopy` switch for a manual row-count check is
deleted by the next workflow run, so finish that check before Monday 06:00 UTC. The step reads the
resource group through `env` like the drill step and runs under `set -euo pipefail`.

**`AtlDevCon` is gone from both ends of this pair.** The dispatch `choice` input and the `select`
job's allow-list offer only the four live databases, and the script's own `-SourceDatabase` default is
`ADC_Identity`. Both files record why: the archive was exported to a bacpac and dropped on 2026-09-02,
so it cannot be PITR-restored, and the workflow header adds that the bacpac itself was deleted on
2026-10-03, so there is no recovery path to drill at all. Leaving it selectable would offer an
operator a drill that fails for a reason unrelated to recoverability, and that failure would then
block the next production deploy through `dr-freshness`. Proving a retired archive restores would
prove nothing about the databases that take writes anyway.

[Rubric §29, Resilience & Business Continuity] is what this workflow serves: it converts the DR
runbook from a document into a measurement.

### Walkthrough of the script

**Parameters.** `-ResourceGroup` (default `acc-rg`), `-SourceDatabase` (default `ADC_Identity`),
`-RestorePointMinutesAgo` (default 10), `-TargetMinutes` (default 60, the single-database objective),
`-KeepCopy`, and `-SummaryPath` (the workflow passes `$env:GITHUB_STEP_SUMMARY`). The workflow passes
an explicit `-SourceDatabase` and `-RestorePointMinutesAgo` from the `select` job and an explicit
`-ResourceGroup` from `vars.AZURE_RESOURCE_GROUP`, so of these defaults only `-TargetMinutes` applies
to a workflow run; the others matter to a local CLI run.

**Server discovery.** Queries by name prefix (`adc-prod-sql2-*`) rather than hard-coding the
resource-token suffix, and throws a clear "Did you run 'az login'?" error when nothing matches.
Resolving from live Azure state is what lets the same script work against a rebuilt environment whose
token differs. The prefix is still a literal, so a server renamed as in the 2026-12 region move needs
an edit here and in the workflow's sweep.

**Stale-copy cleanup.** Deletes any `<SourceDatabase>-drill` left by a previous run, so the restore
name is free. Without it, one leftover copy would fail every later drill of that database on a name
collision, and the freshness gate would then start blocking deploys for a reason that has nothing to
do with recoverability. The check only covers the database being drilled this run, which under the
weekly rotation is usually a different one, so the workflow's `always()` sweep is what catches a copy
left by an earlier run against another database.

**Restore and timing.** A stopwatch brackets `az sql db restore`, and `$LASTEXITCODE` is checked
explicitly because a failing `az` call does not by itself throw in PowerShell. That elapsed time IS
the measured RTO reported in the drill row; it is not an estimate.

**Verification.** ARM-level: `az sql db show --query 'status'` must read `Online`, otherwise the drill
is a FAIL. A deeper row-count check is deliberately out of scope and needs `-KeepCopy` plus a manual
pass.

**Cleanup.** The delete sits in a `finally` block, so the throwaway copy is removed even when the
restore or the verification threw. A `finally` block cannot run in a process that GitHub Actions kills
at `timeout-minutes`, though, which is why the workflow backs it with the `always()` sweep described
above: between them, a weekly drill does not accrete paid databases.

**Objective check.** A passing restore slower than `-TargetMinutes` stays a PASS but gains a `WARN`
note in the drill row, a `WARN` line in the summary and, under GitHub Actions, a `::warning::`
annotation. It never fails the drill, because a failed drill blocks deploys and restore time is
platform-side.

**Result row and exit code.** Prints the markdown table row (date, source, PASS/FAIL, minutes, note)
to both the console and the job summary through the `Write-Line` helper, then exits 1 on anything
other than PASS, so a failed drill is a failed `drill (<database>)` job, which is what the deploy gate
looks for.

### What it does not do, and the gate that makes it matter

The drill never touches a live database and it does not gate production directly. The link to
production is its run history, checked by the `dr-freshness` step of `deploy.yml`'s single
`freshness` job. That job holds the four recency gates as four steps whose `name` and `id` are the
gate names, and every step after the first carries `if: ${{ !cancelled() }}`, so one stale proof never
hides the state of the others. The `dr-freshness` step calls the shared MMCA.Common composite action
`ivanball/MMCA.Common/.github/actions/freshness-gate` with `workflow: dr-drill.yml` and
`window-days: '8'`. It names no `required-jobs`, so the action runs in its success mode: it finds the
newest run that completed with `success` and fails the deploy when there is none or when that run is
older than the window. The comment on the step records why the gate can trust that run at face value:
`dr-drill.yml` has no skip-if-unchanged guard, so every successful run really performed a PITR
restore.

Success mode alone cannot see a database whose drill keeps failing while the rotation moves on, and
the step closes that gap with `failure-key-job-prefix: 'drill ('`. With a prefix set, the action also
walks the newest completed runs and fails the gate when a job whose name starts with the prefix
concluded `failure` or `timed_out` in some run and has not concluded success in any newer run; the
error names the job and the run. Because the drill job is named per database, a week that goes green
on `ADC_Engagement` cannot hide a red `ADC_Notification` from the week before: the gate stays red
until `drill (ADC_Notification)` passes again. A cancelled or skipped job neither blocks nor clears,
and a failure older than the newest `max-runs` completed runs (25 by default) is out of view. The
`freshness` job itself asks for only `actions: read` plus `contents: read` and runs on a 5-minute
timeout, because it is a handful of API reads and no restore cost per deploy.

Why a shared action rather than inline bash: the DR, load, cross-service and cross-browser steps all
call the same action, and so does MMCA.Store's deploy, so the staleness arithmetic, the failure key
and the break-glass rules live in one place and a fix is made once instead of in several drifting
copies. All four steps pin that action to a full MMCA.Common commit SHA with the release named in a
trailing comment, the same treatment the drill gives its third-party actions: a change to the shared
gate reaches this deploy only through a deliberate bump of the pin, never through a push to
MMCA.Common's `main`.

`freshness` sits in `deploy.needs`, and the deploy's condition requires it to have concluded
`success`, which means all four steps passed. Break-glass exists but is deliberately expensive to use:
the step forwards the `skip_freshness_gates` and `skip_justification` dispatch inputs to the action,
which skips only with a non-empty justification and writes that justification loudly to the step
summary and as a workflow warning.

The operational consequence for an on-call reader: **a red weekly drill blocks the next production
deploy** until the same database drills green again, and a weekly drill that never ran or was
cancelled blocks it once the last success is more than 8 days old. If a deploy fails on
`dr-freshness`, read the error: when it names a `drill (<database>)` job, re-run `dr-drill.yml` for
that database (and fix it first if it genuinely failed); when it says the proof is stale, any
successful drill refreshes it. Do not bypass the gate or answer a named failure with a different
database. The gate's full mechanics, the break-glass input and the sibling gates are
documented in the [CI/CD chapter](devops-cicd.md); the decision is
[ADR-064](https://ivanball.github.io/docs/adr/064-deploy-recency-gates.html).

---

## infra/OPERATIONS.md, day-2 alert triage runbook

**File:** `MMCA.ADC/infra/OPERATIONS.md` (1224 lines)

**What it is.** The alert-to-action companion to the provisioned observability: what to do when each
alert fires, how to read the SLO workbook, how to run conference day, the standard recovery moves,
and why production has no Aspire dashboard. It explicitly defers restore procedure, RTO/RPO and
accepted SPOFs to `DISASTER-RECOVERY.md`. Four procedures that are not alert triage also live here,
and all four are walked after the recovery moves below: credential compromise and rotation, origin
signing, JWKS signing-key rotation, and the security audit log archive. Its broker runbooks assume
MMCA.Common's native Service Bus transport, the one production runs since the MassTransit exit that
[ADR-118](https://ivanball.github.io/docs/adr/118-message-transport-library-policy.html) records (the
local AppHost defaults to RabbitMQ).

**When to consult.** When an alert email arrives from the `adc-prod-alerts-*` action group, whose only
receiver is the address in the `ALERT_EMAIL` repository variable, and about a week before a conference.

[Rubric §13, Observability & Operability] assesses whether alerts lead anywhere. A threshold with no
runbook is a page nobody knows how to answer, which is exactly what this file, and the build gate
below, exist to prevent.

### The pairing rule, enforced at build time

`ObservabilityConventionTestsBase` (in the `MMCA.Common.Testing.Architecture` package) pairs the
alerts declared in the consumer's bicep against the runbook sections in its `OPERATIONS.md`. ADC
subclasses it as `ObservabilityConventionTests` in `MMCA.ADC.Architecture.Tests` and wires it by
embedding both files in that project as manifest resources named `infra.main.bicep` and
`infra.OPERATIONS.md`. The base resolves those resources from the *derived* type's assembly, which is
the detail that lets one shared rule body serve every consumer repo. Four facts run:

1. **Monitoring view**: the bicep must declare at least one workbook or portal dashboard resource, so
   an alert's signal has a place an operator can look at it. `RequireWorkbook` defaults to `true` and
   ADC does not override it; its `sloWorkbook` resource satisfies the check.
2. **Non-vacuous floor**: at least `MinimumAlertSpecs` alerts must parse out of the bicep, defaulting
   to 3. ADC overrides it to six, the number of specs it declares, so a parse drift that discovered
   fewer would fail rather than pass vacuously.
3. **Forward direction**: every discovered alert key must have a `### ...-alert-<key>` heading in
   `OPERATIONS.md`, and that heading must carry the alert's current severity as the literal text
   `(sev N)`. Re-tiering an alert in bicep without touching its runbook heading fails the build.
4. **Reverse direction**: a runbook section for an alert bicep does not provision is an orphan and
   also fails the build.

The parse window is the text between `var sloAlertSpecs` and `resource sloAlerts`. In ADC's template
it holds six keys and six severities, so the gate discovers six specs.

ADC's six `###` sections are `adc-prod-alert-failed-requests-v2` (sev 2),
`adc-prod-alert-request-rejections-v2` (sev 3),
`adc-prod-alert-server-response-time-v2` (sev 3),
`adc-prod-alert-dependency-failures-v2` (sev 2),
`adc-prod-alert-resilience-circuit-open-v2` (sev 2) and
`adc-prod-alert-ai-scoring-token-ceiling-v2` (sev 3). The headings carry the same `-v2` suffix the
provisioned rules use, and that suffix is itself load-bearing: `main.bicep` warns that `-v2` is part
of the rule's identity in Azure, so renaming it would create a second rule beside the live one instead
of updating it. The gate matches `-alert-<key>` as a whole token with an optional `-v<digits>` suffix
(`HeadingNamesAlert`), so the version does not affect the pairing, but a longer name such as
`server-response-time-p99` cannot answer for `server-response-time`.

The request-path specs are tuned so each rule pages on one kind of trouble. `failed-requests`
excludes 404 and 429 alongside 401 and 499, because scanner probes and rate-limiter answers are
volume, not failure; that volume has its own sev 3 spec, `request-rejections`, which pages above 50
rows answered 404 or 429 in 15 minutes, crawler probes for `/robots.txt` and `/sitemap.xml` excluded.
Its runbook reads the paths to tell a scanner (nothing to fix) from a real route answering 404 after a
deploy (a regression) or 429s on many distinct callers (real attendees being throttled), and notes
that the conference-day load test pages it by design. `server-response-time` and
`dependency-failures` both skip any window in which a Container Apps revision was created or took
traffic, so a deploy's cold starts and a rollout's own transient peer failures do not page, and
`dependency-failures` also drops calls made inside an operation whose request answered 499, because a
caller that disconnected cancels its own downstream calls.

Two of the six need a closer look, because their remedy is not "fix the service". The
circuit-open alert fires on the first breaker opening, and the breaker closes itself once a probe
call succeeds, so the alert can auto-mitigate while the dependency is still sick: the runbook says
to treat it as "a dependency is down", not as "something needs restarting", and not to restart the
reporting service, which would send full traffic back at the sick dependency. The AI token ceiling
sums the `MMCA.Common.AI` meter's input and output tokens over a rolling two-day window against
`aiScoringTokenCeiling` (2,000,000 by default), and it is enabled only when a provider key is
deployed. It is the one alert rule on AI spend; the wider guard is the template's monthly
resource-group budget (`costBudget`), which emails the same address at 80% of actual and 100% of
forecast spend. It is also the one SLO spec with its own cadence, a `P2D` window evaluated every 12
hours, which the loop allows because the three cadence fields are per-entry overridable.

[Rubric §31, Cost / FinOps] assesses whether cost is actively managed. Putting a token budget behind
the same pairing gate as the availability SLOs means the AI spend alert cannot ship without a written
answer for who reacts to it.

### The operational alerts, and why their headings use four hashes

Twenty further alerts are provisioned outside the gated window: the eleven entries of
`scheduledQueryAlertSpecs` in `main.bicep`, materialized by one loop (`scheduledQueryAlerts`); seven
standalone scheduled query rules, for the log-ingestion cap, the auth-failure spike, the 403 burst,
key-ring access, and three behind the opt-in `enableSecuritySignalAlerts` flag (default `false`):
failed SQL sign-ins, Key Vault secret reads and registry pushes; and two metric alerts, the broker
dead-letter rule over the Service Bus namespace and the Sev 1 gateway-availability rule. The
runbook's preamble counts the same twenty and lists them by name. It also explains the heading
depth, and it is worth understanding rather than copying: the gate's heading regex
(`RunbookHeadingRegex` in `ObservabilityConventionTestsBase`) matches only a line that starts with
exactly three hashes followed by whitespace, so a `####` heading does not match it at all. That
makes these sections invisible to both directions of the gate. Promoting one to `###` would break
the build immediately, because the reverse-direction fact would see a runbook section for an alert
`sloAlertSpecs` does not provision and call it an orphan. The bicep records the same reasoning from
its side, and the reason the security rules are standalone resources rather than loop entries: the
loop pins severity 2, and the 403 burst is severity 3.

One reading rule spans the whole group: a log call that passes an exception is exported to
`AppExceptions`, never to `AppTraces`, so the outbox dead-letter, backplane and MCP rules read both
tables, the native-push rule reads `AppExceptions` only, and a triage query that names one table
misses the other half.

- **`adc-prod-alert-outbox-dead-letter`** (sev 2) fires on any row at Error or above whose text has
  "dead-lettered", except the broker pipeline's own line (it starts with "Integration event"), which
  the next alert owns. The threshold is 0, meaning first hit rather than a rate, because a hit is an
  integration event lost from a service's outbox. A dead-lettered internal command writes the same
  text and fires this rule too, so read which line fired: only rows that start with "Outbox message"
  are lost events. It reads both tables because the retries-exhausted line carries the last
  exception and the type-unresolvable variant does not. It is the loss alarm only: a slow or stuck
  outbox never dead-letters until its retries run out, so `outbox-backlog-age` below fires on row
  age first. Replay is manual: fix the cause, then reset the row's retry state, never its payload,
  and allow up to five minutes, production's 300-second fallback poll, before concluding the reset
  did not take.
- **`adc-prod-alert-broker-dead-letter`** (sev 2) is the consumer-side twin of the outbox
  dead-letter alert: the outbox delivered the event, but the consumer gave up on it. MMCA.Common's
  native transport gives every consuming host one queue that each of its topic subscriptions
  forwards into, and its receive pipeline (`BrokerReceivePipeline`) retries a failing message in
  process (`MessageBus:RetryLimit`, default 5), then schedules redeliveries on the same queue
  (`MessageBus:RedeliveryIntervalsSeconds`, default 60 s, 600 s, 3600 s), and only then dead-letters
  it into that queue's native dead-letter sub-queue, so a handler fault surfaces roughly an hour
  after its first failed attempt. The rule is a namespace metric rather than a log query on purpose:
  `DeadletteredMessages` split by `EntityName` counts what is sitting in each dead-letter sub-queue,
  so it also catches the poison-body, unknown-event and past-inbox-horizon dead letters that log
  only at Warning, the `origin-unverified` ones the origin signer refuses, and the broker's
  max-delivery-count dead letters that log nothing. It is filtered to the three host queues
  (Notification consumes nothing, so it has none), and it resolves once an operator has replayed or
  discarded the message. Without it a delivered-but-never-applied event would page nobody, because
  the outbox side reports success.
- **`adc-prod-alert-sql-dependency-failures`** (sev 2), threshold 10 failed SQL dependency calls
  over 15 minutes. Its value over the general dependency-failures SLO is attribution: every service
  owns exactly one database, so a burst names a service and a database instead of "some dependency".
  The runbook's closing step is the one that saves an incident: do not restart the service, because
  production sets `DatabaseInitStrategy=Migrate` and each service is the sole migrator of its own
  database, so a restart re-runs startup migrations against the same unreachable server and turns a
  read outage into a failed revision.
- **`adc-prod-alert-revision-activation-failed`** (sev 2) fires on the first
  `ContainerAppSystemLogs_CL` row whose `Reason_s` starts with "Deployment Progress Deadline
  Exceeded", the platform's report that a revision's readiness probe never went green. It exists
  because that failure mode is silent from outside: the platform keeps the previous revision
  serving, so the Gateway availability probe stays green while production runs older code, which is
  how the 2026-08-29 Redis readiness regression ran unnoticed. Its deploy-side twin is the
  revision-activation gate in `deploy.yml`, described in the [CI/CD chapter](devops-cicd.md).
- **`adc-prod-alert-signalr-backplane-errors`** (sev 2) fires on any Warning-or-above line whose
  logger category starts with `Microsoft.AspNetCore.SignalR.StackExchangeRedis`, threshold 0. It
  exists because a backplane failure is silent by design. When the backplane loses Redis, each
  Notification replica keeps serving its own connections, so a push issued on one replica silently
  stops reaching clients held by the other, and readiness stays green on purpose, because making
  Redis a readiness dependency would take the whole hub down during a blip.
- **`adc-prod-alert-outbox-backlog-age`** (sev 2) reads MMCA.Common's `outbox.oldest_pending.age`
  gauge from `AppMetrics` and fires on any sample above 900 seconds. It exists because the
  dead-letter rule cannot see a slow or stuck outbox: delivery normally takes seconds and the
  300-second fallback poll bounds an idle source, so a 15-minute-old row means the broker is
  refusing publishes or the drain cannot keep up, and neither dead-letters until every retry is
  spent. Its blind spot is written down rather than hidden: the gauge is sampled at the start of
  each processing cycle, so a processor that stops cycling freezes it, and a dead host is left to
  the availability and SQL rules.
- **`adc-prod-alert-outbox-broker-circuit-open`** (sev 2) fires on the first refused publish counted
  on `broker.circuit.open.count`. The outbox publishes to Service Bus through its own broker circuit
  breaker, built without Polly telemetry, so the `resilience-circuit-open` SLO rule cannot see it.
  Read it as the cause and backlog age as the effect: a count means one service's publishes are
  failing fast and its outbox is backing up behind them (each host has its own breaker).
- **`adc-prod-alert-live-broadcast-dropped`** (sev 2) fires on any Warning-or-above `AppTraces` line
  containing "Live channel broadcast dropped under backpressure". Engagement's
  `LiveChannelPublishQueue` drops a live broadcast (poll results, question updates) under
  backpressure, and every request still succeeds while attendees see a stale live view, so the drop
  line is the only signal.
- **`adc-prod-alert-native-push-failed`** (sev 2) fires on the first `AppExceptions` row at Warning
  or above whose template text has "native (OS-level) delivery failed". MMCA.Common's page-delivery
  handler (`DeliverPushNotificationPageInternalCommandHandler`) delivers on three legs, the in-app
  inbox, SignalR and the native OS notification through Azure Notification Hubs, and logs that line
  with the first failure when the native leg fails. The sender attempts every chunk on both
  platforms before it reports the failure, so one hit means some recipients missed the OS
  notification. It exists because the other two legs still deliver, so nothing else in the
  deployment fails when only the OS notification is lost.
- **`adc-prod-alert-internal-command-backlog-age`** (sev 2) is the internal-command twin of
  `outbox-backlog-age`: it reads MMCA.Common's `internal_commands.oldest_due.age` gauge and fires on
  any sample above 900 seconds. Production polls every 60 seconds, so a due row 15 minutes late
  means the processor is wedged or a handler keeps failing short of its last attempt.
- **`adc-prod-alert-mcp-tool-refusals`** (sev 2) pages above 10 refused or failed MCP tool calls in
  15 minutes on Conference's MCP endpoint. MMCA.Common writes one line per `tools/call` under the
  `MMCA.Common.Mcp.ToolCalls` logger category: a completed call logs at Information, below the
  exported floor, so only tool errors, exceptions and refusals reach the workspace. That makes a
  burst mean one of three things, a client probing tools it may not call, a client over its per-tool
  rate limit, or a tool that keeps failing, and the `mmca.mcp.tool.calls` counter splits them by
  tool and outcome. The line names the caller by subject claim or as `anonymous` and never records
  the tool arguments, so the audit trail does not become a second copy of personal data.
- **`adc-prod-alert-origin-refused`** (sev 2) fires on the first Error line that contains "and origin
  signing is enforced". A service checked the identity that travels with a broker message, an outbox
  row or an internal-command row, found its signature missing or wrong, and refused it: a row still
  runs, but with no user and no tenant, and a broker message is refused without running its handlers
  and waits in the dead-letter sub-queue, so the broker dead-letter alert fires too. The runbook sets
  the order of the two causes. Check first that the four services carry the same
  `MessageBus__OriginSigning__*` settings and the same vault secret, because a key changed in the
  vault reaches an app only with a new revision. If the keys are equal, assume a forged identity: find
  the message or row by the id in the line, and contain and rotate as in "Credential compromise and
  rotation". The line's outcome word is `unsigned`, `unknown-key`, `mismatch` or `malformed`. Until the
  key check explains the alert, nobody clears it by replaying the dead letter or by setting `Mode` to
  anything but `Enforce`.
- **`adc-prod-alert-log-ingestion-cap-reached`** (sev 2) is the alert that keeps the rest honest.
  The workspace carries a daily ingestion cap (`dailyQuotaGb` in `infra/foundation.bicep`), and when
  the cap is reached Log Analytics stops ingesting for the rest of the UTC day, so every other
  log-based alert silently evaluates empty data. The template records why that is a security concern
  and not just an outage: tripping the cap is a viable first move for an attacker (drive an error
  loop, then act unobserved). The rule queries `_LogOperation` because that table is cap-exempt and
  keeps recording after ingestion stops, and it uses a 1-hour window against a 15-minute cadence so
  ingestion-latency skew cannot drop the once-written cap record between two buckets. It also
  matches `ApproachingQuota`, not only `OverQuota`, so it pages early enough to raise the cap or
  stop the source before ingestion goes dark.
- **`adc-prod-alert-auth-failure-spike`** (sev 2) pages above 25 real failed sign-in events in 15
  minutes. It exists because `failed-requests` deliberately excludes 401 (and 429, which
  `request-rejections` counts as volume), so without this rule credential stuffing against the login
  route would produce only filtered-out responses and page nobody. The value is the sum of two
  parts: failed password sign-ins from the `mmca.auth.signin` counter with outcome
  `invalid_credentials` or `locked_out` (ADR-029 lockout), counted once at Identity; and every other
  401 or 429 on an `/Auth` route (refresh-token replay, registration throttling, the sign-in link
  and token endpoints), weighted by `ItemCount` and halved because each request is recorded at both
  the Gateway and the service hop. Both halves exist because of sampling: every host keeps 25% of
  traces, so an `AppRequests` row can stand for several requests, and a rule that counts rows
  undercounts real failures. A counter is never sampled, and `ItemCount` restores the weight of a
  sampled row; the comment names the KQL to re-check that weight after any release touching
  telemetry. The Gateway's own `auth-tight` 429s on `/Auth/login` never reach Identity, so a
  single-IP flood there is the request-rejections rule's to page, and this rule is for the
  distributed low-and-slow campaign whose failures each reach Identity. The overlap with
  `request-rejections` on a lockout storm is accepted; the two runbooks read it differently.
- **`adc-prod-alert-forbidden-burst`** (sev 3) pages above 20 `ItemCount`-weighted 403 rows in 15
  minutes, which, still double-counted across the two hops, is roughly 10 real denials. A 403 means
  the caller authenticated and was then denied by permission policy, which is close to zero in
  normal operation because the UI does not offer actions a user lacks the permission for. Sev 3
  because the two causes, a replayed token probing resources it does not own or a permission
  regression from the last deploy, are neither of them a middle-of-the-night page. This rule and the
  auth-failure spike keep a `PT15M` window, well inside the `P2D` cap on a scheduled-query window: a
  value past that cap compiles but fails the whole deployment at apply time, after the container
  apps have already moved.
- **`adc-prod-alert-key-ring-access`** (sev 2) watches `dataprotection-keys/keys.xml`, the Data
  Protection key ring behind every session cookie and antiforgery token: whoever reads it can mint a
  valid session for any user, organizers included. It reads the blob audit stream the storage
  account already sends to `StorageBlobLogs` and fires on any successful request on that container
  by a principal other than the identity and UI apps' identities, or authorized with the account
  key, a SAS, or anonymously. An anonymous success counts because it is how an out-of-band public
  ACL on the container would be read. Failed requests are left out as scanner noise (a scanner
  guessing container names on this public account is refused, and the `StatusCode < 400` filter
  drops it), `TrustedAccess` is left out because it is the storage resource provider acting for
  every template deployment, and `StatusCode` is cast with `toint()` because it is a string column
  and comparing it with a number fails the whole deployment at apply time. It adds no data source,
  so no ingestion cost. The comment also records what it does not watch: audit-trail DELETEs, which
  cannot be told apart from the daily retention purge under the template default, where the services
  connect as the SQL administrator.
- **`adc-prod-alert-sql-auth-failures`** (sev 2) pages above 10 failed SQL sign-ins on the ADC SQL
  server in 15 minutes, read from the server audit: password guessing against the administrator
  login, or an app still holding a rotated credential. It is one of three operational alerts behind
  the same opt-in flag, with `key-vault-secret-read` and `registry-push` below:
  `enableSecuritySignalAlerts` defaults to `false`, so a deploy that sets nothing adds no resource
  and no evaluation cost. The switch is the `ENABLE_SECURITY_SIGNAL_ALERTS` repository variable,
  flipped only after each rule's query has run once in Logs, because a scheduled-query rule whose
  query does not resolve fails the whole deployment at apply time. `deploy.yml` writes the parameter
  only when the variable is the literal `true`. The runbook records that the variable has been set
  on ADC since 2026-12-02, the day this rule's query resolved against the workspace. Repository
  variables live outside the tree, so check the repository settings for the current value.
- **`adc-prod-alert-key-vault-secret-read`** (sev 2, same opt-in flag) fires on any data-plane
  `SecretGet` by a principal that is not one of the app identities. The deploy identity writes
  secrets through ARM and never reads them, so it is not on the expected list. Anything but an
  operator read you can confirm means every secret that principal read is treated as leaked.
- **`adc-prod-alert-registry-push`** (sev 2, same opt-in flag) fires on any image push or import by
  an identity other than the GitHub deploy identity (`deployIdentityName`). It matters because a
  deploy re-tags an unchanged image from `:latest`, so a planted `:latest` would ship on a later
  deploy.
- **`adc-prod-alert-gateway-availability`** (sev 1) is driven by the standard web test that pings
  the public Gateway `/health` from three Azure locations every 900 seconds with a 2-of-3
  failed-location threshold. It is the only outside-in signal in the deployment, and it watches the
  single public entry point to the services (the UI app has its own public address, which no web
  test watches), which is why it is Sev 1: the alerts that read the app's own telemetry
  go quiet when the app is down. The triage carries two facts a first responder will otherwise get
  wrong: `/health` is the Gateway's full health aggregate, with one `downstream-{name}` check per
  service tagged `optional`, so a healthy Gateway can still fail the probe because a backend is
  unhealthy; and Identity, Conference and Engagement serve HTTP/2 cleartext only, so probing them
  without `--http2-prior-knowledge` reports a failure that is not there. The `optional` tag is why
  the alert and the Gateway's own health can disagree: those checks sit outside `/health/ready`, and
  the Gateway's readiness probe is `/alive`, which makes no downstream request at all. One failed
  backend therefore pages through this alert without marking the only Gateway replica unready, which
  would take the whole site down, healthy routes included; and a 30-second probe that fanned out to
  every service would keep idle service replicas off the Container Apps idle rate.

**The probe cadence in that section matches the template.** `OPERATIONS.md` describes the synthetic
probe as a 15-minute frequency evaluated over a 15-minute window. The web test is declared with
`Frequency: 900`, so each location probes every 15 minutes, and the alert's window is `PT15M` to
match. The template explains the window separately from the cadence, and the window is correctness,
not cost: at `Frequency: 900` a `PT5M` window would usually be empty, so the rule would evaluate
nothing at all, while `PT15M` holds exactly one result per location per window, which is what
`failedLocationCount` counts. With three locations and the 2-of-3 threshold, detection latency is
about 15 minutes.

[Rubric §31, Cost / FinOps] assesses whether cost is actively managed. The cadence changes on the
SLO rules and on the web test (both dated 2026-09-02 in the comments of `sloAlerts` and
`gatewayHealthWebTest`) are cost decisions taken with the billing model written down beside them,
and neither moved a threshold or a location. That is the distinction that keeps a cost change from
quietly becoming an alerting change.

[Rubric §11, Security] assesses whether attacks on the system are detected, not only prevented. The
auth-failure spike and the 403 burst watch the same request traffic the SLO rules filter out, from
the attacker's side, so excluding 401 and 403 from the availability signal never means nobody is
looking at them; the key-ring rule watches the one storage read that would let an attacker forge a
session without touching the request path at all.

### The one gap the gate cannot see

The pairing gate covers the six SLO specs, not the alert surface as a whole, and the governance note
says so: the operational alerts sit outside `sloAlertSpecs` by design (ADR-062) and are "on the
honour system: keep them in step by hand". One part has a check in ADC's own test project:
[`OriginRefusedAlertTests`](group-29-testing-infrastructure.md#originrefusedalerttests)`.EveryLogAlert_HasARunbookSection`
fails the build when an entry of `scheduledQueryAlertSpecs` has no `####` section with `(sev 2)` in its
heading. Nothing checks the seven standalone rules, the two metric alerts or the counts in the prose:
the preamble, the governance note, the `####` headings and the template all count twenty. When you add a
rule, count from the bicep, not the prose: eleven `scheduledQueryAlertSpecs` entries, seven standalone
scheduled-query rules (three of them off by default) and two metric alerts.

### Conference day

The "Conference day" section of `OPERATIONS.md` describes the conference-day surge as one switch.
The surge is declared in `main.bicep` as `conferenceMode` (default `false`) and driven by ONE
repository variable, `CONFERENCE_MODE_UNTIL` (`yyyy-MM-dd`, UTC). The deploy reads it on every run:
it rejects a malformed value and turns the mode on while today's UTC date is not past the variable,
so the first deploy after the date reverts the surge with no one remembering to. The runbook forbids
scaling by hand with `az`, because `cost-guard.yml` treats an out-of-band surge as drift and blocks
deploys; `cost-guard` is a deploy prerequisite. As the deploy gate it is called with `deploy_gate:
true`, under which a surge left over from an expired window does not block, because this deploy is
the one that reverts it.

What the mode changes, sized by the 2026-10-02 capacity review for about 400 concurrent attendees
against a 2026 peak of about 67:

- **Per-client-IP limits**, because a whole venue Wi-Fi is one NAT address: the gateway edge window,
  the gateway `auth-tight` policy, Identity's `auth-ip` limit, registrations per IP per hour and the
  UI host window all rise by an order of magnitude or more. Identity's `auth-ip` goes from 30 to
  1200 a minute rather than to 300 because it is one Redis window per IP shared by every Identity
  replica, so 1200 keeps the capacity four replicas had at 300 each. The template adds one more
  per-IP limit the runbook list does not name: Engagement's ticket-claim budget per client IP
  (`Tickets:MaxClaimAttemptsPerClientIp`) goes from 10 to 500 per 60-minute window for the day,
  while the per-account budget still applies.
- **Compute**: Identity at 1 vCPU / 2 GiB, because every sign-in is a PBKDF2-SHA512 hash and the
  2026-10-03 rehearsal, run when each hash took 600,000 iterations, saturated four 0.5 vCPU replicas
  at about five sign-ins a second. The runbook and the template both record that a new hash takes
  210,000 iterations and that a legacy 600,000-iteration hash is rehashed once verified. Conference,
  Engagement, the UI and the gateway run at 0.5 vCPU / 1 GiB, and all five apps can scale to four
  replicas; Notification keeps its baseline. The gateway keeps two replicas always on. The runbook
  says the same of the UI, but the template sets the UI's minimum equal to its maximum of four,
  because a scale-in would kill the Blazor Server circuits on the removed replica. Identity,
  Conference and Engagement keep a minimum of 1. The runbook gives the reason as each being the sole
  startup migrator and seeder of its database; the template says it is cost alone, because EF Core
  serializes concurrent migrations with a lock and a second replica starting at the same time is
  safe.
- **Databases**: all four `ADC_*` databases move online from Basic (5 DTU) to S2 (50 DTU), listed in
  `conferenceScaledDatabaseNames` and applied through the `conferenceMode` branch of the per-service
  database SKU. Conference and Engagement carry the attendee hot path: the rehearsal peaked
  Engagement at 6.5 DTU, above Basic's 5. The other two are there for different reasons: Identity
  reached 38 percent of Basic's 300 sessions, and Notification was never loaded in those rehearsals,
  so its size for 400 users is unproven. The runbook prices the choice at about $2.30 a day per
  database over Basic, so about $9.20 a day for the four and about $83 for a nine-day window, and
  notes that the $200 monthly budget only alerts and never blocks.

One gateway rule matters on the day: the gateway counts the calls the
server-rendered UI host makes for a visitor in that visitor's own per-IP window
(`GatewayRateLimiting:TrustedCallerMode`, default `PerVisitor`), so venue traffic that reaches the
gateway through the UI host draws on the same NAT window as direct calls. The k6 rehearsal calls the
gateway directly and cannot exercise that path, so the runbook adds a manual check at the
rehearsal's peak (two or three browsers on one network, then a KQL count of gateway 429s by client
address) and a day-of fallback, `GatewayRateLimiting__TrustedCallerMode=Exempt` set on the gateway
with `az`, which the next deploy removes again because `main.bicep` does not declare it.

The steps: set the variable about a week before and run the deploy; run the dress rehearsal,
`conference-day-load-test.yml` (manual only, a `workflow_dispatch` whose `mode` input is
`attendees`, `seed`, `hub` or `attendees-hub`, and it writes to production under the `production`
environment), first in `mode=seed` to register 400 synthetic accounts on the reserved
`loadtest.adc.invalid` domain (no confirmation email, never broadcast recipients), then in
`mode=attendees`, which must pass including `signed_in > 99%`; and after the conference, once the
date has passed, deploy once more to revert and delete the variable. Until that reverting deploy
runs, the scheduled `cost-guard.yml` fails as the reminder, and it runs daily at 07:00 UTC, so an
expired window or an out-of-band scale-up is reported within a day. The rehearsal with the mode OFF
is expected to fail on 429s; that is the baseline it proves. The synthetic accounts are neither
confirmed nor linked to a ticket, so the verified-participant rule refuses their votes, questions,
check-ins and feedback; a rehearsal that needs those writes turns the rule off with
`Engagement__RequireVerifiedParticipant=false` on the Engagement app, and the next deploy restores
it.

The two hub modes rehearse the live half of the day, which the HTTP run cannot see. `mode=hub` signs
in `hub_vus` attendees (default 400) and holds one SignalR connection each to the notification hub
through the gateway for `hub_hold_seconds` (default 600), and `mode=attendees-hub` runs both loads
at once, which is the conference-day shape. Both must pass `hub_handshake_ok > 99%` and `hub_dropped
< 1%`, and because `/hubs` skips the gateway edge limiters for every caller, the hub run measures
the Notification service itself, two replicas at most. The workflow validates every dispatch input
in the shell before k6 sees it, because `type: choice` binds only the UI and the REST API accepts
any string, and it caps the hold at 840 seconds because the 15-minute access token ends a hub
connection.

[Rubric §31, Cost / FinOps] assesses whether capacity tracks need. A date-bounded switch makes the
expensive footprint expire by construction instead of by memory, and the scheduled cost guard
catches the two cases the date cannot: a surge made by hand, and an expired window with no deploy
since. [Rubric §29, Resilience & Business Continuity] is served by the same switch: it is what keeps
more than one front-door replica alive during the days a replica loss would matter most.

### Recovery moves

The "Recovery moves" section of `OPERATIONS.md` is the fast reference: roll a bad revision back with
`az containerapp revision list` and `revision copy`, follow `DISASTER-RECOVERY.md` for a database
restore, re-run the referenced workflow when a freshness gate blocks a deploy, and revert a surge.
Its database-restore entry quotes the measured restore time as it is, 2 to 4 minutes through 2026-09
and 25 to 59 minutes since, both inside the 2 h RTO. Its freshness quick-reference names three
windows, and each one matches the step that enforces it: `dr-freshness` 8 days, `load-freshness` 35
days, `cross-service-freshness` 5 days. Those numbers live in two places, so treat the workflow as
the source of truth and re-check the runbook line whenever a window moves: `deploy.yml` enforces a
fourth window the quick reference does not name, `cross-browser-freshness` at 10 days, which is the
drift this pairing produces whenever a gate is added and the prose is updated separately. The quick
reference also says only "re-run the referenced workflow"; for `dr-freshness` that means a drill of
the database whose job failed, because the gate's failure key is per database (see the drill section
above).

The two surge entries are worth reading as a pair. The routine revert is the conference-day step:
deploy once `CONFERENCE_MODE_UNTIL` has passed, then delete the variable. The other is a deadlock
breaker: if someone surged by hand with `az` and the variable is unset, `cost-guard` blocks every
deploy and a plain re-run cannot clear it, because the deploy job needs `cost-guard` to pass. The
way out is to set the variable to yesterday, because with an expired window the gate lets a
surged footprint through and the deploy it allows applies `main.bicep` at baseline (inside the window
the gate also passes, but the deploy keeps the surge);
then delete the variable and re-run `cost-guard.yml` to confirm.

The last entry answers the first instinct of anyone used to VMs: the runtime images are chiseled,
with no shell, package manager, `curl` or `dotnet-dump` inside a running replica, so `az
containerapp exec` has nothing to run and diagnosis goes through App Insights and the console log
stream instead. The runbook names the image as `aspnet:10.0-noble-chiseled-extra`; that is the base
of the second framework line only. The default `net11.0` build of every Dockerfile uses
`aspnet:11.0-resolute-chiseled-extra`, which is just as bare.

### Credential compromise and signing-key rotation

Four sections sit between the recovery moves and the governance note: two procedures for keys and
credentials, the origin-signing key, and the audit log archive. **Credential compromise and
rotation** is for a secret that may have left its owner, or a security alert (`key-ring-access`,
`auth-failure-spike`, `sql-auth-failures`, `key-vault-secret-read`, `registry-push`) that points at
one: contain, rotate, revoke sessions, check what was done with it, record it. Containment comes
first and targets principals rather than values: delete the deploy identity's
`github-env-production` federated credential (the deploy stops until `azure-setup.sh` recreates it),
or remove the role assignments of a suspect app identity, read and deleted with `az rest` because
`az role assignment list` can misreport on this tenant. The rotation table names every secret class,
where it lives and how to rotate it, each one a redeploy or a single CLI call. Its RS256 row is the
one to read twice: a leaked private key is a hard cut with no overlap, because every token signed
with it, a forged one included, must stop validating. The deploy identity's three `AZURE_*` secrets
are identifiers, not credentials, so there is nothing to rotate there, only a principal to contain.

**JWKS signing-key rotation** is the planned change with no leak, and it keeps live tokens valid:
generate the new pair offline at 3072 bits, switch signing to it and keep the outgoing public key
published in the same deploy, then retire the old key after the 7-day refresh-token lifetime,
checking the published `kid` values with `curl` at each step. The overlap is driven entirely through
the pipeline, with no hand-edited environment variables. The operator puts the outgoing public PEM
in the repository secret `JWT_RSA_PREVIOUS_PUBLIC_KEY_PEM` and makes sure the `jwksKeyId` default
names a kid not used before while the template's own `previousJwksKeyId` names the outgoing one.
Before the template is applied, the "JWKS rotation guard (kid pair)" step of `deploy.yml` checks
that pair: the two kids may never be equal while a previous key is set, and when the deploy changes
the signing kid, `previousJwksKeyId` must equal the kid the live JWKS publishes first. It skips with
a warning when the live JWKS cannot be read, so an outage hotfix still deploys. The deploy passes
that secret on as `rsaPreviousPublicKeyPem` only when it is set. The template stores it in the
`rsa-previous-public-key-pem` vault secret, which is written as `unused` when the parameter is empty
so the vault shape and the per-secret grant in `bootstrap-identities.ps1` always have a target.
While it is set, Identity publishes and accepts the key under the outgoing kid through
`Jwks__AdditionalKeys__0__*`, and its RSA key-size floor drops from the 3072-bit library default to
2048 so the pre-rotation 2048-bit key still loads. Step 3 is just deleting the secret and deploying
again: the additional key and the floor override leave with it. A malformed PEM or a repeated kid
fails Identity at startup, so the smoke gate catches it before traffic moves. Separating the leak
path from the planned path is what keeps a routine rotation from signing every user out while making
sure a real leak does. MMCA.Store carries the same pair of procedures
(`MMCA.Store/infra/OPERATIONS.md`).

**Security audit log archive** answers a forensic gap: the workspace keeps 30 days of interactive
retention, too short to scope a slow-burn compromise noticed weeks later. `enableSecurityLogArchive`
raises the listed audit tables to 365 days of total retention, leaving the interactive window alone
and putting days 31 to 365 in the cheaper archive tier. The list holds only `StorageBlobLogs`, the
avatar and key-ring account's reads, writes and deletes. Azure refused the same update on the
classic tables that carry the other audit streams (`AzureDiagnostics`, the two Container Apps log
tables) on 2026-12-04, and one refused table fails the whole deployment, so adding them back needs a
table migration first, recorded as a separate decision. The Key Vault and SQL audits get their year
from storage instead: their diagnostic settings also write to an audit archive account
(`auditArchiveStorage`), whose lifecycle rule deletes each blob 365 days after it was last written.
With SQL in the main region one account holds both streams; a second is declared only when
`sqlLocation` differs, because a diagnostic setting can write only to storage in its source's
region. The Service Bus operational logs and the console and system logs stay at 30 days. That
failure mode of a refused table is also why the switch is opt-in twice: the parameter defaults to
`false` and the deploy writes it only when the `ENABLE_SECURITY_LOG_ARCHIVE` repository variable is
the literal `true`. [Rubric §30, Compliance/Privacy] assesses whether retention and audit
obligations are met by design; here a year of storage-access audit is kept at archive-tier cost
without lengthening the interactive window that holds personal data in other tables. [Rubric §31,
Cost/FinOps] assesses whether spend is a deliberate choice; the archive tier is billed per GB
stored, far below interactive retention, and ingestion is unchanged.

**Origin-signing key.** MMCA.Common's `MessageBus:OriginSigning` has the Identity,
Conference, Engagement and Notification services share one key, and `infra/main.bicep` only
references its vault secret as an `existing` resource, so the secret must be in the vault before
`arm-deploy` runs. The deploy's "Ensure the origin-signing key exists" step creates it once and
never again: it reads the secret name from the compiled template instead of hard-coding it, insists
on exactly one `adckv*` vault in the resource group, reuses an existing secret unchanged, and fails
rather than generating when the read fails for any reason other than `SecretNotFound`. The reason is
in the comment: a key minted on every deploy would rotate it and fail every message and row still in
flight, and a second key would break signing. A new key is 48 random bytes written to a `0600` temp
file that `az keyvault secret set --file` reads, so the value never reaches a command line or the
log, and a run that did create one ends with a warning. Under per-app identities the services can
read it only after `bootstrap-identities.ps1` grants `origin-signing-key-adc1` to those four apps,
so the order is: create the key, run that script, then deploy. Signing is set to `Enforce` with a
fixed cutoff of 2026-12-12T18:00:00Z: past it, a broker message that fails verification is
dead-lettered with reason `origin-unverified`, and an outbox or internal-command row that fails runs
with no user and no tenant. The cutoff is a literal because a computed date would reopen the
unsigned window on every deployment. [Rubric §11, Security] assesses whether secrets are generated,
stored and granted with the least exposure; here the key goes from `openssl` to the vault through
one temp file, is never logged, and under per-app identities is granted only to the four apps that
sign and verify with it.

### Why there is no Aspire dashboard in production

`OPERATIONS.md` closes the file by answering the question every new operator asks. The
absence is a decision ([ADR-098](https://ivanball.github.io/docs/adr/098-aspire-orchestration-not-testing-or-dashboards.html)), not an omission, and it rests on three facts.

The production telemetry stream is deliberately thinned, so a full-fidelity dashboard would have
nothing extra to show: `main.bicep` sets `Telemetry__TracesSampleRatio=0.25`, an OpenTelemetry log
floor of `Warning` so Information is not exported to `AppTraces` (it still reaches container stdout,
and Serilog is the only console writer, so each line lands in `ContainerAppConsoleLogs_CL` once),
`Telemetry__DisableHttpClientMetrics` and `Telemetry__DisableRuntimeMetrics` (together about 65% of
AppMetrics ingestion when measured), `Telemetry__DisableAspNetCoreMetrics` for the ASP.NET Core
meter family no alert reads, `AzureMonitor__EnableLiveMetrics=false`, and
`OTEL_METRIC_EXPORT_INTERVAL=300000` against a 60-second default. Find them in the template by
variable name (`traceSampleRatioEnv`, `otelLogLevelEnv`, `metricExportIntervalEnv` and their
neighbours), not by the line range the runbook quotes, which is out of date. The dashboard's value
is live, unsampled, per-request detail, which is exactly the data production does not carry.

The durable operational surface is the workspace, not a dashboard: the alert rules and their action
group, the SLO workbook, and KQL over `ContainerAppConsoleLogs_CL`, `AppRequests` and
`AppDependencies` all survive a revision restart and stay queryable weeks later. And the ACA
dashboard component is ephemeral and full-fidelity, which is the wrong pair for production: it holds
its data in the running container's memory, so a restart discards it, while ingesting at exactly the
fidelity the settings above were tuned to avoid.

[Rubric §31, Cost / FinOps] meets §13 here: the observability posture is shaped by ingestion cost,
and the runbook records that trade-off where an operator will actually hit it rather than leaving it
implicit in the bicep.

---

## infra/SQL-MANAGED-IDENTITY.md, staged passwordless-SQL runbook

**File:** `MMCA.ADC/infra/SQL-MANAGED-IDENTITY.md` (336 lines)

**What it is.** The runbook for moving the four service apps from SQL-login (password) auth to Entra
managed-identity auth against their per-service databases, the further identity-hardening stages
that build on it (one identity per app, Entra-only SQL sign-in, keyless Redis and Service Bus, Shared
Key off on the key-ring storage account), and the written acceptance of the SQL data plane staying
on public network access with no VNet.

**When to run.** Only when deliberately advancing that hardening. Nothing here is on the normal
deploy path: the three SQL knobs are default-safe, so a deploy with the defaults changes nothing
(the runbook's knob table lists them).

[Rubric §11, Security] assesses credential hardening. **All three stages have been run in ADC
production.** The template default is still `false`, because that is what makes a fresh environment
start on password auth and each stage independently deployable, but the deployed value comes from a
repository variable, not the default: `deploy.yml` reads `vars.USE_MANAGED_IDENTITY_SQL` and
rewrites the parameter to a literal JSON `true` when the variable is `true`. All three variables are
set in `ivanball/ADC` (`USE_MANAGED_IDENTITY_SQL`, `SQL_AAD_ADMIN_LOGIN` and `SQL_AAD_ADMIN_OID`,
all dated 2026-06-28), so the deployed apps use passwordless `Active Directory Managed Identity`
connection strings. The first of the later stages is on too: `USE_PER_APP_IDENTITIES` has been
`true` since 2026-12-08, so each service signs in as its own identity. `OPERATIONS.md` says the same
to an on-call engineer: passwordless SQL, per-app identities.

Note for a reader trying to verify this: the live value is repository configuration, not source, so
read it with `gh variable list -R ivanball/ADC`. Reading `main.bicep` alone gives the opposite
impression. [ADR-061](https://ivanball.github.io/docs/adr/061-runtime-secret-management.html)
records the staging mechanism, and that production is past the default.

### Why staged, and the three stages

The migration is staged because managed-identity auth needs a database user mapped to the identity
(`CREATE USER ... FROM EXTERNAL PROVIDER`), which is data-plane T-SQL that must run as an Entra
admin. The deploy principal holds Contributor, not SQL AAD-admin, so it cannot perform that grant.
Flipping the connection strings before the grants exist cuts every service off from its database.
Password auth keeps working through all three stages, because they do not set
`azureADOnlyAuthentication`, so each stage is independently deployable and reversible. Turning
password sign-in off is a separate, later stage with its own parameter,
`sqlEntraOnlyAuthentication`, which sets `azureADOnlyAuthentication: true` through a conditional
resource (`sqlEntraOnlyAuth`); see "The stages after passwordless SQL" below.

1. **Stage 1, add the Entra admin**. Set the `SQL_AAD_ADMIN_LOGIN` and `SQL_AAD_ADMIN_OID`
   repository variables; `deploy.yml` folds them into the bicep parameter file, and `main.bicep`
   provisions the AAD admin only when the object id is non-empty. Additive, zero app impact.
2. **Stage 2, grant the identity in each database**. Connect to each of the four `ADC_*` databases
   as the Entra admin and run `CREATE USER [adc-prod-apps-identity] FROM EXTERNAL PROVIDER` plus
   `ALTER ROLE db_owner ADD MEMBER`. `db_owner` because each service is its own sole migrator and
   applies DDL at startup (the same stage names the tighter alternative, which is what the per-app
   stage below uses).
3. **Stage 3, flip the apps**. Set `USE_MANAGED_IDENTITY_SQL=true` and deploy; `main.bicep` swaps
   the auth segment of every connection string to `Authentication=Active Directory Managed Identity`
   with the managed identity's client id and no password. No app-code or package change is needed:
   `Microsoft.Data.SqlClient` honours the keyword and `Azure.Identity` is already present
   transitively.

**Rollback** is unsetting the variable and redeploying: the password path stays in place through
these three stages, and the per-database users are inert when unused.

**Accepted risk.** The SQL server keeps `publicNetworkAccess: Enabled` and the `AllowAzureServices`
rule, because there is no VNet and moving to a private endpoint would require recreating the
Container Apps environment (and therefore every container app). The compensating controls are a TLS
1.2 minimum, Key Vault secrets reached through the managed identity, and, with stages 1 to 3
complete, no shared SQL password in the data path at all, so network reachability no longer implies
credential exposure.

### The stages after passwordless SQL

The file continues past the three-stage migration with four further hardening sections. Each switch
in them is a repository variable mapped to a bicep parameter, with its own rollback:

- **One identity per app (AI-1)**. `USE_PER_APP_IDENTITIES` drives `usePerAppIdentities` (default
  `false`), so each app runs as its own identity instead of the shared `adc-prod-apps-identity`. The
  checklist runs `scripts/security/bootstrap-identities.ps1` with `-WhatIf` first, then for real,
  then creates the per-database users (`db_datareader`, `db_datawriter` and `db_ddladmin`, never
  `db_owner`), verifies them and flips the variable. With it on, `KeyVault__Uri` is empty, so a host
  reads only the secrets its app references.
- **Entra-only sign-in (AI-2)**. `SQL_ENTRA_ONLY_AUTH` drives `sqlEntraOnlyAuthentication`, which
  sets `azureADOnlyAuthentication` on the server, so password sign-in stops working. The template
  applies it only when managed-identity SQL is on and an Entra admin is provisioned, so the flag
  alone cannot strand an app. The section lists the checks that make the flip safe, and one trap:
  clearing the variable does not turn Entra-only off, because an incremental deploy leaves the
  server's setting alone, so the rollback starts with `az sql server ad-only-auth disable`.
- **Redis and Service Bus: identity sign-in, then keys off (AI-3)**. Four variables: two sign the
  services in to Redis and Service Bus with their identities, and two switch the Redis access keys
  and the Service Bus SAS off. The template honours a keys-off flag only on top of its identity
  flag, and the rollback runs in reverse order, one deploy each: clear the keys-off flag first.
- **Key-ring storage: Shared Key off (AI-4)**. `STORAGE_ALLOW_SHARED_KEY_ACCESS` drives
  `storageAllowSharedKeyAccess`, which defaults to `false`, so the variable exists only as the
  rollback: it turns the account key back on, for example for a restore that needs it.

---

## The AtlDevCon archive, recorded in the DR runbook

**Where it lives:** `MMCA.ADC/infra/DISASTER-RECOVERY.md` and the "AtlDevCon: ARCHIVED then DROPPED"
comment block in `MMCA.ADC/infra/main.bicep`. There is no separate post-cutover runbook: once the
archive was gone, the step-by-step downgrade, export and drop record was retired, its final state
lives in the DR runbook, and git history keeps the full text.

**What it records.** The legacy `AtlDevCon` database was exported to a bacpac and dropped on
2026-09-02, and the bacpac was deleted permanently on 2026-10-03 by the owner's decision, as
personal data with no remaining purpose; blob soft delete and versioning were off, so no copy
remains, and the empty `sql-archive` container stays. Its data had been copied into the live `ADC_*`
databases at cutover, so no pre-cutover rollback copy exists and none is needed. The template adds
the ordering that made the drop safe: the resource declaration left the template first, Incremental
mode left the database in place, and the operator dropped it by hand afterwards.

**When to consult.** When someone asks for the pre-cutover data (the answer is that it exists only in
the live databases), when you are rebuilding after a disaster and want to know why there is no
archive, or when you meet a "NEVER delete" instruction in an older copy of a document and need to
know it was retired deliberately.

[Rubric §31, Cost/FinOps] assesses whether cost is actively managed and right-sized. The archive was
retired on a measurement rather than a guess: 32 MB of data and **0 DTU for the whole summer** while
still billing as a Basic database.

[Rubric §8, Data Architecture] assesses data lifecycle and migration hygiene. Retiring the data
estate's last legacy member happened in recorded steps, and the later deletion of the export is
recorded with its date, its reason and its consequence rather than performed silently.

[Rubric §30, Compliance, Privacy & Data Governance] assesses whether personal data is kept only as long as it has a
purpose. The archive was deleted as personal data with no remaining purpose, by the owner's
decision, and the runbook states plainly that no copy remains. Writing down that the deletion is
irreversible is what makes it auditable.

**"Not ours": the `atldevcon` SQL server.** An unrelated server of that name, older than MMCA, used
to share the resource group. The DR runbook records that it is gone: a check on 2026-12-21 found no
SQL server in the subscription other than `adc-prod-sql2-<token>`. The `main.bicep` comment still
warns about it as if it were there. The lesson stands: in a shared resource group a name collision
is a real operational hazard, and writing down which resource is not yours is the mitigation.

---

## play-store-capture.ps1, Android screenshot capture

**File:** `MMCA.ADC/scripts/play-store-capture.ps1` (150 lines)

**What it is.** A PowerShell 7 script that captures a screenshot from an attached Android device or
emulator via `adb screencap` and saves it as a deterministic-filename PNG under
`store-assets/play-store/raw/`.

**When to run.** When preparing or refreshing Google Play Store screenshots. Run once per slot (for
example `01-home`, `02-sessions`) on a device or emulator that is showing the correct screen. Eight
slots exist: the script's `-Slug` `ValidateSet` accepts only those, and the companion compose
script's lineup defines the same eight.

[Rubric §30, Compliance/Privacy] assesses how personal data is handled across its lifecycle. The
`raw/` directory is gitignored because a capture can contain the signed-in test user's data; only the
composed `screenshots/` set is committed (`store-assets/play-store/README.md`).

### Walkthrough

**Slug-based filenames.** Raw captures are saved as `<slug>.png` under
`store-assets/play-store/raw/`, with the directory created on first use. Deterministic names mean
the compose script can look them up by slug key without a manifest file.

**`-List` switch.** Lists the slots already captured, with file size and timestamp: a quick sanity
check before a composing session.

**`adb` resolution.** Prefers `adb` on `PATH`, then falls back to the well-known SDK path
(`C:\Program Files (x86)\Android\android-sdk\platform-tools\adb.exe`), and throws an actionable
error when neither exists.

**`exec-out` not `shell screencap`.** Uses `adb exec-out` to stream the PNG binary straight into the
output file. The comment directly above the call gives the reason: plain `adb shell screencap` on
Windows applies CRLF translation to the binary stream, which corrupts the PNG. A capture smaller than 1024 bytes is
deleted and reported as an error rather than kept: the error asks whether the device is awake and
unlocked.

**Dimension read from IHDR.** Reads the PNG IHDR chunk (bytes 16-19 width, 20-23 height, big-endian)
to print the captured resolution. A landscape capture (width greater than height) emits a warning,
because Play Store phone screenshots must be portrait.

---

## play-store-compose.ps1, Play Store screenshot compositor

**File:** `MMCA.ADC/scripts/play-store-compose.ps1` (193 lines)

**What it is.** A PowerShell 7 script that reads raw captures from `store-assets/play-store/raw/`,
wraps each into a 1080x1920 branded canvas, overlays a caption and subtitle from a hard-coded
lineup, and writes the finished PNG to `store-assets/play-store/screenshots/`. The composed images
satisfy Play Console's aspect-ratio requirement: Pixel emulators capture at 1080x2400 (9:20), which
Play Console rejects as too tall, and the script guarantees a compliant 1080x1920 (9:16) result.

**When to run.** After `play-store-capture.ps1` has captured all needed slots. Run with no `-Slug`
to compose the full set, or `-Slug <slug>` to recompose one slot (it fails with a clear error when
no raw capture matches). Run with `-NoCaption` for a plain brand-framed variant with no text, which
also shrinks the reserved caption band from 280 px to 80 px. The canvas stays 1080x1920 either way,
so the script does not produce the 1024x500 feature graphic.

[Rubric §30, Compliance/Privacy] assesses how personal data is handled. The composed images are
public, so the README tells the operator to capture the signed-in slots with a seeded demo account,
never a real customer account. The script checks none of this: it only frames what was captured.

### Walkthrough

**Lineup.** Eight slots are defined inline with slug, caption (large bold white text) and subtitle
(smaller cyan text). The comment above `$lineup` notes that the lineup must be kept in sync with
`store-assets/play-store/README.md` and with the `-Slug` `ValidateSet` in `play-store-capture.ps1`,
all three together; the README's table matches all eight slugs, captions and subtitles exactly. A
missing lineup entry does not fail the run: the slot renders without a caption and a warning is
written.

**Brand colors.** Three colors: `brandTeal` (`#0D7377`), `brandCyan` (`#14FFEC`) and `brandTealDark`
(`#094F52`). The canvas uses a vertical gradient from teal to dark teal for depth.

**`System.Drawing.Common` assembly.** The script loads `System.Drawing.Common` (the PowerShell 7
path) inside a `try`, falling back to the desktop-FX `System.Drawing` alias when that fails. The
comment names Windows PowerShell 5.1 as the reason, which the script's own `#Requires -Version 7.0`
already rules out.

**Fit-inside scaling.** Each raw capture is scaled to fit inside the available image area
(`imageMaxW` is the canvas width minus 80 px, `imageMaxH` the canvas height minus the caption band and
the footer), preserving aspect ratio, then centered horizontally and vertically. Captures taller than
9:16 (the 9:20 Pixel emulator case) get the teal background at their sides rather than being cropped,
so nothing in the UI is lost.

**Soft shadow and cyan border.** A black rectangle offset 10 px right and 14 px down at alpha 80 of
255 produces a drop shadow; a 2-px cyan border makes the screenshot pop against the teal background.

**Output.** Each composed PNG is saved as `store-assets/play-store/screenshots/<slug>.png`, and the
source image, the canvas bitmap and its graphics object are released in nested `finally` blocks so a
long composing run does not leak handles. Upload the results directly to Play Console, Main store
listing, Phone screenshots.

---

## Docs/MobileReleaseRunbook.md, store-submission runbook

**File:** `MMCA.ADC/Docs/MobileReleaseRunbook.md` (250 lines)

**What it is.** The manual, credential-holding steps around a store submission that code and CI
cannot perform, each tagged with when it must happen relative to the submission. Its companion is
`Docs/DeviceTestChecklist.md` (180 lines), the physical-device pass to re-run after any
behavior-affecting bump.

**When to run.** Before a Play or TestFlight upload, and before every iOS archive. The nine sections
are independent; read the one that matches the step you are on. The ninth, iOS toolchain alignment
and launch-crash evidence, applies before every iOS archive.

[Rubric §17, DevOps & Deployment] assesses whether the release path is documented end to end. The
mobile head is the part of ADC that CI cannot fully automate (signing keys, provisioning profiles,
store consoles), so the runbook is the substitute for a pipeline.

### The load-bearing items

**Android App Links fingerprint.** `/.well-known/assetlinks.json` is served by the shared
`MapAppAssociationEndpoints` mapper in `MMCA.Common.API`, wired in `MMCA.ADC.UI.Web/Program.cs` from
the `AppAssociation` configuration section; bicep does not inject that section and
`appsettings.Production.json` does not override it, so the base `appsettings.json` values are
verbatim what production serves. Android verifies a link only when both `package_name` and
`sha256_cert_fingerprints` match the installed app. Two traps: the Release android property group
overrides the package id to `ivanball.AtlDevCon` while Debug installs as `com.ivanball.atldevcon`,
and the fingerprint must be the **Play App Signing** certificate's, not the local upload keystore's,
which Google discards when it re-signs. The runbook step still tells the operator to replace a
placeholder, but `MMCA.ADC.UI.Web/appsettings.json` holds a full SHA-256 fingerprint, and
[ADR-043](https://ivanball.github.io/docs/adr/043-mobile-deep-links-and-native-oauth-callback.html)
records it as the production Play App Signing one. The value itself cannot prove that (see the last
section). The fingerprint belongs in the repo rather than Key Vault because it is public by design:
it is served to anyone who requests the document.

**iOS associated domains.** `Entitlements.plist` requests `com.apple.developer.associated-domains`
and is wired in through `CodesignEntitlements`. The runbook says the existing "AtlDevCon App Store"
provisioning profile does not carry that capability, so a Release build fails signing until the
capability is enabled and the profile regenerated under the identical name (the csproj pins it in
`CodesignProvision`). The AASA document must be live on the prod UI host before App Review, because
Apple's CDN fetches it at submission.

**Release signing password.** Keystore passwords are not in the csproj: `AndroidSigningKeyPass` and
`AndroidSigningStorePass` read the `ADC_ANDROID_SIGNING_PASSWORD` environment variable, which must
be set in the shell before any local Release android build.

**Native push and the avatar grant, two pieces the template does not create.** Both are worth
reading against the template rather than the prose:

- Native push is **wired and enabled by default**: `nativePushEnabled` defaults to `true` and
  `deployNotificationHub` defaults to `true`. What the second flag gates is only the *wiring*, the
  Key Vault connection-string secret plus the secret and env refs on the Identity and Notification
  apps that read it. The namespace, hub and auth rule are never deployed by this template: they are
  declared `existing` because ARM PUTs on this namespace never reach a terminal state, which hit
  twice on 2026-08-24 at two API versions. They have to be provisioned out of band through section 5
  of the runbook before the flag can be true. Read that section past its first paragraph: the
  opening paragraph still says the hub is not provisioned and describes the guard as
  `deployNotificationHub=false`, but the progress note that follows records the current defaults,
  and the remaining manual work is the out-of-band hub creation, the FCM v1 service-account
  credential and the APNs key. Registration works on the connection string alone; only sends need
  those credentials, and a failed native send pages through `adc-prod-alert-native-push-failed`.
- Avatar storage needs a one-time out-of-band role grant, because the deploy identity deliberately
  lacks `Microsoft.Authorization/roleAssignments/write`, so `main.bicep` declares no role assignment
  for it. For the shared apps identity the grant is the runbook's by-hand step (section 6, in the
  `az rest` form because `az role assignment create` can misreport on this tenant); until it is
  applied, avatar uploads fail cleanly with `FileStorage.UploadFailed`. More than avatars depends on
  it: the grant covers the whole storage account, which also holds the DataProtection key ring that
  Identity and the UI host share and the session files that Conference uploads. Under per-app
  identities, `scripts/security/bootstrap-identities.ps1` makes the equivalent grants per container:
  Storage Blob Data Contributor on `avatars` and `dataprotection-keys` for the Identity app's own
  identity, on `session-assets` for Conference and on `dataprotection-keys` for the UI.

**Play target API level.** A recurring annual deadline: from 2026-08-31 an update must target API 36
(Android 16) or higher. The store build comes from the default `net11.0` line, so it targets API 37.
The level is pinned per framework line in `MMCA.ADC.UI.csproj` (`TargetPlatformVersion` 36.0, and
37.0 when the target framework is `net11.0`) precisely so a build machine one Android workload
behind fails outright instead of quietly producing a rejectable AAB. Raising it is a behavior change
(the API 35+ jump forces edge-to-edge layout), so the device checklist is re-run before rollout, and
the runbook prescribes reading the target level and the version code from the generated manifest
before every upload.

---

## The operational artifacts in full context

The surviving artifacts form one story that starts at bootstrap and ends at day-2 triage:

| Step | Who runs it | Artifact |
|---|---|---|
| **Bootstrap**, create the deploy identity and its OIDC credential | Operator, once per environment | `scripts/azure-setup.sh` |
| **Per-app identities**, create the app identities and their data-plane grants | Operator with role-assignment rights, once per environment | `scripts/security/bootstrap-identities.ps1` |
| **Archive retirement**, the finished downgrade, export and drop of `AtlDevCon` | Nobody: recorded, not run | `infra/DISASTER-RECOVERY.md` (archive record), `infra/main.bicep` comment block |
| **SQL region move**, the finished copy of the four databases to eastus2 | Nobody: recorded, not run | `infra/SQL-REGION-MOVE.md` |
| **Weekly recovery proof**, PITR-restore a throwaway copy and time it | GitHub Actions (weekly cron) plus operator on demand | `dr-drill.yml` into `scripts/dr-restore-drill.ps1` |
| **Disaster recovery**, restore a database, roll back a deploy | On-call operator | `infra/DISASTER-RECOVERY.md` |
| **Day-2 alert triage**, answer a page and pick the recovery move | On-call operator | `infra/OPERATIONS.md` |
| **Credential compromise**, contain, rotate, revoke | On-call operator | `infra/OPERATIONS.md` |
| **Passwordless SQL and identity hardening**, advance or roll back each stage | Operator, plus a deploy for each stage that sets a repository variable | `infra/SQL-MANAGED-IDENTITY.md` |
| **Store assets and submission**, capture, compose, upload | Developer on a device or emulator | `scripts/play-store-*.ps1`, `Docs/MobileReleaseRunbook.md` |

The `AtlDevCon` database is the thread that runs through the database half of that table, and that
thread ends: it was the source of data truth during the copy, then the rollback path after the flip,
then a Basic-tier archive, from 2026-09-02 a bacpac blob, and since 2026-10-03 nothing at all. Three
practical consequences follow for an operator. The four live `ADC_*` databases are the entire estate
that PITR and LTR cover going forward (the deleted westus2 server left only its LTR backups behind).
The weekly drill rotates over exactly those four and cannot target anything else. And pre-cutover
data has no separate recovery path: the bacpac is gone, and the live databases already hold that
data, copied in at cutover.

Cross-links:
- [IaC chapter](devops-iac.md): `infra/main.bicep` provisions the four `ADC_*` databases, the LTR
  policies, the SLO alerts and workbook, and the Service Bus namespace with its broker queues,
  topics and subscriptions.
- [CI/CD chapter](devops-cicd.md): `deploy.yml` carries the revision-activation and smoke gates, the
  rollback, and the four recency gates of the `freshness` job (`dr-freshness`, `load-freshness`,
  `cross-service-freshness`, `cross-browser-freshness`).
- [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html), the decision to adopt database-per-service, its trade-offs, and the
  `CrossDataSourceDegradeConvention` that removes cross-database FKs.
- [ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html), the resilience and recovery objectives framework, including the requirement
  that `DISASTER-RECOVERY.md` exists and that the drill-result table is filled.
- [ADR-062](https://ivanball.github.io/docs/adr/062-slo-alerting-as-code.html), SLO alerting as code and the alert-to-runbook pairing gate that
  `infra/OPERATIONS.md` satisfies.
- [ADR-064](https://ivanball.github.io/docs/adr/064-deploy-recency-gates.html), deploy preconditions as proof of recency, which is what turns the weekly
  drill into a production gate.
- [ADR-098](https://ivanball.github.io/docs/adr/098-aspire-orchestration-not-testing-or-dashboards.html), Aspire for orchestration and not for production dashboards, which
  `OPERATIONS.md` operationalizes.
- [ADR-003](https://ivanball.github.io/docs/adr/003-outbox-dual-dispatch.html), the outbox pattern that the per-service databases each own independently and
  that the outbox dead-letter alert watches.

---

## Rubric tag summary

| Tag | Artifact(s) |
|---|---|
| §8 Data Architecture | [ADR-006](https://ivanball.github.io/docs/adr/006-database-per-service.html) and the per-service database declarations; the `AtlDevCon` archive-and-drop record in `DISASTER-RECOVERY.md`; the rehearsed copy-then-merge move in `SQL-REGION-MOVE.md` |
| §11 Security | `azure-setup.sh` (UAMI / one environment-scoped OIDC credential / least privilege), `scripts/security/bootstrap-identities.ps1` (per-app identities and grants), `dr-drill.yml` (a credential-free `select` job that validates dispatch inputs, `environment: production` on the OIDC job, inputs passed through `env` instead of command-line interpolation), `DISASTER-RECOVERY.md` (managed identity, Key Vault, Shared Key off), `OPERATIONS.md` (credential compromise and rotation, JWKS overlap rotation, origin signing), `SQL-MANAGED-IDENTITY.md` (staged passwordless SQL, the later identity stages, accepted public-network risk) |
| §13 Observability | `DISASTER-RECOVERY.md` (alert thresholds and severities), `OPERATIONS.md` (per-alert triage, the build-gated pairing, the no-dashboard decision) |
| §17 DevOps & Deployment | `azure-setup.sh` (a printed checklist that covers every required deploy secret and variable), `Docs/MobileReleaseRunbook.md` (the manual store-submission path) |
| §29 Resilience & Business Continuity | `DISASTER-RECOVERY.md` (RTO/RPO, PITR, LTR, restore runbook, drill ledger), `dr-drill.yml` plus `dr-restore-drill.ps1` (the drill itself, gated for recency and for per-database failure by `dr-freshness`); geo-restore and LTR restore accepted as undrilled ([ADR-009](https://ivanball.github.io/docs/adr/009-resilience-and-recovery-objectives.html)) |
| §30 Compliance/Privacy | `play-store-capture.ps1`, `play-store-compose.ps1` |
| §31 Cost/FinOps | the `AtlDevCon` retirement on a measured 0 DTU; the 2026-09-02 alert and web-test cadence changes in `main.bicep`; the thinned telemetry stream documented in `OPERATIONS.md`; the `dr-drill.yml` `always()` sweep of leftover `-drill` copies, so a drill cancelled at its timeout cannot leave a billed database behind |
| §32 Dependency & Supply-Chain | `dr-drill.yml` (`actions/checkout` and `azure/login` pinned to full commit SHAs with the version in a trailing comment) |
| §34 Architecture Governance | The deliberate deletion of the spent one-time cutover tooling, of the archive database once it was measurably idle, and of the archive runbook once its record moved into the DR runbook; `OPERATIONS.md`, which states exactly which alerts the pairing gate does and does not cover |

---

## Not determinable from source

- **Whether the newest weekly drill is green**: the drill ledger runs through 2026-11-30, with no
  rows between 2026-08-10 and 2026-11-09, and a run reaches the ledger only when an operator pastes
  the printed row back into `DISASTER-RECOVERY.md`. Any drill newer than the last ledger row exists
  only in the Actions history, which is exactly what the `dr-freshness` step queries through the
  shared `freshness-gate` action; it cannot be read from the repository.
- **Why ADC's restores slowed from minutes to 25 to 59 minutes**: the DR runbook records the
  slowdown across every database from 2026-09-28 and states that the cause is not established. Only
  the restore operation details on the Azure side can settle it.
- **The live values of the repository variables**: `main.bicep` shows the safe default (`false`) and
  `deploy.yml` shows that the deployed value comes from `vars.USE_MANAGED_IDENTITY_SQL`. The dates
  and values this chapter quotes for the SQL and per-app identity variables were read from the
  repository settings on 2026-12-25; a variable can change without a commit. Check Settings, then
  Secrets and variables, then Actions. The same holds for the later identity stages' variables and
  for `ENABLE_SECURITY_SIGNAL_ALERTS`.
- **That the archive bacpac is really gone**: the template and the DR runbook record its deletion on
  2026-10-03, but nothing in the repository can attest to the storage container's current state. An
  `az storage blob list` against that container is the only confirmation, and the answer should be
  empty: there is no pre-cutover copy to rely on.
- **Whether the checked-in App Links fingerprint is the Play App Signing one**:
  `MMCA.ADC.UI.Web/appsettings.json` holds a full SHA-256 value that ADR-043 records as the Play App
  Signing one, while the mobile runbook still describes a placeholder; only the Play Console's
  app-signing page can confirm the match.
- **Whether the Notification Hub namespace actually exists in Azure**: `main.bicep` declares the
  namespace, hub and auth rule as `existing`, so the template asserts nothing about their presence.
  With `deployNotificationHub` defaulting to `true`, a deploy fails to resolve `listKeys()` if they
  were never provisioned out of band. Only an `az` query against the subscription can settle it.
- **Azure list prices**: the DTU counts and the cadences are in source (`main.bicep` sets Basic
  capacity 5 for each per-service database outside conference mode), and the template quotes
  measured monthly figures for the alert rules and the web test. Those figures are point-in-time
  measurements on this subscription, not a price list. Check Azure pricing before quoting a saving.
