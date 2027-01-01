# ADR-061: Runtime Secret Management via Key Vault References and Managed Identity

## Status
Accepted (2026-08-01; vault-backed configuration source recorded 2026-08-23;
gateway synthetic-traffic secret recorded 2026-09-03).
Revised 2026-09-07 (each service gets its own Service Bus SAS rule instead of sharing one
namespace-wide rule, and ADC gained parameterized Data Protection key-ring posture knobs).
Revised 2026-09-11: secret counts re-measured (nineteen in ADC, fourteen in Store), the trusted-caller
key recorded on both Gateways and both UI apps so no deployable is credential-free any more, and the MMCA.Common
reference sample recorded as complete.
Revised 2026-09-10: ADC's Gateway reads the vault as a configuration source like every other deployable.
Revised 2026-10-01: Store's Data Protection key-ring knobs recorded.
Revised 2026-10-06: ADC's storage Shared Key parameter is no longer documented as required by any consumer.
Revised 2026-10-07: Key Vault purge protection is recorded as prescribed by both out-of-band vault bootstrap runbooks rather than open, and the reference sample's vault write is pinned to its own resource.
Revised 2026-10-19: Store's vault holds fifteen secrets, one of them the HS256 gRPC service-token key named with `--`, so the HS256 and `--` statements are corrected.
Revised 2026-10-21: code references re-checked after the ADC and Store `main.bicep` and `deploy.yml` growth; no decision changed.
Revised 2026-10-24: the host-side vault read is `AddAzureKeyVaultConfiguration()` in MMCA.Common.Azure, configuration keys unchanged ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)). See Revision (2026-10-24) at the end.
Revised 2026-10-25: two more vault-as-configuration sources, `AddAwsSecretsManagerConfiguration()` (MMCA.Common.Aws) and `AddGoogleSecretManagerConfiguration()` (MMCA.Common.Gcp), with the Key Vault `--` naming rule and tripwire coverage; the Revision (2026-10-24) item 3 is superseded. See Revision (2026-10-25) at the end.
Revised 2026-10-26: all eleven deployable ADC and Store hosts are confirmed to call `AddAzureKeyVaultConfiguration()`, retiring the Revision (2026-10-24) item 4 caveat. See Revision (2026-10-26) at the end.
Revised 2026-10-28: code references re-checked after the ADC and Store `main.bicep` shifts, three host `Program.cs` shifts, and MMCA.Common's `ci.yml` and CHANGELOG growth; no decision changed. See Revision (2026-10-28) at the end.
Revised 2026-11-23: ADC now provisions the HS256 gRPC service-token key (twenty ADC secrets, one `--` name in each repo), both templates gain opt-in per-app identities that switch the host-side vault read off and an opt-in Entra-only SQL stage (not reversible by parameter in ADC), and the Key Vault extension now lives in MMCA.Common.Azure.Startup. See Revision (2026-11-23) at the end.
Revised 2026-12-02 (MMCA.Common v1.329.0, `MMCA.Common/CHANGELOG.md`): MMCA.Common.Azure no longer type-forwards `AzureKeyVaultConfigurationExtensions`; the class lives only in MMCA.Common.Azure.Startup, which MMCA.Common.Azure references, so the call and its keys are unchanged and only a binary compiled against an older MMCA.Common.Azure is rebuilt (`MMCA.Common/UPGRADING.md`). The Decision's host-side path bullet is corrected in place; the Revision (2026-11-23) item 4 stays as recorded.
Revised 2026-12-06: both templates now write the previous RSA public key for JWKS rotation as a vault secret (twenty-one ADC and sixteen Store secrets, eight and six `unused` placeholders). See Revision (2026-12-06) at the end.
Revised 2026-12-08: ADR-045's avatar-storage grant is recorded as absent from the ADC template (the operator bootstrap script creates it) rather than behind a default-false flag. See Revision (2026-12-08) at the end.
Revised 2026-12-18: the production state of two staged flags is recorded (managed-identity SQL on in ADC and Store, per-app identities on in ADC only), each vault also holds a generated origin-signing key ([ADR-150](150-authenticated-origin-on-background-hops.md)) that no template parameter or GitHub secret carries. See Revision (2026-12-18) at the end.
Revised 2026-12-22: per-app identities are on in Store production too, so neither production uses the shared identity or the host-side vault read. See Revision (2026-12-22) at the end.
Revised 2027-01-01: both productions deploy with Redis access keys off, Store production also with Entra-only SQL sign-in on, the Store Entra-only rollback needs a CLI step before the redeploy, and the ADC SMTP password is read by Identity only (five shared secrets in each repo). See Revision (2027-01-01) at the end.
## Context
A Container App can hold a credential two ways: as a literal value in the app's own `secrets`
collection, or as a reference to a Key Vault secret that the platform resolves at runtime through an
identity attached to the app. Both deployed consumers need many credentials: a per-service SQL
connection string (one per database, ADR-006), a per-service Service Bus connection string, the Redis
connection string, the RSA signing pair, SMTP, plus per-app extras (OAuth client secrets and an
Anthropic key in ADC; Stripe secret and webhook keys in Store; a gateway synthetic-traffic bypass key
and a trusted-caller key in both).

The literal form turns the deployment template into the distribution mechanism for every one of those
values and leaves a readable copy in each app's own configuration, where rotation means editing every
app that uses the value. Nothing in the record decided which form to use. ADR-037 tells a consumer to
keep its field-encryption key in Key Vault (`037-field-level-encryption-at-rest.md`, the
key-management item of its Decision) without
deciding how a running app reaches it; ADR-045 notes that blob storage authenticates with
`DefaultAzureCredential` and needs a data-plane role rather than a secret
(`045-managed-file-storage-and-avatars.md`, Decision and Consequences); ADR-053 decides publish-time identity. None of
them decides where a running app's credentials live. This record does, and it also records the staged
migration that is removing the last password from that set.

## Decision
Every production secret lives in Azure Key Vault and reaches the app as a `keyVaultUrl` secret
reference resolved by a user-assigned managed identity; by default the same identity also lets a host
read the vault directly as a configuration source at startup, a read that per-app identities switch
off (as in ADC production). SQL authentication is staged behind a flag that moves it to the same
model: off in both template defaults, on in production in both apps.

- **The apps run as a user-assigned managed identity referenced as `existing`: one shared identity
  by default, one per app behind a flag.** The shared identities are `adc-prod-apps-identity`
  (`MMCA.ADC/infra/main.bicep`) and `mmca-prod-apps-identity`
  (`MMCA.Store/infra/main.bicep`). `usePerAppIdentities` (default `false`; `MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) moves each container app onto
  its own `existing` identity: ADC names six per-app symbols that resolve to the shared identity under
  the default (`MMCA.ADC/infra/main.bicep`), and Store declares five per-app identities and
  picks between them and the shared one through per-app id and client-id variables
  (`MMCA.Store/infra/main.bicep`). The per-app identities and every grant
  they hold are created by the operator with `scripts/security/bootstrap-identities.ps1`, never by the
  deploy (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Every
  container app attaches its identity (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), and
  the same identity is the ACR pull credential, so no registry admin password exists either
  (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`).
- **The vault is referenced, not created; the deployment writes the values into it.** The template
  declares the vault as `existing` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) and then writes secret child resources: twenty-one in ADC
  (`MMCA.ADC/infra/main.bicep`, the notification-hub string conditional) and
  sixteen in Store (`MMCA.Store/infra/main.bicep`). One more vault secret in each repo is
  referenced but not written by the template: the origin-signing key
  ([ADR-150](150-authenticated-origin-on-background-hops.md)), declared `existing`
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), generated by a
  deploy step only when the vault does not hold it yet (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`; with per-app identities an operator creates and
  grants it before the first deploy, `MMCA.ADC/infra/main.bicep`) and delivered to the four ADC and three Store
  services, never to a Gateway or UI, as the same `keyVaultUrl` reference.
- **Every Container App secret entry is a `keyVaultUrl` reference bound to the app's identity.** ADC
  Identity (`MMCA.ADC/infra/main.bicep`), Conference, Engagement,
  Notification; Store Identity (`MMCA.Store/infra/main.bicep`), Catalog,
  Sales. Not one entry carries an inline `value`. Each Gateway carries at most two, both
  conditional: the synthetic-traffic bypass key its edge rate limiter checks (ADR-088) and the
  trusted-caller key, written as the same `keyVaultUrl` reference and gated on
  `hasSyntheticTrafficSecret` and `hasTrustedCallerSecret`, so the list is empty when both parameters
  are unset (`MMCA.ADC/infra/main.bicep`, trusted caller; `MMCA.Store/infra/main.bicep`). The UI apps carry one conditional entry each, the same
  trusted-caller key the Gateway checks (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), so no deployable is credential-free today.
- **Containers consume secrets only through `secretRef`.** The SQL connection string
  (Identity's entry at `MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), the broker connection string
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), the RSA signing pair (the
  private key the issuer signs with, the public key its in-process validation and its JWKS endpoint
  publish: `MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), the previous signing key's public half during a JWKS rotation, written as
  `rsa-previous-public-key-pem` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), referenced by Identity only while
  `rsaPreviousPublicKeyPem` is set (`hasPreviousRsaKey` at `MMCA.ADC/infra/main.bicep` and `MMCA.Store/infra/main.bicep`; references `MMCA.ADC/infra/main.bicep`) and bound as `Jwks__AdditionalKeys__0__RsaPublicKeyPem`
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), SMTP (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), the OAuth client secrets (`MMCA.ADC/infra/main.bicep`), the
  Anthropic key, the native-push hub connection string, the gateway
  synthetic-traffic bypass key (`MMCA.Store/infra/main.bicep`), the trusted-caller key
  (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), and the
  two Stripe keys (`MMCA.Store/infra/main.bicep`). RSA is the only user-token signing key material
  either template provisions: production signs user tokens with RS256 (ADR-004). The one HS256 key is
  the east-west gRPC service-token key, provisioned in both repos as `Grpc--ServiceToken--SigningKey`
  (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`; HS256 by design in
  `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenSettings.cs`).
  ADC delivers it to Identity, Engagement and Notification through the same `keyVaultUrl` reference
  (`MMCA.ADC/infra/main.bicep`) and binds it as
  `Grpc__ServiceToken__SigningKey`; Store delivers it to Identity and
  Sales (`MMCA.Store/infra/main.bicep`; bound).
- **A second, host-side path reads the same vault as a configuration source, under the shared
  identity.** Alongside the platform-resolved references, both templates set `KeyVault__Uri` and
  `AZURE_CLIENT_ID` on every app whose host calls `AddAzureKeyVaultConfiguration`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs`, in the package MMCA.Common.Azure references at
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`), which layers the vault
  over `IConfiguration` at startup. Store wires all five deployables through two shared env entries
  (`keyVaultUriEnv` at `MMCA.Store/infra/main.bicep`, `azureClientIdEnv`, given each app's client id through `union`); ADC
  writes `KeyVault__Uri` inline on each of its six apps (`MMCA.ADC/infra/main.bicep`). Under `usePerAppIdentities` both templates set that value to
  empty, which the call treats as absent, because the source lists the whole vault and a per-app
  identity holds Key Vault Secrets User on its own secrets only; every value an app binds still
  arrives through its `keyVaultUrl` references (`MMCA.Store/infra/main.bicep`, `MMCA.ADC/infra/main.bicep`). The calls themselves sit in each host's `Program.cs`: Store
  `Identity.Service`, `Catalog.Service`, `Sales.Service`, `Gateway`, `UI.Web`; ADC
  `Identity.Service`, `Conference.Service`, `Engagement.Service`, `Notification.Service`,
  `Gateway`, `UI.Web`. The two Gateways call it on the builder directly; the other nine hosts
  pass it as a `ConfigureConfigurationSources` callback (ADC Conference's is a block lambda, `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs`). The call is
  gated on `KeyVault:Uri` and does nothing at all without it, so local runs and tests take no Azure
  dependency (`AzureKeyVaultConfigurationExtensions.cs`). It authenticates with
  `DefaultAzureCredential` against the same Key Vault Secrets User grant the references already use,
  which is what makes `AZURE_CLIENT_ID` load-bearing: these apps carry only a user-assigned identity,
  so an unpinned client id fails the startup read (`MMCA.Store/infra/main.bicep`; ADC pins
  it on each app, for example `MMCA.ADC/infra/main.bicep`). Secret names map `--` onto the configuration separator
  (`AzureKeyVaultConfigurationExtensions.cs`). Exactly one secret in each repo carries
  `--`, and on purpose: `Grpc--ServiceToken--SigningKey` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) is named so that it maps onto `Grpc:ServiceToken:SigningKey`,
  the same key its `keyVaultUrl` reference binds, so both paths agree on one value
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Every other name
  carries no `--`, so the source adds values without re-pointing any setting the apps already bind.
- **The same host-side source exists for AWS and Google Cloud, with the Key Vault naming rule.** Each
  is an opt-in adapter call that does nothing without its gate and leaves a startup-tripwire marker
  when it runs. AWS is `AddAwsSecretsManagerConfiguration()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs`), gated
  on `SecretsManager:NamePrefix` (read, a no-op when blank, marker),
  with optional `Region`, `ServiceUrl`, `AccessKeyId` + `SecretAccessKey` and `ReloadIntervalMinutes`. Its provider lists the secrets under the prefix and reads them with
  `BatchGetSecretValue` in chunks of 20
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Secrets/AwsSecretsManagerConfigurationProvider.cs`), and a secret it cannot read fails startup, naming it. It carries one
  VSTHRD002 pragma: `ConfigurationProvider.Load` is synchronous and the AWS SDK v4 client is async
  only, so the first read blocks once during host construction. Google is
  `AddGoogleSecretManagerConfiguration()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs`), gated
  on both `GoogleSecretManager:ProjectId` and `GoogleSecretManager:NamePrefix` (a no-op
  when either is blank, marker), with an optional `ReloadIntervalMinutes`. It reads the latest version of each secret, only if that version is enabled
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Secrets/GoogleSecretManagerConfigurationProvider.cs`) through the client's synchronous methods, so it needs no blocking wait on a
  task (the list call). Both map names the Key Vault way, stripping the prefix
  and mapping `--` to `:` (`AwsSecretsManagerConfigurationProvider.cs`, `GoogleSecretManagerConfigurationProvider.cs`), so one secret set moves between clouds by
  renaming its prefix. The tripwire checks both prefixes: `SecretsManager:NamePrefix` or
  `GoogleSecretManager:NamePrefix` set without its call fails `ValidateOnStart`, naming it
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`). SQL Server on RDS and on Cloud SQL has no IAM database authentication,
  and the framework's IAM adapters cover PostgreSQL only
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs`),
  so a SQL Server host on RDS carries a password connection string held in Secrets Manager
  (`MMCA.Common/CHANGELOG.md`), and on Cloud SQL either a password connection string from Secret
  Manager or, on SQL Server 2022 and later, Microsoft Entra ID through the SqlClient extension in
  MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`).
- **Composite connection strings are assembled at deploy time and land only in the vault.** Under the
  default parameters the Redis string embeds a key read with `listKeys()`; with the opt-in
  `useEntraRedis` the services sign in with their identity and the string carries no key
  (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). Each
  broker string comes from that service's own SAS rule rather than the namespace root
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`); in ADC the opt-in
  `useEntraServiceBus` with SAS local auth switched off leaves those strings `unused`
  (`MMCA.ADC/infra/main.bicep`), while Store's stay unconditional. The
  per-database SQL strings are composed from shared segments (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`, `perAppSql` and the per-database strings, which bypass Store's shared
  base when per-app identities and managed-identity SQL are both on). All of them are written straight into vault secrets, so the
  assembled value never appears in app configuration.
- **An unconfigured optional secret gets a placeholder, not a missing entry.** Eight ADC values and
  six Store values (the previous RSA public key among them) are written as the literal `unused` when
  their parameter is empty (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), while the app-side
  reference is conditional (for example `hasSmtpPassword` at `MMCA.ADC/infra/main.bicep` and `MMCA.Store/infra/main.bicep`), so the vault entry always exists but an unconfigured
  feature is simply absent from the app.
- **The two role assignments are bootstrapped out of band, deliberately.** The deploy identity holds
  Key Vault Secrets Officer to write the values; the apps hold Key Vault Secrets User to read them;
  the vault and both grants are created outside the template because the deploy principal has
  Contributor without role-assignment-write (out-of-band notes at `MMCA.ADC/infra/main.bicep` and `MMCA.Store/infra/main.bicep`; the Contributor reason at
  `MMCA.ADC/infra/main.bicep`). It is the same
  least-privilege posture that leaves ADR-045's avatar-storage data-plane grant (Storage Blob Data
  Contributor) out of the ADC template entirely: `scripts/security/bootstrap-identities.ps1` creates
  it per identity and per container (`MMCA.ADC/infra/main.bicep`, `MMCA.ADC/scripts/security/bootstrap-identities.ps1`).
  The bootstrap commands are written out in the framework's reference runbook
  (`MMCA.Common/samples/deployment/DEPLOYMENT.md`).
- **SQL authentication is staged behind `useManagedIdentitySql`, and the stage is additive.** The
  parameter defaults to `false` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`)
  and selects one of two auth segments for the connection-string base:
  `Authentication=Active Directory Managed Identity` with the identity's client id, or the SQL login
  plus password (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). The
  Entra admin the flip depends on is provisioned only when its object id is supplied and does not
  itself set `azureADOnlyAuthentication`, so password login keeps working during the transition
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). A further opt-in
  stage, `sqlEntraOnlyAuthentication` (default `false`; `MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), turns Entra-only sign-in on. In ADC it takes effect only with
  managed-identity SQL and an Entra admin (`MMCA.ADC/infra/main.bicep`), then stops re-sending
  the administrator password (`MMCA.ADC/infra/main.bicep`) and is declared only while effective
  (`MMCA.ADC/infra/main.bicep`); setting it back to `false` does not turn Entra-only off,
  and recovery is a runbook CLI step (`MMCA.ADC/infra/main.bicep`). Store declares the
  setting whenever an Entra admin is supplied and writes the flag's value
  (`MMCA.Store/infra/main.bicep`), and it too stops re-sending the
  administrator password while the flag is on. Going back from `true` to `false` still needs
  `az sql server ad-only-auth disable` before the redeploy, because the server update sends the
  password again and runs before the Entra-only resource. The pipeline exposes the three SQL
  stages (supply the Entra admin, run the per-database external-provider grants by hand, then set the
  flag) plus the per-app-identity and Entra-only switches (`MMCA.ADC/.github/workflows/deploy.yml`; `MMCA.Store/.github/workflows/deploy.yml`, where a guard refuses Entra-only before
  managed-identity SQL and an Entra admin), driven by repository variables that are
  absent by default (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`).

**Adoption boundary.** The secret-reference half is shipped and identical in both deployed apps, and
the configuration-source half is now shipped on every deployable in both (see the 2026-09-10 revision;
the Gateway difference recorded here is closed) and active under the default shared identity only.
The per-app-identity and Entra-only stages are opt-in and off by default in both templates. Both
productions have opted in to per-app identities: `USE_PER_APP_IDENTITIES` is `true` for MMCA.ADC (set
2026-12-08) and MMCA.Store (set 2026-12-22), so both deploy with `KeyVault__Uri` empty and the
host-side vault read off. The stages that switch the older credentials off differ (repository
variables read 2027-01-01): both apps deploy with Redis access keys off
(`REDIS_ACCESS_KEYS_DISABLED`, on top of `USE_ENTRA_REDIS`; set and deployed for MMCA.ADC on
2027-01-01). MMCA.Store also has Entra-only SQL sign-in on (`SQL_ENTRA_ONLY_AUTH`) and uses identity
sign-in for Service Bus (`USE_ENTRA_SERVICE_BUS`) with the Service Bus local-auth switch not set.
MMCA.ADC sets none of those three.
The SQL half is staged in both and off in both template defaults, so with the default
parameters every app-to-database connection string still carries `User ID` and `Password`
(`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). That password is itself a vault
secret and never app configuration, so what remains is a shared SQL login, not an exposed one.
Production is past that default in both: `USE_MANAGED_IDENTITY_SQL` is `true` for MMCA.ADC and
MMCA.Store (read 2026-12-18; `MMCA.Store/infra/main.bicep` states the same for Store), so the
deployed services sign in to SQL with their managed identity and no password.
MMCA.Common carries the posture as a reference sample rather than a
deployment: `MMCA.Common/samples/deployment/main.bicep` creates an RBAC-authorized vault, composes the SQL connection string (managed-identity authentication, no password)
and writes it into the vault, attaches the identity (declared `existing`) for both secret reads and ACR pull,
declares the matching `keyVaultUrl` secret entry and reads it through a `secretRef`. The sample now closes the loop it used to leave
open, and CI type-checks it on every pull request that changes code; a docs-only PR skips both
compile steps (`sample-deployment-validate` at `MMCA.Common/.github/workflows/ci.yml`, bicep
builds and gated).
MMCA.Helpdesk has no `infra/` directory and no deploy workflow at all: its four workflows are
`ci.yml`, the two Claude ones (`claude.yml`, `claude-code-review.yml`), and `release-templates.yml`,
which packages and publishes the `MMCA.Templates` dotnet-new pack rather than any infrastructure. So
there is nothing for it to adopt. This mirrors how ADR-018 and ADR-020 record partial adoption: the mechanism is decided, the
consumer-by-consumer state is named.

## Rationale
- **A reference has one home; a literal has as many homes as it has consumers.** Five vault secrets
  in each repo are referenced by more than one app: Redis by all four ADC services
  (`MMCA.ADC/infra/main.bicep`) and all three Store services
  (`MMCA.Store/infra/main.bicep`), in Store the SMTP password by Identity and Sales
  (`MMCA.Store/infra/main.bicep`; in ADC only Identity reads it), the trusted-caller key by the Gateway that checks it
  and the UI that presents it (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), the gRPC service-token key by three ADC apps and two
  Store apps (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), the origin-signing key by all four ADC services (`MMCA.ADC/infra/main.bicep`) and all three Store services (`MMCA.Store/infra/main.bicep`),
  and in ADC the conditional notification-hub string by Identity and Notification
  (`MMCA.ADC/infra/main.bicep`; Notification list). As references they are one vault entry pointed
  at from several apps; as literals they would be several copies to keep in step. The broker string is
  deliberately not on that list: since the 2026-09-07 revision each service reads its own.
- **Reuse the identity that already existed.** The user-assigned identity was introduced to pull
  images from ACR without the registry admin password
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Granting it Key Vault
  Secrets User extends one principal rather than introducing a second credential-holding model, and
  leaves one thing to audit. The opt-in per-app identities follow the same model: `existing`
  references whose grants are bootstrapped out of band (`MMCA.ADC/infra/main.bicep`).
- **Keeping the grants out of the template is what keeps the deploy identity least-privileged.** A
  template that created its own role assignments would need role-assignment-write on the deploy
  principal, which is exactly the permission the deployment deliberately does not have.
- **Additive staging makes the SQL migration reversible.** The Entra admin does not disable password
  login and the flag defaults off, so stage 1 changes nothing observable, and the rollback from a bad
  `useManagedIdentitySql` flip is the same one parameter. A big-bang switch to Entra-only auth would
  have no way back if the per-database grants were wrong, which is why Entra-only is its own last,
  guarded stage. In ADC that stage is not reversed by its parameter: setting
  `sqlEntraOnlyAuthentication` back to `false` leaves Entra-only on, and recovery is a runbook CLI
  step (`MMCA.ADC/infra/main.bicep`). Store writes the flag's value, but the parameter alone is not a
  safe way back either: with the flag off the server update sends the administrator password again and
  runs before the Entra-only resource, so an operator runs `az sql server ad-only-auth disable` before
  the redeploy (`sqlEntraOnlyAuth` in `MMCA.Store/infra/main.bicep`,
  `MMCA.Store/infra/SQL-MANAGED-IDENTITY.md`).

## Trade-offs
- **One identity means vault-wide read for every app that carries it.** A Key Vault Secrets User grant
  is scoped to the vault, so any app running as the shared identity can read every secret in it, not
  only the ones its own `secrets` list names. That holds under the default. The opt-in
  `usePerAppIdentities` narrows each app to Key Vault Secrets User on its own secrets, bootstrapped by
  `scripts/security/bootstrap-identities.ps1` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), at two costs: several more out-of-band identities and
  grants, and the host-side vault configuration source, which needs a vault-wide list and is switched
  off under that flag. Both productions run with the flag on, so this trade-off applies to the template
  defaults only.
- **The template alone does not stand up an environment.** The vault, the identity, its AcrPull grant
  and both Key Vault roles must already exist; `main.bicep` references them
  (`MMCA.ADC/infra/main.bicep`) and cannot report that a grant is missing. The
  prerequisites live in each repo's private `infra/DISASTER-RECOVERY.md` and, in distilled form, in
  `MMCA.Common/samples/deployment/DEPLOYMENT.md`.
- **The pipeline is still a plaintext path.** Values arrive as `@secure()` bicep parameters written
  from GitHub secrets into a parameters file at deploy time
  (`MMCA.ADC/.github/workflows/deploy.yml` maps them into the step environment, secrets and RSA key included, and writes the file, with the RSA keys and the previous public key appended). The vault removes the app-configuration copy, not
  the CI copy; rotating a secret that arrives this way still means rotating a GitHub secret and
  redeploying. Two kinds of secret do not arrive this way. The broker, Redis and (ADC only)
  notification-hub strings embed keys the template reads from the Azure resource with `listKeys()`
  (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`), except that the Redis string carries no
  key under `useEntraRedis` (on in both productions) and the ADC broker strings are `unused` when Service
  Bus local auth is off, so no GitHub secret or template parameter carries them. The origin-signing key is the
  only one whose value never passes through the template at all: it is created directly in the vault,
  by the deploy step or an operator (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), and rotating it means moving the template to a new vault
  secret rather than replacing a GitHub secret.
- **The `unused` placeholder makes the vault a poor inventory.** A secret written as `unused` is
  indistinguishable in the vault from a configured one; only the app's `secrets` list says which
  credentials are actually live.
- **Two literal values remain in the template.** The Application Insights connection string is an
  ordinary env var (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) and the
  Log Analytics shared key is passed inline to the managed environment
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Both are telemetry
  ingestion keys resolved at deploy time, not application credentials, and neither is covered by this
  decision: the connection string is read from the Application Insights resource's
  `properties.ConnectionString` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`),
  and only the shared key comes from `listKeys()` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`).
- **The host-side vault read is a hard startup dependency.** The configuration source is added
  synchronously in the host builder, so a vault read that cannot authenticate (an unpinned
  `AZURE_CLIENT_ID` is the documented case) crash-loops the app rather than degrading one feature
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs`, `MMCA.Store/infra/main.bicep`). Neither template sets `KeyVault:ReloadIntervalMinutes`, so
  the vault is read once at startup and a rotated secret reaches those hosts on their next restart
  (`AzureKeyVaultConfigurationExtensions.cs`). Where `usePerAppIdentities` is on, as in
  both productions, the read is off and this dependency does not apply.
- **The staged SQL half is inert until an operator acts.** The template default still composes the
  shared SQL admin login, and a new environment stays on it until the per-database
  `CREATE USER ... FROM EXTERNAL PROVIDER` grants are run and the flag is set. Both production
  deployments have taken that step, so their services no longer authenticate with the password, but
  the stage is additive: the server goes on accepting the administrator login until Entra-only
  sign-in is turned on (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). That is the state
  of ADC production and of the template defaults, where the password still has to be protected and
  rotated. Store production deploys with Entra-only sign-in on and its template no longer sends the
  password, but the login is not removed: turning Entra-only off brings password sign-in back, and the
  bacpac import procedure does so for the length of the import
  (`MMCA.Store/infra/DISASTER-RECOVERY.md`).
  Same audit-the-inventory caveat as ADR-018 and ADR-020.

## Revision (2026-09-07)
Two changes from the 2026-09-07 security review.

1. **Per-service Service Bus SAS rules** (SEC-ADC-26 / SEC-Store-38). One namespace-wide rule shared
   by every service means any one compromised service holds every other service's rights on the
   broker, and rotating it is an all-services outage. Both templates now declare a rule per service
   and no namespace-wide shared credential at all: ADC has Identity, Conference, Engagement and
   Notification rules (`MMCA.ADC/infra/main.bicep`, stated), and Store has Catalog, Sales and Identity rules
   (`MMCA.Store/infra/main.bicep`, stated).
   Each service's connection string is sourced from its own rule, so a rotation is scoped to one
   service and a leaked credential names its holder.
2. **Data Protection key-ring posture is parameterized in ADC** (SEC-ADC-12 / SEC-ADC-48). The key
   ring is persisted to blob storage (`MMCA.ADC/infra/main.bicep`, application name),
   which by itself leaves it unencrypted at rest. Encrypting it needs three independently reversible
   steps, because the middle one is a role assignment the deploy identity deliberately lacks
   (the same restriction as `grantAvatarStorageRole`): `createDataProtectionKeyVaultKey` mints the
   key, an operator grants the apps identity **Key Vault Crypto User**
   on it by hand, and only then does `dataProtectionKeyVaultKeyUri` switch the hosts over
   (`hasDataProtectionKek`, env var). With the URI set and the role
   missing, the Identity and UI hosts fail to wrap the key ring and authentication breaks, which is
   why the knobs are separate and both default off. The storage account's Shared Key posture is a
   third parameter, documented as still required by the disaster-recovery bacpac path.

**Not changed here:** Key Vault purge protection is not enabled by either template as of this
revision.

## Revision (2026-09-10)

**ADC's Gateway now reads the vault like every other deployable, closing the one adoption difference
above.** `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs` calls
`builder.AddCommonKeyVaultConfiguration()`, matching `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs`,
and ADC's template supplies the two variables the call needs on the `gatewayApp` container
(`MMCA.ADC/infra/main.bicep`): `AZURE_CLIENT_ID` and `KeyVault__Uri`. All
six ADC apps and all five Store apps now carry both.

The two templates supply them differently and that is presentation, not posture: ADC writes the pair
inline in each app's env array, while Store spreads shared variables (`keyVaultUriEnv` at
`MMCA.Store/infra/main.bicep` and `azureClientIdEnv`, used on the gateway). The behaviour is identical either way, because the call is gated on `KeyVault:Uri` and
is inert without it.

Worth restating rather than assuming: this makes the vault a synchronous, hard startup dependency for
the Gateway too. `AddCommonKeyVaultConfiguration`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Configuration/KeyVaultConfigurationExtensions.cs`)
reads at startup, so a vault outage or a revoked Secrets User grant is now a Gateway crash-loop rather
than a degraded backend. That is the same trade the other five apps already made, taken deliberately.

## Revision (2026-10-01)
No decision or rationale changed. The secret counts (nineteen in ADC, fourteen in Store) and placeholder
counts (seven and five) re-measured unchanged. Two statements are corrected in place: the Application Insights
connection string is read from the resource's `properties.ConnectionString`, not `listKeys()`, which only the
Log Analytics shared key uses (`MMCA.ADC/infra/main.bicep`); and the reference-sample validation runs on every
pull request that changes code rather than on every run, since `ci.yml` is PR-only and gates both compile
steps on `needs.changes.outputs.code` (`MMCA.Common/.github/workflows/ci.yml`). One omission is recorded:
Store now carries the same Data Protection key-ring knobs the 2026-09-07 revision lists for ADC
(`grantDataProtectionStorageRole` at `MMCA.Store/infra/main.bicep`, `dataProtectionStorageReady`,
`createDataProtectionKeyVaultKey`, `dataProtectionKeyVaultKeyUri`, `hasDataProtectionKek`, key resource).

## Revision (2026-10-06)
No decision changed. One statement recorded in an earlier revision is corrected.

- **Storage Shared Key is no longer documented as required by anything.** The 2026-09-07 revision
  records the ADC storage account's Shared Key posture as still required by the disaster-recovery
  bacpac path. The parameter now says the application path never needed it (the apps reach blob
  storage through the managed identity by URI) and that its one former consumer, the AtlDevCon bacpac
  restore, ended when that bacpac was deleted on 2026-10-03, so turning it off is unblocked. The
  default is still `true` (`MMCA.ADC/infra/main.bicep`).
- The code references in this ADR were re-checked against the source. All six ADC apps and all five Store apps
  still carry both `AZURE_CLIENT_ID` and `KeyVault__Uri`.
- The secret counts (nineteen and fourteen) and placeholder counts (seven and five) are unchanged, and Key
  Vault purge protection is still not enabled by either template.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the shared identity, the `existing` vault, the
`keyVaultUrl`-only secret lists, the host-side vault read, the placeholder pattern and the additive SQL
staging all hold as written, and the counts re-measure unchanged (nineteen and fourteen vault secrets, seven
and five `unused` placeholders). One statement is added and one corrected.

1. **Key Vault purge protection is a bootstrap step, not an open gap.** The 2026-09-07 and
   2026-10-06 revisions record that neither template enables purge protection. That stays literally
   true and cannot be otherwise: both templates declare the vault `existing`, so no template property
   could set it. The out-of-band bootstrap runbooks the templates point at now prescribe it: ADC
   creates the vault with `--enable-purge-protection true` (`MMCA.ADC/infra/DISASTER-RECOVERY.md`)
   and gives the update-and-verify pair for an existing vault; Store gives the create
   flag and the update command for an existing vault, with no verify step
   (`MMCA.Store/infra/DISASTER-RECOVERY.md`), and states it as mandatory, not optional
   (SEC-Store-58). Whether a live vault actually has it set is not determinable from
   source. The MMCA.Common reference sample creates its own vault with no purge-protection property
   (`MMCA.Common/samples/deployment/main.bicep`).
2. **The reference sample's vault write is its own resource.** `MMCA.Common/samples/deployment/main.bicep`
   only composes the SQL connection string; the `kvSqlConn` secret writes it into the
   vault. The Adoption-boundary sentence is corrected in place. The sample's CI gate is the
   `sample-deployment-validate` job (`MMCA.Common/.github/workflows/ci.yml`), whose two compile
   steps are gated on `needs.changes.outputs.code`; the workflow
   still triggers on `pull_request` only.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
Re-verified for the facts below. No decision changed: both apps still run on the shared existing identity,
the existing vault and `keyVaultUrl`-only secret lists, and the posture is the same in both repos.
Three statements were no longer true and are corrected in place:

1. **Stores vault holds fifteen secrets, not fourteen.** The fifteenth is the gRPC service-token
   signing key (`MMCA.Store/infra/main.bicep`); the secret block is now
   `MMCA.Store/infra/main.bicep`. ADC still writes nineteen (`MMCA.ADC/infra/main.bicep`).
2. **An HS256 secret exists, in Store only.** The service token is HS256 over a shared symmetric key by
   design (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenSettings.cs`),
   and Store delivers it to Identity and Sales like the RSA pair, through a `keyVaultUrl` reference
   (`MMCA.Store/infra/main.bicep`; bound). User tokens are still RS256
   only. Whether ADC adopts service tokens is an ADR-004/ADR-012 question, not a secret-delivery one.
3. **One secret name carries `--`, deliberately.** `Grpc--ServiceToken--SigningKey`
   (`MMCA.Store/infra/main.bicep`) is named so the host-side vault provider maps
   it onto the same `Grpc:ServiceToken:SigningKey` key the platform reference binds.

The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: the shared existing identity, the existing vault, the
`keyVaultUrl`-only secret lists (no inline `value` anywhere), the host-side vault read on all six ADC and all
five Store deployables, the placeholder pattern (seven ADC and five Store `unused` values) and the additive
SQL staging all hold as written.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves the host-side Key Vault configuration source
out of MMCA.Common.Aspire into the `MMCA.Common.Azure` adapter. The secret model (platform-resolved
references, managed identity, one vault per deployment) is unchanged, and so are the keys.

1. **The call is renamed and moved.** `AddCommonKeyVaultConfiguration()` is now
   `AddAzureKeyVaultConfiguration()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureKeyVaultConfigurationExtensions.cs`),
   with the same `KeyVault:Uri` gate, the same `KeyVault:ReloadIntervalMinutes` knob and the same `DefaultAzureCredential` source.
2. **A lost call fails startup.** `KeyVault:Uri` set without the call fails `ValidateOnStart`, naming
   it (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; the call's marker at `AzureKeyVaultConfigurationExtensions.cs`).
3. **No other cloud ships a configuration source.** `MMCA.Common.Aws` registers storage and a broker
   transport only (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`).
4. **Corrected in place:** the Decision bullet that named `AddCommonKeyVaultConfiguration` and its
   `MMCA.Common.Aspire/Configuration/KeyVaultConfigurationExtensions.cs` references, and the two Trade-offs
   references into the same file, now point at the adapter. The consumer `Program.cs` call sites listed in the
   Decision name the call each consumer made when last verified; a consumer on v1.255.0 or later makes the
   renamed call.

## Revision (2026-10-25)
MMCA.Common v1.257.0 adds two more vault-as-configuration sources, one in the AWS adapter and one in
the new Google Cloud adapter (`MMCA.Common/CHANGELOG.md`). The Azure secret model this
record decides for ADC and Store is unchanged, and the Decision gains one bullet for the two sources.

1. **AWS Secrets Manager.** `AddAwsSecretsManagerConfiguration()`, gated on `SecretsManager:NamePrefix`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs`). The AWS SDK v4 client is async only, so the provider's synchronous first load carries
   the one VSTHRD002 pragma
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Secrets/AwsSecretsManagerConfigurationProvider.cs`);
   timed reloads never block and a failed one keeps the values already loaded.
2. **Google Secret Manager.** `AddGoogleSecretManagerConfiguration()`, gated on
   `GoogleSecretManager:ProjectId` + `NamePrefix`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs`), over the synchronous `SecretManagerServiceClient` (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Secrets/GoogleSecretManagerConfigurationProvider.cs`).
   The service's name filter is a substring match, so each listed id is re-checked ordinally as a
   prefix.
3. **Same naming rule, both prefixes on the tripwire.** `--` maps to `:` in both providers
   (`AwsSecretsManagerConfigurationProvider.cs`; `GoogleSecretManagerConfigurationProvider.cs`). The tripwire checks `SecretsManager:NamePrefix` and `GoogleSecretManager:NamePrefix`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`);
   for Google it checks the prefix rather than the project id, because the prefix is what declares that
   the host reads its settings from Secret Manager.
4. **SQL Server on RDS and Cloud SQL has no IAM sign-in.** Neither offers IAM database authentication for
   SQL Server (`MMCA.Common/CHANGELOG.md`). On RDS the password connection string is held in
   Secrets Manager and loaded through `AddAwsSecretsManagerConfiguration()`; on Cloud SQL it is
   either a password connection string from Secret Manager or, on SQL Server 2022 and later, Microsoft
   Entra ID through MMCA.Common.Azure's SqlClient extension
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`).
5. **Superseded:** the Revision (2026-10-24) item 3, "No other cloud ships a configuration source", which was
   true of v1.256.0 and no longer is.

## Revision (2026-10-26)
Re-verified against current source. The secret model, the identity and vault posture, the staged SQL half and
the three cloud configuration sources are unchanged; the ADC and Store templates and deploy workflows grew,
MMCA.Common's `ci.yml` grew and its CHANGELOG gained four releases above v1.257.0. The reference sample
(`MMCA.Common/samples/deployment/main.bicep`) has not changed since v1.255.0 (#596).

1. **Every deployable host makes the renamed call.** All eleven deployable ADC and Store hosts call
   `AddAzureKeyVaultConfiguration()`: Store `Identity.Service/Program.cs`, `Catalog.Service`,
   `Sales.Service`, `Gateway`, `UI.Web`; ADC `Identity.Service`, `Conference.Service`,
   `Engagement.Service`, `Notification.Service`, `Gateway`, `UI.Web`. The Revision
   (2026-10-24) item 4 caveat that the Decision's call sites name the call "each consumer made when
   last verified" no longer applies: the Decision's list is the current call in every host.
2. The code references in this ADR were re-checked against the source. No ADC secret name carries `--`.

## Revision (2026-10-28)
Re-verified against current source. The secret model, the identity and vault posture, the staged SQL half, the
three cloud configuration sources and every count (nineteen ADC secrets, fifteen Store secrets, seven and five
`unused` placeholders, one `--` secret, eleven hosts making the call) are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. Unchanged: the `existing` vault, the `keyVaultUrl`-only secret
lists, the host-side vault read on all eleven deployables under the default parameters, the
three cloud configuration sources and the additive `useManagedIdentitySql` stage. What moved: ADC now
provisions the gRPC service-token key, both templates gain opt-in per-app identities and an opt-in
Entra-only SQL stage, and the Key Vault extension now lives in its own package.

1. **ADC holds twenty vault secrets, and the HS256 key exists in both repos.**
   `Grpc--ServiceToken--SigningKey` is written in ADC as in Store (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`) and delivered to Identity,
   Engagement and Notification (`MMCA.ADC/infra/main.bicep`). Each repo now has exactly one `--` name. Store's count of fifteen is unchanged
   (`MMCA.Store/infra/main.bicep`).
2. **Per-app identities are an opt-in in both templates.** `usePerAppIdentities` defaults to `false`
   (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). Under the default every
   per-app symbol resolves to the shared identity (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`), so the shared-identity statements hold by default. With
   the flag on, each identity holds Key Vault Secrets User on its own secrets only, granted by
   `scripts/security/bootstrap-identities.ps1`, and `KeyVault__Uri` is set empty so the host-side vault
   read is off (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). The Decision, the vault-wide-read trade-off and the
   Adoption boundary are corrected in place.
3. **Entra-only SQL sign-in is a separate opt-in stage.** `sqlEntraOnlyAuthentication` defaults to
   `false` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). ADC applies it only
   with managed-identity SQL and an Entra admin, and setting it back to
   `false` does not turn it off; Store writes the flag's value whenever an Entra admin is
   supplied, so it is reversible (`MMCA.Store/infra/main.bicep`). Both pipelines expose the
   per-app-identity and Entra-only switches (`MMCA.ADC/.github/workflows/deploy.yml`; `MMCA.Store/.github/workflows/deploy.yml`). The Rationale's
   "rollback is the same one parameter" is narrowed to the `useManagedIdentitySql` flip.
4. **The Key Vault extension moved to MMCA.Common.Azure.Startup.**
   `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs`,
   type-forwarded by MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/PublicAPI.Shipped.txt`).
   The call and its keys are unchanged.
5. **Redis and Service Bus identity sign-in are opt-in.** With `useEntraRedis` the Redis string carries
   no key (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`); in ADC, `useEntraServiceBus` with local auth off leaves the broker strings `unused`
   (`MMCA.ADC/infra/main.bicep`). Store's broker strings stay unconditional
   `listKeys()` (`MMCA.Store/infra/main.bicep`).
6. **The shared-secret Rationale counts five in ADC and four in Store**, adding the gRPC key in both
   and ADC's notification-hub string (`MMCA.ADC/infra/main.bicep`).
7. **The reference sample's connection string uses managed-identity authentication with no password**
   (`MMCA.Common/samples/deployment/main.bicep`).
8. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. Unchanged: the shared `existing` identity with opt-in per-app identities,
the `existing` vault, the `keyVaultUrl`-only secret lists, the host-side vault read on all eleven deployables,
the three cloud configuration sources, the additive `useManagedIdentitySql` stage and the opt-in Entra-only
stage. What moved: both templates provision one more vault secret, the previous RSA public key, and the ADC
and Store templates and deploy workflows grew.

1. **The previous RSA public key is a vault secret in both repos.** During a JWKS signing-key
   rotation the outgoing key's public half stays published and accepted. Both templates write it as
   `rsa-previous-public-key-pem`, `unused` when `rsaPreviousPublicKeyPem` is empty
   (`MMCA.ADC/infra/main.bicep`, secret; `MMCA.Store/infra/main.bicep`, secret). Identity references it only while the parameter is set
   (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) and binds it as
   `Jwks__AdditionalKeys__0__RsaPublicKeyPem` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). The Decision's vault and `secretRef` bullets are corrected
   in place.
2. **Counts re-measured.** ADC writes twenty-one vault secrets (`MMCA.ADC/infra/main.bicep`)
   and Store sixteen (`MMCA.Store/infra/main.bicep`). Eight ADC values and six Store values
   are `unused` placeholders when their parameter is empty, now inline in the secret resources
   (`MMCA.ADC/infra/main.bicep`; `MMCA.Store/infra/main.bicep`). The four ADC
   broker strings written `unused` (`MMCA.ADC/infra/main.bicep`) are gated on Service Bus
   local auth being off, not on an empty parameter, and stay under the composite-strings bullet.
3. **Where the v1.329.0 type-forward removal is recorded.** It is in `MMCA.Common/CHANGELOG.md` and
   `MMCA.Common/UPGRADING.md`; MMCA.Common.Azure still references MMCA.Common.Azure.Startup
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. Unchanged: the shared `existing` identity with opt-in per-app identities,
the `existing` vault, the twenty-one ADC and sixteen Store vault secrets, the `keyVaultUrl`-only secret lists,
the `unused` placeholders, the host-side vault read emptied under `usePerAppIdentities`, the three cloud
configuration sources, the composite strings, the two telemetry literals and the staged SQL migration. What
moved: the ADC avatar-grant sentence no longer matches the template, .

1. **ADR-045's avatar-storage grant is not in the ADC template at all.** The Decision used to say it
   sat behind a default-false flag; the template has no such parameter and no role-assignment
   resource. It states that the Storage Blob Data Contributor grant is not declared there, because
   the deploy identity lacks role-assignment-write, and that `scripts/security/bootstrap-identities.ps1`
   creates it per identity and per container (`MMCA.ADC/infra/main.bicep`; the script scopes
   the grant to the container at `MMCA.ADC/scripts/security/bootstrap-identities.ps1`). The
   Conference app's comment at `MMCA.ADC/infra/main.bicep` still calls it account-scoped and
   is out of step with the script. The Decision's out-of-band bullet is corrected in place.
2. **The Rationale's shared-secret counts hold** (five shared ADC secrets, four Store). Redis is referenced at
   `MMCA.ADC/infra/main.bicep` and `MMCA.Store/infra/main.bicep`; SMTP at `MMCA.ADC/infra/main.bicep`; the
   trusted-caller key (`MMCA.Store/infra/main.bicep`); the gRPC key at `MMCA.ADC/infra/main.bicep`
   (`MMCA.Store/infra/main.bicep`); the notification-hub string at `MMCA.ADC/infra/main.bicep`.
3. **Where the v1.329.0 type-forward removal is recorded.** It is in `MMCA.Common/CHANGELOG.md` and
   `MMCA.Common/UPGRADING.md`.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. Unchanged: the `existing` vault, the `keyVaultUrl`-only secret lists, the
twenty-one ADC and sixteen Store secrets the templates write, the eight and six `unused` placeholders, the one
`--` name in each repo, the `AddAzureKeyVaultConfiguration()` call on all eleven deployables, the three cloud
configuration sources and every template default. What moved: the production state of two staged flags is now
recorded, each vault holds one secret the template only references, and the ADC and Store `main.bicep` grew.

1. **Managed-identity SQL is on in production in both repos.** The Adoption boundary used to call the
   `USE_MANAGED_IDENTITY_SQL` repository variable not determinable from source. It is `true` for
   MMCA.ADC and MMCA.Store (read 2026-12-18), and Store's template says so
   (`MMCA.Store/infra/main.bicep`). The password connection string is the template default
   only (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). The Adoption boundary and
   the last trade-off are corrected in place. The stage is additive: it does not by itself turn the
   administrator login off.
2. **Per-app identities are on in ADC production, and not in Store.** `USE_PER_APP_IDENTITIES` is
   `true` for MMCA.ADC (set 2026-12-08) and not set for MMCA.Store (both read 2026-12-18). ADC
   production therefore deploys with `KeyVault__Uri` empty
   (`MMCA.ADC/infra/main.bicep`) and no host-side
   vault read, so the vault-wide-read and hard-startup-dependency trade-offs apply to Store and to the
   template defaults. The Decision's lead now qualifies both the host-side read and the SQL stage by
   default and production state.
3. **The origin-signing key is a vault secret the template references but does not write.** It is
   declared `existing` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) and the deploy generates it when absent
   (`MMCA.ADC/.github/workflows/deploy.yml`, `MMCA.Store/.github/workflows/deploy.yml`). Because every service in a repo reads it, the
   shared-secret count in the Rationale is six in ADC and five in Store, and the plaintext-pipeline
   trade-off names it as the only secret whose value never passes through the template, next to the
   broker, Redis and notification-hub strings the template builds with `listKeys()`.
   [ADR-150](150-authenticated-origin-on-background-hops.md) owns the signing design.
4. **Store also omits the administrator password under its Entra-only flag**
   (`MMCA.Store/infra/main.bicep`), which the Decision attributed to ADC only.
5. The code references in this ADR were re-checked against the source. The container-scoped avatar grant is
   `MMCA.ADC/scripts/security/bootstrap-identities.ps1`, and the Conference comment that still calls it
   account-scoped is `MMCA.ADC/infra/main.bicep`.

## Revision (2026-12-22)

Per-app identities are on in Store production. `USE_PER_APP_IDENTITIES`, `USE_ENTRA_REDIS` and
`USE_ENTRA_SERVICE_BUS` are `true` for MMCA.Store (set 2026-12-22), and each of its five container apps
runs as its own `mmca-prod-uami-<app>` identity, which resolves only that app's vault secrets. Store
production therefore deploys with `KeyVault__Uri` empty, as ADC production does, and the vault-wide-read
and hard-startup-dependency trade-offs that Revision (2026-12-18) item 2 recorded for Store now apply to
the template defaults only. The Adoption boundary is corrected in place. The one-way stages (Redis access
keys off, Service Bus local authentication off, Entra-only SQL) are not set in Store.

## Revision (2027-01-01)
Re-verified against current source. Unchanged: the `existing` vault, the `keyVaultUrl`-only secret lists,
the per-app identities in both productions, the host-side vault read under the shared identity only, the
three cloud configuration sources and the staged SQL design. What moved: of the three stages that switch older
credentials off, Store production has taken two and ADC production one, and one ADC secret has fewer readers.

1. **Both productions have Redis access keys off, and Store has Entra-only SQL sign-in on.**
   `REDIS_ACCESS_KEYS_DISABLED` and `SQL_ENTRA_ONLY_AUTH` are `true` for MMCA.Store (read 2027-01-01), and
   `MMCA.Store/.github/workflows/deploy.yml` maps them to `disableRedisAccessKeys` and
   `sqlEntraOnlyAuthentication`. The Service Bus local-auth stage is not set. This supersedes the last
   sentence of the Revision (2026-12-22). MMCA.ADC sets `USE_ENTRA_REDIS` and
   `REDIS_ACCESS_KEYS_DISABLED` (both set and deployed 2027-01-01) and no Service Bus or Entra-only SQL
   variable.
   The Adoption boundary and the last trade-off are corrected in place.
2. **Store's Entra-only stage is not reverted by its parameter alone.** The template writes the flag's
   value, but `az sql server ad-only-auth disable` has to run before the redeploy (the `sqlEntraOnlyAuth`
   comment in `MMCA.Store/infra/main.bicep`, and "Recovering administration" in
   `MMCA.Store/infra/SQL-MANAGED-IDENTITY.md`). The Decision and the Rationale are corrected in place; this narrows "so it is
   reversible" in the Revision (2026-11-23) item 3.
3. **The ADC SMTP password has one reader.** Only Identity references `smtp-password`
   (`MMCA.ADC/infra/main.bicep`), so the Rationale's shared-secret count is five in each repo.
4. **The `listKeys()` trade-off is qualified.** Under `useEntraRedis`, on in both productions, the Redis string carries no key, and
   the ADC broker strings are `unused` when Service Bus local auth is off (`redisConnectionString` in both
   templates, `serviceBusLocalAuthOff` in `MMCA.ADC/infra/main.bicep`).
5. **The Conference comment matches the script.** It now says the session-material grant covers the
   `session-assets` container only, so the Decision's sentence about the mismatch is removed.
6. **Two ADC parameters in earlier revisions have changed.** `storageAllowSharedKeyAccess` defaults to
   `false` (the Revision (2026-10-06) recorded `true`), and `createDataProtectionKeyVaultKey`, listed in
   the Revision (2026-09-07), no longer exists: an operator creates the `dataprotection-kek` key
   (`MMCA.ADC/infra/main.bicep`). Store keeps that parameter (`MMCA.Store/infra/main.bicep`).

## Related
ADR-037 (`037-field-level-encryption-at-rest.md` directs a consumer to keep the
field-encryption key in Key Vault but decides no delivery
mechanism, and nothing wires that converter today, so no such secret exists in either vault),
ADR-045 (the identity model one layer out: blob access is a data-plane role on the same identity
instead of a secret, which is why its grant carries the same out-of-band caveat), ADR-053 (the
publish-time half of the same no-stored-credential posture: keyless OIDC to nuget.org, build identity
rather than runtime identity), ADR-006 (database per service is why there is one SQL connection-string
secret per service rather than one shared string),
[ADR-150](150-authenticated-origin-on-background-hops.md) (owns origin signing, whose key is the one
vault secret here that never passes through the template or a GitHub secret).
