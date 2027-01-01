# ADR-069: Shared DataProtection Key Ring for Scaled-Out Hosts

## Status
Accepted (2026-08-07). Updated 2026-08-14: Store's adoption has landed and is live (its own dedicated storage
account, gated on `dataProtectionStorageReady`), and the ADC call-site ordering is recorded precisely. Revised
2026-09-10: gate 2 ships in both templates, default off. Revised 2026-10-01: code references re-checked.
Revised 2026-10-06: in both ADC hosts Key Vault configuration now loads before `AddServiceDefaults()` (still
before the registration call), the ADC replica cap is `conferenceScaledMaxReplicas`, and gate 2 is recorded as
switched on for ADC and off for Store. Revised 2026-10-07: Related now points at ADR-024 for the
WebSockets-only SignalR client that needs no session affinity. Revised 2026-10-21: code references re-checked.
Revised 2026-10-24: the call is `AddAzureDataProtection()` in MMCA.Common.Azure, configuration keys unchanged
([ADR-134](134-cloud-neutral-core-vendor-adapters.md)); framework references in the Decision corrected in
place. See Revision (2026-10-24) at the end. Revised 2026-10-25: three key-ring adapters (Azure Blob + Key
Vault, AWS Parameter Store, Google Cloud Storage with optional Cloud KMS), and the startup tripwire fails when
more than one key-ring gate is set; the Decision is restated across the three, the package bullet corrected,
and Google's prerelease packages recorded as a rejected alternative. See Revision (2026-10-25) at the end.
Revised 2026-10-26: the consumer call sites name `AddAzureKeyVaultConfiguration()` and
`AddAzureDataProtection()`, `AddAzureMonitorExporter()` now sits between `AddServiceDefaults()` and the
registration (so Store's "only an ADR-069 comment block between them" is retired). Revised 2026-10-28: code
references re-checked. Amended 2026-11-12: `AddAzureDataProtection()` and its two DataProtection packages now
live in `MMCA.Common.Azure.Startup`, which `MMCA.Common.Azure` references and type-forwards, so the call and
its keys are unchanged; the Decision's Azure path, package bullet and citations are corrected in place
([ADR-134](134-cloud-neutral-core-vendor-adapters.md)). Revised 2026-11-23: Store now adopts the call on three
hosts (UI, Identity, Sales), each with its own blob and discriminator, a missing gate-2 key logs one startup
Warning outside Development, the gate-2 repository variable reads as set on both repositories, and ADC's
per-app identity opt-in and key-ring access alert are recorded. Amended 2026-11-24 (MMCA.Common 1.318.0): the
AWS key ring moves from Systems Manager Parameter Store to one S3 object written by the framework's own
`IXmlRepository`, gated on `DataProtection:S3ObjectUri`, with `DataProtection:KmsKeyId` selecting SSE-KMS; the
`Amazon.AspNetCore.DataProtection.SSM` dependency is gone and the retired `DataProtection:SsmParameterPrefix`
key fails startup. The Decision's AWS bullet, the one-ring key list and the package bullet are corrected in
place. See Amendment (2026-11-24) at the end. Revised 2026-12-02 (MMCA.Common v1.329.0,
`MMCA.Common/CHANGELOG.md`): `MMCA.Common.Azure` no longer type-forwards `AzureDataProtectionExtensions`; the
class lives only in `MMCA.Common.Azure.Startup`, which `MMCA.Common.Azure` references, so the call and its
keys are unchanged and only a binary compiled against an older `MMCA.Common.Azure` is rebuilt
(`MMCA.Common/UPGRADING.md`). The Decision's package bullet is corrected in place; the Amendment (2026-11-12)
note above records the state on that date. Revised 2026-12-06: neither template declares the key-ring
data-plane grant any more (Store's readiness flag and role guard and ADC's `grantAvatarStorageRole` are gone,
the operator's `bootstrap-identities.ps1` makes the grant, and Store's blob URI is unconditional with gate 2
on `hasDataProtectionKek` alone), ADC's template no longer creates the gate-2 key, and the AWS retired-key
tripwire is gone. See Revision (2026-12-06). Revised 2026-12-08: code references re-checked. See Revision
(2026-12-08). Revised 2026-12-18: a host whose two-factor, webhook or session-cookie features run on an
unpersisted key ring logs one startup Warning outside Development, Store's own key-ring access alert and ADC's
per-app identity switch-on are recorded, and ADC's alert also covers anonymous reads. See Revision
(2026-12-18). Revised 2026-12-22: `USE_PER_APP_IDENTITIES` is `true` for Store as well; the Decision's
production note is corrected in place. Revised 2027-01-01: MMCA.Helpdesk's two hosts make the call as well,
inert in the seed itself, and the Azure deploy recipe its application template ships gives each host its own
ring; the adoption record and the "five hosts" trade-off are corrected in place. See Revision (2027-01-01).

## Context
ASP.NET Core's DataProtection default keeps the key ring **in memory, per process**. That is correct
for a single-process host and wrong for a scaled-out one: every replica generates its own keys, so an
auth cookie or an antiforgery token minted by replica A cannot be decrypted by replica B. The symptom
is random sign-outs and "The antiforgery token could not be decrypted" errors that follow no pattern,
because they follow the load balancer rather than the user.

Two existing decisions put real payloads under that key ring. ADR-022 carries the browser session in
HttpOnly cookies read during Blazor SSR prerender, and the Blazor Server forms those pages render mint
antiforgery tokens; both are DataProtection payloads. ADR-008 then split the monolith into
independently scaled hosts, and in ADC the two hosts that mint those payloads (the UI host and the
Identity service, which also does OAuth correlation and state cookie cryptography) both scale to
`maxReplicas: conferenceScaledMaxReplicas`, which is 2, or 4 in conference mode
(`MMCA.ADC/infra/main.bicep`; Identity service, UI host, whose minimum also
rises to the cap in conference mode). Of those two
minting hosts, only the Identity service runs with **no session affinity**; the UI ingress is sticky
(`MMCA.ADC/infra/main.bicep`), which narrows the UI window rather than closing it, since
affinity is lost on a replica restart, a revision swap, or a dropped affinity cookie.

Nothing in the record decided **where the key ring lives**. ADR-061 decides how a running app reaches
a secret (Key Vault reference resolved by a managed identity) and ADR-045 decides that blob storage is
reached with `DefaultAzureCredential` plus a data-plane role, but the key ring is neither an app secret
nor user content: it is process-local state that has to become deployment-wide state. This record
decides that, and it records which repos have adopted it.

## Decision
Persist the key ring through one opt-in registration call per cloud, so every replica of a host shares
one ring, and let a host keep exactly one ring. Three adapters exist: `AddAzureDataProtection`
(MMCA.Common.Azure.Startup, also reached through MMCA.Common.Azure) persists it to a single Azure blob
with optional Key Vault protection
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`),
`AddAwsDataProtection` (MMCA.Common.Aws) to one Amazon S3 object with optional SSE-KMS
(`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsDataProtectionExtensions.cs`), and
`AddGoogleCloudDataProtection` (MMCA.Common.Gcp) to one Cloud Storage object with optional Cloud KMS
protection (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs`).
The bullets up to the AWS one describe the Azure adapter, the one both deployed consumers call.

- **One configuration key is the gate, and absent means do nothing.**
  `DataProtection:BlobStorageUri` is read first (`AzureDataProtectionExtensions.cs`); when it is absent
  or whitespace the method returns the builder untouched, so no DataProtection services are
  registered at all and no startup receipt is left. A developer machine, a test host, and the Helpdesk
  seed all run single-process, where the in-memory default is correct and an unconditional Azure
  dependency at startup would be a liability. Tests pin that boundary: an unconfigured builder
  registers no `IDataProtectionProvider` and leaves `KeyManagementOptions.XmlRepository` null, while a
  configured URI replaces the default repository with the blob one
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Startup.Tests/AzureDataProtectionExtensionsTests.cs`, which asserts the replacement is the `Azure.Extensions.AspNetCore.DataProtection.Blobs`
  repository specifically), and the receipt is left only with a URI. None of
  them needs Azure credentials: the blob client is constructed lazily by the repository, never at
  registration time.
- **Blob persistence plus an application discriminator.** A configured URI leaves the tripwire
  receipt (`AzureDataProtectionExtensions.cs`) and wires `SetApplicationName` and
  `PersistKeysToAzureBlobStorage`; the discriminator comes from
  `DataProtection:ApplicationName` and falls back to the host application name. The
  discriminator is what keeps two applications sharing one blob or one key-ring directory from reading
  each other's keys.
- **Encryption of the key ring at rest is a SECOND, deliberately independent gate.**
  `DataProtection:KeyVaultKeyUri` is read separately (through the constant at
  `AzureKeyRingAtRestNoticeService.cs`) and adds `ProtectKeysWithAzureKeyVault` when present
  (`AzureDataProtectionExtensions.cs`). When it is absent outside Development the call
  registers `AzureKeyRingAtRestNoticeService` instead, which logs one startup Warning naming
  that key (`AzureKeyRingAtRestNoticeService.cs`); in Development nothing is logged.
  Tests pin the Warning and both silent cases (`AzureDataProtectionExtensionsTests.cs`). The two gates are uncoupled on purpose (`AzureDataProtectionExtensions.cs`): blob
  persistence is the part that fixes cross-replica cookie and antiforgery decryption, and it has to
  work **without** the Key Vault Crypto User role, because that role assignment is granted out of band
  and can lag a deployment. Folding the second step into the first would turn an optional hardening
  gap into a total authentication outage, so a missing key is a Warning, not a failure. The deployment
  template records the same reasoning (`MMCA.ADC/infra/main.bicep`). Both templates carry
  the gate-2 switch-on, a `dataProtectionKeyVaultKeyUri` parameter that defaults to empty and gates
  the env entry through `hasDataProtectionKek` (ADC `MMCA.ADC/infra/main.bicep`; Store
  `MMCA.Store/infra/main.bicep`). They differ on the key itself: ADC's `dataprotection-kek` key is
  created once by an operator, not by the template (`MMCA.ADC/infra/main.bicep`), while
  Store's template can still create it behind `createDataProtectionKeyVaultKey`, default `false`
  (`MMCA.Store/infra/main.bicep`). A deployment turns gate 2 on through the
  `DATA_PROTECTION_KEY_VAULT_KEY_URI` repository variable (`MMCA.ADC/.github/workflows/deploy.yml`; `MMCA.Store/.github/workflows/deploy.yml`). That is repository
  configuration, not source: as read on 2026-11-23 the variable is set on both the ADC and the Store
  repository.
- **One `DefaultAzureCredential` instance serves both sinks** (`AzureDataProtectionExtensions.cs`), so
  they share a single token cache. A deployed host authenticates with its managed identity and a
  developer machine falls back to the local Azure CLI or Visual Studio sign-in; ADC pins **which**
  identity with `AZURE_CLIENT_ID` on both adopting apps (`MMCA.ADC/infra/main.bicep`).
- **ADC adopts it on exactly the two hosts that mint the payloads.** The Identity service calls it
  (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`) and so does the Web UI host
  (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), each inside the composed host's
  `AfterServiceDefaults` callback, after `AddAzureMonitorExporter()`. `AddAzureKeyVaultConfiguration()` is the
  `ConfigureConfigurationSources` callback in both hosts (the reason is in the comments in each host), and the
  framework runs that callback before `AddServiceDefaults()` and the `AfterServiceDefaults` callback
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`;
  `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`), because
  `ConfigurationManager` loads each source as it is added, so the vault has to be layered in before anything
  reads configuration, the blob URI included. The Conference, Engagement and Notification hosts and the
  Gateway call only the exporter (Gateway Key Vault `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs`) and
  never `AddAzureDataProtection`, because they mint neither a session cookie nor an antiforgery token.
- **In ADC, infrastructure provisions one private container, not a new storage account.**
  `dataprotection-keys` is created on the existing avatar storage account with `publicAccess: 'None'`
  (`MMCA.ADC/infra/main.bicep`, `publicAccess: 'None'`), deliberately unlike the
  public `avatars` and `session-assets` containers beside it, and both
  apps are pointed at `.../dataprotection-keys/keys.xml` with the shared discriminator `MMCA.ADC`, unconditionally. The template declares no data-plane role assignment
  at all: the deploy identity deliberately lacks role-assignment rights, so the Storage Blob Data
  Contributor grants are made out of band by
  `MMCA.ADC/scripts/security/bootstrap-identities.ps1`, per identity and per container (comment
  `MMCA.ADC/infra/main.bicep`). The script grants `dataprotection-keys` to the Identity and
  UI app identities (`bootstrap-identities.ps1`), the identities the two apps run
  as under the opt-in `usePerAppIdentities` (default `false`, `MMCA.ADC/infra/main.bicep`; identity
  symbols). The deploy workflow turns that mode on when the
  `USE_PER_APP_IDENTITIES` repository variable is `true`
  (`MMCA.ADC/.github/workflows/deploy.yml`). That is repository configuration, not
  source: it is `true` for ADC (set 2026-12-08) and for Store (set 2026-12-22). How the shared apps
  identity, which both apps use on default parameters, holds its grant is recorded in the
  disaster-recovery runbook rather than the template or the script
  (`MMCA.ADC/infra/DISASTER-RECOVERY.md`): a one-time manual Storage Blob Data Contributor grant
  scoped to the storage account (`MMCA.ADC/Docs/MobileReleaseRunbook.md`, scope). The
  account's blob data-plane audit explicitly covers reads of `dataprotection-keys/keys.xml` (comment
  `MMCA.ADC/infra/main.bicep`, diagnostic setting), and an alert fires on a
  successful request to that container by any principal other than the apps, Identity or UI
  identity, or by account key, SAS or anonymously (alert, query).
- **AWS: one S3 object, written by the framework's own repository.** `AddAwsDataProtection()` is
  gated on `DataProtection:S3ObjectUri` in `s3://bucket/path/keys.xml` form
  (`AwsDataProtectionExtensions.cs`; read, a no-op when blank, parsed, marker) and persists through the internal `PersistKeysToAmazonS3` step
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/DataProtection/AwsDataProtectionBuilderExtensions.cs`).
  `S3XmlRepository` keeps the whole ring as one object, the shape the Azure Blob and Cloud Storage
  repositories use (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/DataProtection/S3XmlRepository.cs`),
  and writes it read-modify-write under an S3 conditional write: `If-Match` on the ETag it read, or
  `If-None-Match: *` to create it. A writer that loses the race (412, or 409
  on overlapping writes) re-reads and retries up to `MaxAttempts` (10) with a linear 50 ms backoff
  (`AwsDataProtectionBuilderExtensions.cs`), then fails naming the object
  (`S3XmlRepository.cs`). The optional `DataProtection:KmsKeyId` selects SSE-KMS under that
  key for every write, else the bucket's default encryption applies (`AwsDataProtectionExtensions.cs`; `S3XmlRepository.cs`). The S3 client is the `IAmazonS3` the host registered, else
  one built from the SDK default region and credential chain
  (`AwsDataProtectionBuilderExtensions.cs`), and the discriminator is the same
  `DataProtection:ApplicationName` with the host application name as fallback
  (`AwsDataProtectionExtensions.cs`). The identity needs `s3:GetObject` and `s3:PutObject` on
  the object and `s3:ListBucket` on the bucket, plus `kms:GenerateDataKey` and `kms:Decrypt` when a key
  is set.
- **Google Cloud: one Cloud Storage object, written by the framework's own repository.**
  `AddGoogleCloudDataProtection()` is gated on `DataProtection:GcsObjectUri` in `gs://bucket/path/keys.xml`
  form (`GoogleCloudDataProtectionExtensions.cs`; read, a no-op when blank, parsed, marker). `GcsXmlRepository` keeps the whole ring as one object,
  the shape the Azure Blob repository uses
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/DataProtection/GcsXmlRepository.cs`), and writes
  it read-modify-write under `IfGenerationMatch` set to the generation it read, 0 meaning create only. A writer that loses the race gets 412, re-reads the ring
  that now holds the winner's key and retries, up to `MaxAttempts` (10) with a linear backoff of 50 ms
  per attempt (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/DataProtection/GcpDataProtectionBuilderExtensions.cs`),
  and then fails, naming the object (`GcsXmlRepository.cs`). The optional
  `DataProtection:GcpKmsKeyName` encrypts each key with a Cloud KMS symmetric key
  (`GoogleCloudDataProtectionExtensions.cs`, validated, applied; the
  encryptor is wired at `GcpDataProtectionBuilderExtensions.cs`), a separate optional step for
  the reason Azure gate 2 is (`GoogleCloudDataProtectionExtensions.cs`), and like Azure it
  logs one startup Warning outside Development when no key is named. The repository and
  the KMS encryptor and decryptor are hand-written because Google's DataProtection packages are
  prerelease only and a stable package cannot depend on a prerelease (NU5104)
  (comment `MMCA.Common/Directory.Packages.props`); see Alternatives
  rejected.
- **A host keeps exactly one key ring.** Each adapter's gate set without its call fails
  `ValidateOnStart`, naming the call
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; checks), and setting more than one of
  `DataProtection:BlobStorageUri`, `DataProtection:S3ObjectUri` and `DataProtection:GcsObjectUri`
  fails startup as well (the key list, the check): whichever
  registration runs last would own the repository, so services that disagree on the order would mint
  payloads the others cannot decrypt.
- **Each cloud's dependencies live in its own adapter package.**
  `Azure.Extensions.AspNetCore.DataProtection.Blobs` and `.Keys` are referenced by
  `MMCA.Common.Azure.Startup`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj`, pinned at `MMCA.Common/Directory.Packages.props`), the package that also carries
  `AddAzureDataProtection()` itself
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`)
  with no persistence or messaging dependency (its only project reference is MMCA.Common.Aspire, `MMCA.Common.Azure.Startup.csproj`). `MMCA.Common.Azure` references it
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`), and the call keeps the same `MMCA.Common.Azure`
  namespace (`AzureDataProtectionExtensions.cs`), so a host on the full adapter writes the same call.
  A host that needs only start-up plumbing (for example a gateway) references `MMCA.Common.Azure.Startup`
  alone. `AWSSDK.S3` by `MMCA.Common.Aws`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/MMCA.Common.Aws.csproj`, pinned at
  `MMCA.Common/Directory.Packages.props`; the AWS key ring needs no DataProtection package of its
  own), and `Google.Cloud.Kms.V1` by `MMCA.Common.Gcp`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/MMCA.Common.Gcp.csproj`, pinned at
  `Directory.Packages.props`), so a host references only the cloud it runs on.

**Both deployed consumers have now adopted it (2026-08-13).** MMCA.Store originally had no call site and no
`DataProtection` configuration anywhere in the repo, even though its UI, Identity and Sales container
apps also run at `maxReplicas: 2` (`MMCA.Store/infra/main.bicep` UI host, Identity
service, Sales service). Three Store hosts now call `AddAzureDataProtection()`, each inside
the composed host's `AfterServiceDefaults` callback after `AddAzureMonitorExporter()`, with
`AddAzureKeyVaultConfiguration()` as the `ConfigureConfigurationSources` callback that runs first:

- **The UI host** (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`), for the SSR session cookie and
  antiforgery tokens.
- **The Identity service** (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`), because the
  two-factor secret is stored protected with the ring,
  so every replica and every later revision must be able to unprotect it.
- **The Sales service** (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`), because it
  protects the Stripe webhook signing secret it shares
  through the cache. Sales registers `SharedDataProtectionKeyRing` only when the
  `AzureDataProtection` receipt is present; without it the secret is kept unprotected
  rather than written in a form no other replica can read.

The Catalog service and the Gateway call only the exporter (Gateway Key Vault
`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`, exporter), never
`AddAzureDataProtection`. The infrastructure side has landed and is live. Store
diverges from ADC in three ways worth recording:

- **A new dedicated storage account, not a reused one.** Store has no public-blob workload to share an
  account with, so the template provisions its own `Standard_LRS` account `dataProtectionStorage` with
  `allowBlobPublicAccess: false` (`MMCA.Store/infra/main.bicep`) and its own
  private `dataprotection-keys` container (`publicAccess: 'None'`), with a
  diagnostic setting that sends the account's blob reads, writes and deletes to Log Analytics. Store has its
  own key-ring access alert on that stream, firing on a successful request by any principal other than its
  expected readers or by account key or SAS. Unlike ADC's, it is created only under
  `enableSecuritySignalAlerts` (default `false`), which the `ENABLE_SECURITY_SIGNAL_ALERTS`
  repository variable turns on (`MMCA.Store/.github/workflows/deploy.yml`); as
  read on 2026-12-18 that variable is `true` for Store.
- **One ring per host, not one shared ring.** Each adopting host has its own blob and its own
  discriminator: the UI `keys.xml` with `MMCA.Store` (`MMCA.Store/infra/main.bicep`),
  Identity `identity-keys.xml` with `MMCA.Store.Identity`, and Sales `sales-keys.xml`
  with `MMCA.Store.Sales`, so no Store host can read another's payloads.
- **The grant is out of band, as in ADC, but the template can still create the gate-2 key.** Every `DataProtection__BlobStorageUri`
  is wired unconditionally and the template declares no data-plane role assignment: the Storage Blob Data Contributor grant on the `dataprotection-keys` container comes
  from `MMCA.Store/scripts/security/bootstrap-identities.ps1`, for each per-app identity always and
  for the shared apps identity with `-IncludeSharedIdentity` (`bootstrap-identities.ps1`). Because `AddAzureDataProtection` gates on the presence of the URI, never on
  reachability, that grant is a prerequisite: a deploy that runs before it exists 403s on the first
  protect call rather than degrading (`main.bicep`). Unlike ADC, Store's template can also
  create the `dataprotection-kek` key behind `createDataProtectionKeyVaultKey`.
  Gate 2 is `hasDataProtectionKek` alone on all three hosts (Identity, Sales, UI). Store has the same opt-in `usePerAppIdentities` mode as ADC (default `false`).

The framework side needed no change for any of the three: each delta was one call site plus
infrastructure, against a capability that already shipped in the package Store consumes.

**MMCA.Helpdesk makes the call too, and an app generated from it can be a scaled-out adopter.** Both
hosts call `AddAzureDataProtection()` after `AddServiceDefaults()` and `AddAzureMonitorExporter()`, with
`AddAzureKeyVaultConfiguration()` first: the API host (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`),
whose webhook signing secrets are protected with the ring, and the UI host
(`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`), for circuit and antiforgery data and,
where sign-in is included (as in the seed), the access-token session cookie that
`AddServerAuthSessionCookie` protects (`Hosting/SignInHosting.cs` in the same project). The seed sets no
`DataProtection:BlobStorageUri`, so there the call does nothing. The `mmca-app` template's
Azure deploy recipe (`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep`) does set it:

- **One ring per host.** `api-keys.xml` and `ui-keys.xml` sit in one private `dataprotection` container on
  a storage account with public blob access, shared-key access and public network access all off. The
  recipe sets no `DataProtection:ApplicationName`, so each host's discriminator is its own application name.
- **Replicas.** In a default scaffold both hosts scale to `maxReplicas` (default 2), the UI behind sticky
  ingress, so each needs its shared ring. Only an app generated with the opt-in `notifications` option
  (default `false`, `MMCA.Helpdesk/.template.config/template.json`) pins the API to one replica, through
  `apiMaxReplicas`.
- **The grant is out of band here too.** The operator's `bootstrap.ps1`
  (`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/bootstrap.ps1`) gives the identity both apps run as
  Storage Blob Data Contributor on the storage account.
- **Gate 2 is left to the app's owner.** The recipe sets no `DataProtection:KeyVaultKeyUri`, so each host
  logs the startup Warning above (`DEPLOYMENT.md` beside the template).

The recipe targets Azure SQL only: a scaffold on SQLite or PostgreSQL leaves it out
(`MMCA.Helpdesk/.template.config/template.json`) and supplies its own ring when it scales out.

## Rationale
- **The key ring is the smallest thing that has to be shared.** Sticky sessions would paper over the
  symptom while making a replica restart a mass sign-out, and a shared cache would put auth keys in a
  cache with an eviction policy. One blob, read by every replica, matches the actual lifetime of the
  data.
- **Uncoupling the two gates is the load-bearing choice.** The correctness fix (persistence) and the
  hardening step (encryption at rest) have different failure modes and different prerequisites. If they
  were one switch, a role assignment that has not been applied yet would take authentication down for
  everyone, which is strictly worse than a key ring that is stored under a data-plane grant and not
  additionally encrypted.
- **A silent no-op keeps the framework's default posture.** Local development, the test tiers and the
  Helpdesk seed are all single-process. Making the Azure path opt-in through the presence of one
  configuration value means no host pays an Azure dependency at startup for a problem it does not have.
- **Reusing the avatar storage account avoids new infrastructure, where there is one to reuse.** In
  ADC the account and its deployment path already exist (ADR-045); a private container beside the
  public one is the whole template delta. Store has no public-blob workload and therefore no account
  to ride on, so it provisions a dedicated one instead: the shared rule is the private container and
  a data-plane grant made out of band by the operator script, not the specific account.

## Trade-offs
- **The key ring is encrypted at rest only where gate 2 was switched on.** Both templates default the
  key URI to empty, so on default parameters the ring is protected by the container being private and
  the data-plane grant being narrow, not by a Key Vault key. Turning it on is a deployment decision
  (the key, one repository variable and the Key Vault Crypto User grant). That variable lives in
  repository configuration rather than source; as read on 2026-11-23 it is set for both ADC and Store,
  so a deploy that reads it injects `DataProtection__KeyVaultKeyUri` into the ADC Identity and UI apps
  and into all three Store rings (`MMCA.Store/infra/main.bicep`). Whether a Store deploy has applied it is not determinable from source; the Store deploy run
  history (read 2026-11-23) shows successful push deploys of `main` after the variable was last
  updated, so one very likely has. A host running without the key logs one startup Warning naming it
  (`AzureDataProtectionExtensions.cs`).
- **Opt-in per host, so adoption must be audited.** A scaled-out host that never calls
  `AddAzureDataProtection` keeps the broken per-replica default and its requests fail intermittently
  rather than loudly, the same audit-the-inventory caveat as ADR-005 / ADR-017 / ADR-021. A startup
  Warning narrows it: a host that calls `AddTwoFactorAuthentication`, `AddWebhooks` or
  `AddServerAuthSessionCookie` (which the composed Blazor host calls) logs one line naming the
  protected data when no persistence sets `KeyManagementOptions.XmlRepository`, except in Development
  and on Azure App Service, which persists the ring itself
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`). It warns and does not refuse to start. A host's own feature joins it with
  `AddKeyRingPersistenceNotice("...")`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNotice.cs`);
  a host that uses none of these, such as one that only mints antiforgery tokens, gets no warning, so
  the audit still applies to it in full. Store ran scaled out without the `AddAzureDataProtection`
  call until its UI host adopted it (2026-08-13); the caveat still binds every future scaled-out host
  that mints or stores a DataProtection payload, as Store's Identity and Sales services now do.
- **Startup now depends on a credential resolving in the adopting hosts.** In Azure that is the
  user-assigned identity named by `AZURE_CLIENT_ID`; a missing or wrong identity turns a key-ring read
  into a startup-time failure on each host whose blob URI is set: in ADC and Store the five that opt in
  (ADC Identity and UI; Store UI, Identity and Sales), and both hosts of an app deployed with the
  `mmca-app` recipe.
- **A shared blob plus a shared discriminator means shared keys by design.** ADC's Identity service and
  UI host both use the discriminator `MMCA.ADC`, which is what makes their cookies mutually
  decryptable; Store instead gives each host its own blob and discriminator. A future app that should
  NOT share keys must get its own blob or its own `DataProtection:ApplicationName`, or it will
  silently join the same ring.
- **Local and deployed behavior differ.** Development runs the in-memory default, so a cross-replica
  decryption bug is by construction not reproducible locally: the deployed configuration is the only
  place the persisted path is exercised.

## Revision (2026-09-10)

**Gate 2 ships in both templates, default off, so "configured nowhere" is retired.** The framework
side is unchanged: `AddCommonDataProtection`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/DataProtection/DataProtectionExtensions.cs`) still
carries gate 1 and gate 2, and this revision propagated no framework change.

Both consumers now carry the same three pieces, each guarded by a parameter that defaults to `false`
or empty:

| Piece | ADC | Store |
| --- | --- | --- |
| `createDataProtectionKeyVaultKey` param, default `false` | `infra/main.bicep` | `infra/main.bicep` |
| `dataprotection-kek` Key Vault key, created only under that flag | `infra/main.bicep` | `infra/main.bicep` |
| `dataProtectionKeyVaultKeyUri` param, default empty | `infra/main.bicep` | `infra/main.bicep` |
| `DataProtection__KeyVaultKeyUri` env entry | `infra/main.bicep` (Identity, UI) | `infra/main.bicep` (UI) |
| Repository-variable plumbing | `deploy.yml` | `deploy.yml` |

The env inventory differs because the adopting-host inventory differs, not because the posture does:
ADC mints auth payloads on two hosts (Identity and the UI) and Store on one (the UI, whose Identity
service registers no cookie or OAuth scheme and so mints no key-ring payload). The workflow half is
the same shape in both, a `jq` set that runs only when the repository variable is non-empty, which is
what keeps the default deploy unchanged.

What this does not establish is whether the variable is set in either production, and that stays
unverifiable from the repositories. The honest reading of the trade-off above is therefore "shipped
and off by default", not "enabled".

Re-pinned call sites while here: ADC Identity
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`), ADC UI
(`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`), Store UI
(`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`, `AddServiceDefaults`);
and on the gate-1 side, Store's `dataProtectionStorageReady` default at
`MMCA.Store/infra/main.bicep`, its production flip at
`MMCA.Store/.github/workflows/deploy.yml`, and the role-assignment guard
`grantDataProtectionStorageRole` at `MMCA.Store/infra/main.bicep` with the assignment.

## Revision (2026-10-01)

No decision or rationale changed. The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)

- **ADC call ordering corrected.** Both ADC hosts now run `AddCommonKeyVaultConfiguration()` before
  `AddServiceDefaults()`, so the earlier "Key Vault sits between `AddServiceDefaults()` and the registration
  call" wording is retired; the vault still loads before the blob URI is read.
- **ADC replica cap corrected.** Identity and UI scale to `conferenceScaledMaxReplicas`
  (`MMCA.ADC/infra/main.bicep`, 2, or 4 in conference mode), not a literal 2.
- **Gate 2 state recorded per consumer.** The `DATA_PROTECTION_KEY_VAULT_KEY_URI` repository variable
  is set on ADC and absent on Store as read on 2026-10-06 (repository configuration, not source), so
  "shipped and off by default" now holds for Store only.
- **Omissions filled.** ADC's `session-assets` public container beside `dataprotection-keys`, the ADC
  blob audit covering `keys.xml`, Store's blob diagnostic setting, and Store's shared
  `azureClientIdEnv` entry.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)

Re-verified against current source. No decision, rationale or trade-off changed: both gates, the two ADC
adopting hosts and their call ordering, the Store UI adoption (`Program.cs`), the private
`dataprotection-keys` container, the unconditional blob URI and discriminator, and the absence of session
affinity on Identity (the one non-sticky host of the two minting hosts) all hold. What moved is one
cross-reference.

1. **Related now points at ADR-024.** The SignalR hub client skips negotiation and connects over
   WebSockets only (`MMCA.Common/Source/Presentation/MMCA.Common.UI/Services/Notifications/NotificationHubService.cs`, rationale in the doc comment): with no separate negotiate request, connect cannot
   land on a replica that never issued the connection id, so the hub needs no session affinity
   either. That is the same no-affinity stance this record takes for Identity, reached by a different
   mechanism.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)

Re-verified against current source. No decision, rationale or trade-off changed: both gates
(`DataProtectionExtensions.cs`), the ADC call ordering, the Store UI adoption (`Program.cs`), the private
`dataprotection-keys` containers, the unconditional ADC blob URI and discriminator, the Store readiness flag,
and the absence of session affinity on the ADC Identity service all hold.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves the key-ring registration out of
MMCA.Common.Aspire into the `MMCA.Common.Azure` adapter. The decision, both gates and the keys are
unchanged.

1. **The call is renamed and moved.** `AddCommonDataProtection()` is now `AddAzureDataProtection()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureDataProtectionExtensions.cs`). It
   still reads `DataProtection:BlobStorageUri` and does nothing without it, takes
   the discriminator from `DataProtection:ApplicationName`, persists to the blob, and adds Key Vault protection only for `DataProtection:KeyVaultKeyUri`.
2. **A lost call now fails startup.** `DataProtection:BlobStorageUri` set without the call fails
   `ValidateOnStart`, naming it
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; the call's marker at `AzureDataProtectionExtensions.cs`). That narrows the "opt-in per host"
   trade-off to hosts that never received the URI at all.
3. **Corrected in place:** the Decision and Trade-offs references to `AddCommonDataProtection` and
   `MMCA.Common.Aspire/DataProtection/DataProtectionExtensions.cs` now point at the adapter. The consumer
   call-site sentences name the call each consumer made when last verified; a consumer on v1.255.0 or later
   makes the renamed call.

## Alternatives rejected
- **Google's own ASP.NET Core DataProtection packages (for example
  `Google.Cloud.AspNetCore.DataProtection.Kms`) instead of a hand-written repository and encryptor.**
  Weighed 2026-10-25 and declined. They are prerelease only, and a stable `MMCA.Common.Gcp` cannot
  depend on a prerelease package (NU5104) (comment `MMCA.Common/Directory.Packages.props`).
  The cost is code the framework now maintains: one repository
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/DataProtection/GcsXmlRepository.cs`) and a KMS
  encryptor and decryptor pair beside it. Revisit when Google publishes stable releases of those
  packages; the adapter call and its keys can stay while the implementation moves to them.

## Revision (2026-10-25)
MMCA.Common v1.257.0 ships the key ring for two more clouds (`MMCA.Common/CHANGELOG.md`). The decision for ADC and Store, both gates of the Azure adapter and its keys are unchanged.

1. **Three adapters.** Azure Blob + Key Vault
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureDataProtectionExtensions.cs`), AWS Parameter
   Store SecureString parameters, gate `DataProtection:SsmParameterPrefix`, optional `KmsKeyId`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsDataProtectionExtensions.cs`), and
   one Cloud Storage object, gate `DataProtection:GcsObjectUri`, optional
   `DataProtection:GcpKmsKeyName`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs`),
   written under `IfGenerationMatch` with a bounded retry
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/DataProtection/GcsXmlRepository.cs`). The
   Decision's opening paragraph is restated across the three and gains one bullet per new adapter.
2. **The startup tripwire now fails when more than one key-ring gate is set**
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; `MMCA.Common/CHANGELOG.md`), on top of failing each gate set without its call.
3. **Google's prerelease packages are a rejected alternative**, recorded above with the NU5104 reason
   and the revisit condition.
4. **Corrected in place:** the Decision bullet "The Azure dependencies live in the Aspire package only". Since
   [ADR-134](134-cloud-neutral-core-vendor-adapters.md) the two Azure DataProtection packages are referenced
   by `MMCA.Common.Azure`, and the direct `System.Security.Cryptography.Xml` pin that bullet cited is no
   longer in `MMCA.Common/Directory.Packages.props`.

## Revision (2026-10-26)
Re-verified against current source. No decision, rationale or trade-off changed: both Azure gates, the two ADC
adopting hosts, the Store UI adoption, the private `dataprotection-keys` containers, the unconditional ADC
blob URI and discriminator, the Store readiness flag and its production flip, and the absence of session
affinity on the ADC Identity service all hold. What moved is the consumer call-site wording.

1. **Consumer call sites name the current calls.** ADC and Store now call
   `AddAzureKeyVaultConfiguration()` and `AddAzureDataProtection()`; neither old name remains in
   their source. The ordering still holds (vault, then `AddServiceDefaults()`, then the
   registration), and `AddAzureMonitorExporter()` now sits between the defaults call and the
   registration in all three adopting hosts
   (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs`; `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs`; `MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs`).
2. **Store's "immediately after, with only an ADR-069 comment block between them" is retired.** The
   Store UI host places `AddAzureMonitorExporter()` (`Program.cs`) before the
   ADR-069 comment and the registration; the Decision's Store paragraph is
   corrected in place.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, rationale or trade-off changed: the ADC replica cap
(`conferenceScaledMaxReplicas`, 2 or 4 in conference mode), the sticky UI ingress and the absence of affinity
on Identity, the unconditional ADC blob URI and discriminator, the call ordering in all three adopting hosts
(vault, then `AddServiceDefaults()`, then `AddAzureMonitorExporter()`, then the registration), the Store
dedicated account, private container, readiness flag and role guard all hold.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. Both Azure gates and their independence, the blob no-op, the ADC
adopting hosts (Identity and UI only), the vault-first ordering, the ADC private container and
account-scoped grant, the ADC replica cap and sticky UI ingress, the Store dedicated account, private
container, readiness flag and role guard, and the one-ring tripwire all hold. What changed is the
Store host inventory, the gate-2 absent path and the gate-2 repository state, plus anchors throughout.

1. **Store adopts the call on three hosts, not one.** The Identity service
   (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs`) protects its two-factor
   secret with the ring, and the Sales service
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs`) protects the Stripe webhook
   signing secret, registering `SharedDataProtectionKeyRing` only when the receipt is present. Each Store host has its own blob and discriminator
   (`MMCA.Store/infra/main.bicep`). The Decision's
   "Store's Identity service is deliberately left out" and the Trade-offs' "three hosts" are corrected
   in place; the 2026-09-10 revision's "Store on one" stays as recorded.
2. **Gate 2 absent is a startup Warning, not silence.** Outside Development a configured blob with no
   `DataProtection:KeyVaultKeyUri` registers `AzureKeyRingAtRestNoticeService`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`),
   which logs one Warning naming the key
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyRingAtRestNoticeService.cs`); the Google Cloud adapter does the same (`GoogleCloudDataProtectionExtensions.cs`).
3. **Gate-2 repository variable.** As read on 2026-11-23, `DATA_PROTECTION_KEY_VAULT_KEY_URI` is set
   on both the ADC and the Store repository (repository configuration, not source). Whether a Store
   deploy has applied it is not determinable from source; the Store deploy run history (read
   2026-11-23) shows successful push deploys of `main` after the variable was last updated, so one
   very likely has.
4. **Omissions filled.** ADC's opt-in `usePerAppIdentities` mode (`MMCA.ADC/infra/main.bicep`), under which the key-ring grants come from
   `MMCA.ADC/scripts/security/bootstrap-identities.ps1` rather than the template, and ADC's
   key-ring access alert (`MMCA.ADC/infra/main.bicep`). The ADC hosts now express the
   ordering through the composed host's callbacks
   (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`; `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`).
5. The code references in this ADR were re-checked against the source.

## Amendment (2026-11-24): the AWS key ring is one S3 object
**Decision.** `AddAwsDataProtection()` persists the key ring to one S3 object instead of one
SecureString parameter per key, through a framework-owned `IXmlRepository`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aws/DataProtection/S3XmlRepository.cs`), and the
`Amazon.AspNetCore.DataProtection.SSM` dependency leaves MMCA.Common.Aws. The three adapters now share
one shape: the whole ring is a single object or blob, written read-modify-write under the store's own
precondition (an Azure ETag, a Cloud Storage generation, an S3 `If-Match` / `If-None-Match`), so two
replicas creating a key at the same moment cannot lose either key.

**Why.** It is one of the third-party dependencies MMCA.Common 1.318.0 replaces with framework code
(`MMCA.Common/CHANGELOG.md`, the 1.318.0 breaking entries). The repository follows the one the Google
Cloud adapter already hand-writes, and it needs only `AWSSDK.S3`, which MMCA.Common.Aws already
references for file storage.

**Configuration.** The gate is `DataProtection:S3ObjectUri` (`s3://bucket/path/keys.xml`, `AwsDataProtectionExtensions.cs`); `DataProtection:KmsKeyId` selects SSE-KMS for the object, without it the bucket's default encryption applies; `DataProtection:ApplicationName` is
unchanged. The startup tripwire requires the call when the new gate is set
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`),
counts it in the one-ring check, and fails a host that still sets the retired
`DataProtection:SsmParameterPrefix`, naming the new key. Keys already held in
Parameter Store are not read: a deployment moves either by letting the ring regenerate (users sign in
once more) or by copying the key elements into the object before the switch (`MMCA.Common/UPGRADING.md`).

**Corrected in place:** the Decision's opening paragraph (the AWS target), the AWS bullet, the one-ring
key list and the package bullet. The 2026-10-25 revision and the Status lines before this one keep the
Parameter Store wording as a historical record. Neither deployed consumer runs on AWS, so no host
changes.

## Revision (2026-12-06)
Re-verified against current source. Both Azure gates and their independence, the blob no-op, the
adopting hosts (ADC Identity and UI; Store UI, Identity and Sales) and their vault-first ordering, the
private `dataprotection-keys` containers, the ADC replica cap and sticky UI ingress, the Store
dedicated account and per-host rings, and the one-ring tripwire all hold. What changed is where the
data-plane grant comes from, Store's blob URI wiring, ADC's gate-2 key creation and the AWS
retired-key check, plus anchors throughout.

1. **Store: no readiness flag and no role guard.** Neither `dataProtectionStorageReady` nor
   `grantDataProtectionStorageRole` exists in `MMCA.Store/infra/main.bicep` or its `deploy.yml`, and the
   template declares no role assignment for the key ring (comment `MMCA.Store/infra/main.bicep`).
   `DataProtection__BlobStorageUri` is wired unconditionally on Identity, Sales and UI, and the Storage Blob Data Contributor grant on the container comes
   from `MMCA.Store/scripts/security/bootstrap-identities.ps1` (per-app identities
   always, the shared apps identity with `-IncludeSharedIdentity`). Gate 2 is `hasDataProtectionKek`
   (`main.bicep`) alone on all three hosts. The
   Decision's readiness-flag and role-guard bullets are replaced in place by one bullet, and the
   Rationale's "account-scoped grant" wording is corrected.
2. **ADC: no template grant.** `grantAvatarStorageRole` and the account-scoped assignment are gone;
   the template declares no data-plane access (comment `MMCA.ADC/infra/main.bicep`) and
   `MMCA.ADC/scripts/security/bootstrap-identities.ps1` grants `dataprotection-keys` per identity. That script lists the per-app Identity and UI identities only; the
   shared apps identity that both apps run as on default parameters gets a one-time manual grant
   scoped to the storage account, recorded in the disaster-recovery runbook
   (`MMCA.ADC/infra/DISASTER-RECOVERY.md`; `MMCA.ADC/Docs/MobileReleaseRunbook.md`, scope).
3. **ADC no longer creates the gate-2 key.** `createDataProtectionKeyVaultKey` is removed from the ADC
   template; the operator creates `dataprotection-kek` once (comment `MMCA.ADC/infra/main.bicep`),
   and only `dataProtectionKeyVaultKeyUri` and `hasDataProtectionKek` remain. Store
   keeps the switch (`MMCA.Store/infra/main.bicep`). The Decision's and Trade-offs' "both
   templates ship the gate-2 path" is corrected in place; the 2026-09-10 table stays as recorded.
4. **The AWS retired-key check is gone.** `DataProtection:SsmParameterPrefix` no longer appears in
   MMCA.Common source; the startup tripwire for it was removed in 1.326.0
   (`MMCA.Common/CHANGELOG.md`). The Amendment (2026-11-24) and the Status line of that date keep
   the earlier wording as a historical record.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision, rationale or trade-off changed: the ADC replica cap
(`conferenceScaledMaxReplicas`, 2, or 4 in conference mode), the sticky UI ingress as the only
`stickySessions` block (so Identity has no affinity), the private `dataprotection-keys` container beside the
public `avatars` and `session-assets` ones, the unconditional ADC blob URI, discriminator `MMCA.ADC` and
`AZURE_CLIENT_ID` on Identity and UI, the absence of any template data-plane grant or template-created gate-2
key, the operator script's per-container grants, the key-ring access alert and the package choices all hold.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: both Azure gates and their
independence, the five adopting hosts and their vault-first ordering, the private
`dataprotection-keys` containers, the ADC replica cap and sticky UI ingress, the Store dedicated
account and per-host rings, and the out-of-band grants all hold. What changed is the framework's
startup notice for an unpersisted ring, the record of the two access alerts and of ADC's per-app
identity switch-on, plus anchors.

1. **An unpersisted ring now warns at startup where a framework feature depends on it.** Since
   MMCA.Common 1.342.0 (`MMCA.Common/CHANGELOG.md`, [1.342.0] Security),
   `AddTwoFactorAuthentication`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Auth.cs`),
   `AddWebhooks`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Webhooks/WebhookServiceCollectionExtensions.cs`)
   and `AddServerAuthSessionCookie`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/DependencyInjection.cs`, reached by the
   composed Blazor host at
   `MMCA.Common/Source/Presentation/MMCA.Common.UI.Web/Hosting/BlazorWebHostExtensions.cs`)
   register `KeyRingPersistenceNoticeService`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DataProtection/KeyRingPersistenceNoticeService.cs`). ADC and Store both pin 1.346.0 (`MMCA.ADC/Directory.Packages.props`; `MMCA.Store/Directory.Packages.props`), so both carry it. The "opt-in per host" trade-off is
   corrected in place.
2. **Store's key-ring access alert is recorded.** `MMCA.Store/infra/main.bicep`, conditional on
   `enableSecuritySignalAlerts`, where ADC's alert is unconditional. As read on 2026-12-18
   `ENABLE_SECURITY_SIGNAL_ALERTS` is `true` for Store (repository configuration, not source).
3. **ADC's alert also counts successful anonymous requests.** The only authentication type its query
   excludes outright is `TrustedAccess` (`MMCA.ADC/infra/main.bicep`);
   Store's query also excludes `Anonymous`, which its private account refuses
   (`MMCA.Store/infra/main.bicep`).
4. **ADC's per-app identity mode is switched on by repository variable.** As read on 2026-12-18
   `USE_PER_APP_IDENTITIES` is `true` for ADC and not set for Store
   (`MMCA.ADC/.github/workflows/deploy.yml`); both template defaults stay `false`.
5. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, both Azure gates and the ADC and Store adoption are
unchanged. What changed is the adoption record, which named only those two consumers.

1. **MMCA.Helpdesk is recorded.** Its API host (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`)
   and UI host (`MMCA.Helpdesk/Source/Hosts/UI/MMCA.Helpdesk.UI.Web/Program.cs`) both call
   `AddAzureDataProtection()`, which does nothing in the seed because no blob URI is set.
2. **The application template's deploy recipe sets gate 1 on both hosts.**
   `MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep` wires `DataProtection__BlobStorageUri`
   to one blob per host. Both hosts scale to two replicas by default; the opt-in `notifications` option
   pins the API to one. The Decision gains a paragraph on it. Whether any generated app is
   deployed is not determinable from source.
3. **Corrected in place:** the Trade-offs' "each of the five hosts that opt in" now names the five as the
   ADC and Store count and adds the hosts of an app deployed with that recipe.

## Related
ADR-022 (the browser session cookies whose decryption this makes replica-independent, together with
the antiforgery tokens the SSR pages mint), ADR-008 (the multi-host topology that created the problem;
the adopting hosts are the ones that mint auth payloads), ADR-061 (managed identity as the runtime
credential model, which this reuses for a payload that is state rather than a secret), ADR-045 (the
storage account, the Storage Blob Data Contributor data-plane grant, and the `DefaultAzureCredential` pattern this
container rides on), ADR-024 (the WebSockets-only SignalR client transport, recorded in its
2026-10-07 revision: with no negotiate request, connect cannot land on a different replica than
negotiate, so the hub needs no session affinity either).
