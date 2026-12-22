# ADR-061: Runtime Secret Management via Key Vault References and Managed Identity

## Status
Accepted (2026-08-01; vault-backed configuration source recorded and citations re-anchored 2026-08-23;
gateway synthetic-traffic secret recorded and citations re-anchored 2026-09-03).
Revised 2026-09-07 (each service gets its own Service Bus SAS rule instead of sharing one
namespace-wide rule, and ADC gained parameterized Data Protection key-ring posture knobs).
Revised 2026-09-11: secret counts re-measured (nineteen in ADC, fourteen in Store), the trusted-caller
key recorded on both Gateways and both UI apps so no deployable is credential-free any more, the
MMCA.Common reference sample recorded as complete, and every `main.bicep`, `deploy.yml` and
`Program.cs` citation re-anchored.
Revised 2026-09-10: ADC's Gateway reads the vault as a configuration source like every other deployable.
Revised 2026-10-01: citations re-anchored and Store's Data Protection key-ring knobs recorded.
Revised 2026-10-06: ADC's storage Shared Key parameter is no longer documented as required by any consumer, and every citation is re-anchored.
Revised 2026-10-07: Key Vault purge protection is recorded as prescribed by both out-of-band vault bootstrap runbooks rather than open, the reference sample's vault write is pinned to its own resource, and every moved ADC citation (plus four Store and Common ones) is re-anchored.
Revised 2026-10-19: Store's vault holds fifteen secrets, one of them the HS256 gRPC service-token key named with `--`, so the HS256 and `--` statements are corrected and the identity, vault and secret-block anchors re-pointed.
Revised 2026-10-21: anchors refreshed after the ADC and Store `main.bicep` and `deploy.yml` growth, with every remaining Decision, Rationale and Trade-offs line anchor re-verified; no decision changed.
Revised 2026-10-24: the host-side vault read is `AddAzureKeyVaultConfiguration()` in MMCA.Common.Azure, configuration keys unchanged ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)); framework anchors in Decision and Trade-offs corrected in place. See Revision (2026-10-24) at the end.
Revised 2026-10-25: two more vault-as-configuration sources, `AddAwsSecretsManagerConfiguration()` (MMCA.Common.Aws) and `AddGoogleSecretManagerConfiguration()` (MMCA.Common.Gcp), with the Key Vault `--` naming rule and tripwire coverage; the Revision (2026-10-24) item 3 is superseded. See Revision (2026-10-25) at the end.
Revised 2026-10-26: all eleven deployable ADC and Store hosts are confirmed to call `AddAzureKeyVaultConfiguration()`, retiring the Revision (2026-10-24) item 4 caveat, and anchors are refreshed after the ADC and Store `main.bicep` and `deploy.yml` growth, MMCA.Common's `ci.yml` and CHANGELOG growth, and a reference-sample shift already present since v1.255.0. See Revision (2026-10-26) at the end.
Revised 2026-10-28: anchors refreshed after the ADC and Store `main.bicep` shifts, three host `Program.cs` shifts, and MMCA.Common's `ci.yml` and CHANGELOG growth; no decision changed. See Revision (2026-10-28) at the end.
Revised 2026-11-23: ADC now provisions the HS256 gRPC service-token key (twenty ADC secrets, one `--` name in each repo), both templates gain opt-in per-app identities that switch the host-side vault read off and an opt-in Entra-only SQL stage (not reversible by parameter in ADC), the Key Vault extension now lives in MMCA.Common.Azure.Startup, and the verified anchors are re-pointed. See Revision (2026-11-23) at the end.
Revised 2026-12-02 (MMCA.Common v1.329.0, `MMCA.Common/CHANGELOG.md:13`): MMCA.Common.Azure no longer type-forwards `AzureKeyVaultConfigurationExtensions`; the class lives only in MMCA.Common.Azure.Startup, which MMCA.Common.Azure references, so the call and its keys are unchanged and only a binary compiled against an older MMCA.Common.Azure is rebuilt (`MMCA.Common/UPGRADING.md:39`). The Decision's host-side path bullet is corrected in place; the Revision (2026-11-23) item 4 stays as recorded.
Revised 2026-12-06: both templates now write the previous RSA public key for JWKS rotation as a vault secret (twenty-one ADC and sixteen Store secrets, eight and six `unused` placeholders), and the anchors are re-pointed after the ADC and Store `main.bicep` and `deploy.yml` growth. See Revision (2026-12-06) at the end.
Revised 2026-12-08: ADR-045's avatar-storage grant is recorded as absent from the ADC template (the operator bootstrap script creates it) rather than behind a default-false flag, and the anchors are refreshed after the ADC `main.bicep` and `deploy.yml` growth and MMCA.Common's `ci.yml`, CHANGELOG, UPGRADING, cloud-provider and sample shifts. See Revision (2026-12-08) at the end.
Revised 2026-12-18: the production state of two staged flags is recorded (managed-identity SQL on in ADC and Store, per-app identities on in ADC only), each vault also holds a generated origin-signing key ([ADR-150](150-authenticated-origin-on-background-hops.md)) that no template parameter or GitHub secret carries, and the anchors are re-pointed after the ADC and Store `main.bicep` growth. See Revision (2026-12-18) at the end.
Revised 2026-12-22: per-app identities are on in Store production too, so neither production uses the shared identity or the host-side vault read. See Revision (2026-12-22) at the end.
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
  (`MMCA.ADC/infra/main.bicep:2271-2273`) and `mmca-prod-apps-identity`
  (`MMCA.Store/infra/main.bicep:1876-1878`). `usePerAppIdentities` (default `false`;
  `MMCA.ADC/infra/main.bicep:38-39`, `MMCA.Store/infra/main.bicep:29`) moves each container app onto
  its own `existing` identity: ADC names six per-app symbols that resolve to the shared identity under
  the default (`MMCA.ADC/infra/main.bicep:2284-2302`), and Store declares five per-app identities and
  picks between them and the shared one through per-app id and client-id variables
  (`MMCA.Store/infra/main.bicep:1886-1900`, `:1905-1914`). The per-app identities and every grant
  they hold are created by the operator with `scripts/security/bootstrap-identities.ps1`, never by the
  deploy (`MMCA.ADC/infra/main.bicep:2275-2283`, `MMCA.Store/infra/main.bicep:1880-1885`). Every
  container app attaches its identity (`MMCA.ADC/infra/main.bicep:2671`, `:2980`, `:3147`, `:3313`,
  `:3517`, `:3687`; `MMCA.Store/infra/main.bicep:2365`, `:2597`, `:2734`, `:2914`, `:3043`), and
  the same identity is the ACR pull credential, so no registry admin password exists either
  (`MMCA.ADC/infra/main.bicep:2266-2267`, `:2282-2283`; `MMCA.Store/infra/main.bicep:1871-1873`).
- **The vault is referenced, not created; the deployment writes the values into it.** The template
  declares the vault as `existing` (`MMCA.ADC/infra/main.bicep:2363-2365`,
  `MMCA.Store/infra/main.bicep:2030-2032`) and then writes secret child resources: twenty-one in ADC
  (`MMCA.ADC/infra/main.bicep:2505-2660`, the notification-hub string conditional at `:2548`) and
  sixteen in Store (`MMCA.Store/infra/main.bicep:2060-2156`). One more vault secret in each repo is
  referenced but not written by the template: the origin-signing key
  ([ADR-150](150-authenticated-origin-on-background-hops.md)), declared `existing`
  (`MMCA.ADC/infra/main.bicep:2609-2612`, `MMCA.Store/infra/main.bicep:2177-2180`), generated by a
  deploy step only when the vault does not hold it yet (`MMCA.ADC/.github/workflows/deploy.yml:2188`,
  `MMCA.Store/.github/workflows/deploy.yml:1894`; with per-app identities an operator creates and
  grants it before the first deploy, `MMCA.ADC/infra/main.bicep:2595-2599`) and delivered to the four ADC and three Store
  services, never to a Gateway or UI, as the same `keyVaultUrl` reference.
- **Every Container App secret entry is a `keyVaultUrl` reference bound to the app's identity.** ADC
  Identity (`MMCA.ADC/infra/main.bicep:2688`), Conference (`:2997`), Engagement (`:3164`),
  Notification (`:3340`); Store Identity (`MMCA.Store/infra/main.bicep:2382`), Catalog (`:2614`),
  Sales (`:2763`). Not one entry carries an inline `value`. Each Gateway carries at most two, both
  conditional: the synthetic-traffic bypass key its edge rate limiter checks (ADR-088) and the
  trusted-caller key, written as the same `keyVaultUrl` reference and gated on
  `hasSyntheticTrafficSecret` and `hasTrustedCallerSecret`, so the list is empty when both parameters
  are unset (`MMCA.ADC/infra/main.bicep:3537`, trusted caller at `:3542`;
  `MMCA.Store/infra/main.bicep:2935`, `:2938`). The UI apps carry one conditional entry each, the same
  trusted-caller key the Gateway checks (`MMCA.ADC/infra/main.bicep:3709`,
  `MMCA.Store/infra/main.bicep:3062`), so no deployable is credential-free today.
- **Containers consume secrets only through `secretRef`.** The SQL connection string
  (Identity's entry at `MMCA.ADC/infra/main.bicep:2733`, `MMCA.Store/infra/main.bicep:2422`), the broker connection string
  (`MMCA.ADC/infra/main.bicep:2809`, `MMCA.Store/infra/main.bicep:2460`), the RSA signing pair (the
  private key the issuer signs with, the public key its in-process validation and its JWKS endpoint
  publish: `MMCA.ADC/infra/main.bicep:2853-2854`, `:2857`; `MMCA.Store/infra/main.bicep:2513-2514`,
  `:2517`), the previous signing key's public half during a JWKS rotation, written as
  `rsa-previous-public-key-pem` (`MMCA.ADC/infra/main.bicep:2572-2576`,
  `MMCA.Store/infra/main.bicep:2111-2115`), referenced by Identity only while
  `rsaPreviousPublicKeyPem` is set (`hasPreviousRsaKey` at `MMCA.ADC/infra/main.bicep:207` and
  `MMCA.Store/infra/main.bicep:164`; references `MMCA.ADC/infra/main.bicep:2703`,
  `MMCA.Store/infra/main.bicep:2393`) and bound as `Jwks__AdditionalKeys__0__RsaPublicKeyPem`
  (`MMCA.ADC/infra/main.bicep:2882`, `MMCA.Store/infra/main.bicep:2532`), SMTP (`MMCA.ADC/infra/main.bicep:2871`, `:3445`; `MMCA.Store/infra/main.bicep:2521`,
  `:2863`), the OAuth client secrets (`MMCA.ADC/infra/main.bicep:2887`, `:2891`, `:2897`), the
  Anthropic key (`:3099`), the native-push hub connection string (`:2869`, `:3443`), the gateway
  synthetic-traffic bypass key (`:3595`, `MMCA.Store/infra/main.bicep:2989`), the trusted-caller key
  (`MMCA.ADC/infra/main.bicep:3602`, `:3768`; `MMCA.Store/infra/main.bicep:2995`, `:3118`), and the
  two Stripe keys (`MMCA.Store/infra/main.bicep:2859-2860`). RSA is the only user-token signing key material
  either template provisions: production signs user tokens with RS256 (ADR-004). The one HS256 key is
  the east-west gRPC service-token key, provisioned in both repos as `Grpc--ServiceToken--SigningKey`
  (`MMCA.ADC/infra/main.bicep:2582-2586`, rationale `:2577-2581`;
  `MMCA.Store/infra/main.bicep:2120-2124`, rationale `:2116-2119`; HS256 by design in
  `MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenSettings.cs:13`).
  ADC delivers it to Identity, Engagement and Notification through the same `keyVaultUrl` reference
  (`MMCA.ADC/infra/main.bicep:2696`, `:3169`, `:3346`) and binds it as
  `Grpc__ServiceToken__SigningKey` (`:2861`, `:3241`, `:3425`); Store delivers it to Identity and
  Sales (`MMCA.Store/infra/main.bicep:2389`, `:2768`; bound at `:2519`, `:2843`).
- **A second, host-side path reads the same vault as a configuration source, under the shared
  identity.** Alongside the platform-resolved references, both templates set `KeyVault__Uri` and
  `AZURE_CLIENT_ID` on every app whose host calls `AddAzureKeyVaultConfiguration`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs:80-120`,
  in the package MMCA.Common.Azure references at
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`), which layers the vault
  over `IConfiguration` at startup. Store wires all five deployables through two shared env entries
  (`keyVaultUriEnv` at `MMCA.Store/infra/main.bicep:2336-2339`, `azureClientIdEnv` at `:2346-2349`,
  given each app's client id through `union` at `:2417`, `:2648`, `:2798`, `:2972`, `:3103`); ADC
  writes `KeyVault__Uri` inline on each of its six apps (`MMCA.ADC/infra/main.bicep:2833`, `:3088`,
  `:3258`, `:3435`, `:3589`, `:3745`). Under `usePerAppIdentities` both templates set that value to
  empty, which the call treats as absent, because the source lists the whole vault and a per-app
  identity holds Key Vault Secrets User on its own secrets only; every value an app binds still
  arrives through its `keyVaultUrl` references (`MMCA.Store/infra/main.bicep:2330-2335`,
  `MMCA.ADC/infra/main.bicep:38`). The calls themselves sit in each host's `Program.cs`: Store
  `Identity.Service:49`, `Catalog.Service:43`, `Sales.Service:66`, `Gateway:67`, `UI.Web:39`; ADC
  `Identity.Service:88`, `Conference.Service:103`, `Engagement.Service:71`, `Notification.Service:70`,
  `Gateway:75`, `UI.Web:40`. The two Gateways call it on the builder directly; the other nine hosts
  pass it as a `ConfigureConfigurationSources` callback (ADC Conference's is a block lambda,
  `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:97-103`). The call is
  gated on `KeyVault:Uri` and does nothing at all without it, so local runs and tests take no Azure
  dependency (`AzureKeyVaultConfigurationExtensions.cs:89-92`, comment `:84-88`). It authenticates with
  `DefaultAzureCredential` against the same Key Vault Secrets User grant the references already use,
  which is what makes `AZURE_CLIENT_ID` load-bearing: these apps carry only a user-assigned identity,
  so an unpinned client id fails the startup read (`MMCA.Store/infra/main.bicep:2341-2345`; ADC pins
  it on each app, for example `MMCA.ADC/infra/main.bicep:2825`). Secret names map `--` onto the configuration separator
  (`AzureKeyVaultConfigurationExtensions.cs:45-48`, `:117`). Exactly one secret in each repo carries
  `--`, and on purpose: `Grpc--ServiceToken--SigningKey` (`MMCA.ADC/infra/main.bicep:2584`,
  `MMCA.Store/infra/main.bicep:2122`) is named so that it maps onto `Grpc:ServiceToken:SigningKey`,
  the same key its `keyVaultUrl` reference binds, so both paths agree on one value
  (`MMCA.ADC/infra/main.bicep:2577-2581`, `MMCA.Store/infra/main.bicep:2116-2119`). Every other name
  carries no `--`, so the source adds values without re-pointing any setting the apps already bind.
- **The same host-side source exists for AWS and Google Cloud, with the Key Vault naming rule.** Each
  is an opt-in adapter call that does nothing without its gate and leaves a startup-tripwire marker
  when it runs. AWS is `AddAwsSecretsManagerConfiguration()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs:83`), gated
  on `SecretsManager:NamePrefix` (read at `:86`, a no-op when blank at `:92`, marker at `:126`),
  with optional `Region`, `ServiceUrl`, `AccessKeyId` + `SecretAccessKey` and `ReloadIntervalMinutes`
  (`:41`-`:49`). Its provider lists the secrets under the prefix and reads them with
  `BatchGetSecretValue` in chunks of 20
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Secrets/AwsSecretsManagerConfigurationProvider.cs:33`,
  `:148`, `:190`), and a secret it cannot read fails startup, naming it (`:196`). It carries one
  VSTHRD002 pragma: `ConfigurationProvider.Load` is synchronous and the AWS SDK v4 client is async
  only, so the first read blocks once during host construction (`:88`-`:90`). Google is
  `AddGoogleSecretManagerConfiguration()`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs:83`), gated
  on both `GoogleSecretManager:ProjectId` and `GoogleSecretManager:NamePrefix` (`:86`-`:87`, a no-op
  when either is blank at `:93`, marker at `:117`), with an optional `ReloadIntervalMinutes`
  (`:42`-`:44`). It reads the latest version of each secret, only if that version is enabled
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Secrets/GoogleSecretManagerConfigurationProvider.cs:206`, `:214`,
  `:221`) through the client's synchronous methods, so it needs no blocking wait on a
  task (`:26`-`:27`, the list call at `:173`). Both map names the Key Vault way, stripping the prefix
  and mapping `--` to `:` (`AwsSecretsManagerConfigurationProvider.cs:35`, `:78`,
  `GoogleSecretManagerConfigurationProvider.cs:38`, `:91`), so one secret set moves between clouds by
  renaming its prefix. The tripwire checks both prefixes: `SecretsManager:NamePrefix` or
  `GoogleSecretManager:NamePrefix` set without its call fails `ValidateOnStart`, naming it
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:29`, `:40`,
  `:107`, `:117`). SQL Server on RDS and on Cloud SQL has no IAM database authentication,
  and the framework's IAM adapters cover PostgreSQL only
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs:12`,
  `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs:9`),
  so a SQL Server host on RDS carries a password connection string held in Secrets Manager
  (`MMCA.Common/CHANGELOG.md:1846`), and on Cloud SQL either a password connection string from Secret
  Manager or, on SQL Server 2022 and later, Microsoft Entra ID through the SqlClient extension in
  MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:89-92`).
- **Composite connection strings are assembled at deploy time and land only in the vault.** Under the
  default parameters the Redis string embeds a key read with `listKeys()`; with the opt-in
  `useEntraRedis` the services sign in with their identity and the string carries no key
  (`MMCA.ADC/infra/main.bicep:44-45`, `:2225-2227`; `MMCA.Store/infra/main.bicep:35`, `:1806`). Each
  broker string comes from that service's own SAS rule rather than the namespace root
  (`MMCA.ADC/infra/main.bicep:293-296`, `MMCA.Store/infra/main.bicep:220-222`); in ADC the opt-in
  `useEntraServiceBus` with SAS local auth switched off leaves those strings `unused`
  (`MMCA.ADC/infra/main.bicep:50-54`, gate `:292`, strings `:293-296`), while Store's stay unconditional. The
  per-database SQL strings are composed from shared segments (`MMCA.ADC/infra/main.bicep:277-284`,
  `MMCA.Store/infra/main.bicep:194-197`, `perAppSql` at `:202`, per-database strings `:205-213`, which bypass Store's shared
  base when per-app identities and managed-identity SQL are both on). All of them are written straight into vault secrets, so the
  assembled value never appears in app configuration.
- **An unconfigured optional secret gets a placeholder, not a missing entry.** Eight ADC values and
  six Store values (the previous RSA public key among them) are written as the literal `unused` when
  their parameter is empty (`MMCA.ADC/infra/main.bicep:2575`, `:2622`, `:2629`, `:2639`, `:2644`,
  `:2649`, `:2654`, `:2659`; `MMCA.Store/infra/main.bicep:2114`, `:2128`, `:2133`, `:2138`, `:2146`,
  `:2155`), while the app-side
  reference is conditional (for example `hasSmtpPassword` at `MMCA.ADC/infra/main.bicep:211` and
  `MMCA.Store/infra/main.bicep:169`), so the vault entry always exists but an unconfigured
  feature is simply absent from the app.
- **The two role assignments are bootstrapped out of band, deliberately.** The deploy identity holds
  Key Vault Secrets Officer to write the values; the apps hold Key Vault Secrets User to read them;
  the vault and both grants are created outside the template because the deploy principal has
  Contributor without role-assignment-write (out-of-band notes at `MMCA.ADC/infra/main.bicep:2355-2358`
  and `MMCA.Store/infra/main.bicep:2026-2029`; the Contributor reason at
  `MMCA.ADC/infra/main.bicep:2268-2269` and `MMCA.Store/infra/main.bicep:1873-1874`). It is the same
  least-privilege posture that leaves ADR-045's avatar-storage data-plane grant (Storage Blob Data
  Contributor) out of the ADC template entirely: `scripts/security/bootstrap-identities.ps1` creates
  it per identity and per container (`MMCA.ADC/infra/main.bicep:2105-2110`,
  `MMCA.ADC/scripts/security/bootstrap-identities.ps1:262`). The Conference app's session-material
  comment still calls the grant account-scoped (`MMCA.ADC/infra/main.bicep:3091-3092`); the script
  scopes it to the container.
  The bootstrap commands are written out in the framework's reference runbook
  (`MMCA.Common/samples/deployment/DEPLOYMENT.md:14-36`).
- **SQL authentication is staged behind `useManagedIdentitySql`, and the stage is additive.** The
  parameter defaults to `false` (`MMCA.ADC/infra/main.bicep:36`, `MMCA.Store/infra/main.bicep:26`)
  and selects one of two auth segments for the connection-string base:
  `Authentication=Active Directory Managed Identity` with the identity's client id, or the SQL login
  plus password (`MMCA.ADC/infra/main.bicep:277-278`, `MMCA.Store/infra/main.bicep:194-196`). The
  Entra admin the flip depends on is provisioned only when its object id is supplied and does not
  itself set `azureADOnlyAuthentication`, so password login keeps working during the transition
  (`MMCA.ADC/infra/main.bicep:1423-1438`, `MMCA.Store/infra/main.bicep:1330-1345`). A further opt-in
  stage, `sqlEntraOnlyAuthentication` (default `false`; `MMCA.ADC/infra/main.bicep:41-42`,
  `MMCA.Store/infra/main.bicep:32`), turns Entra-only sign-in on. In ADC it takes effect only with
  managed-identity SQL and an Entra admin (`MMCA.ADC/infra/main.bicep:1397`), then stops re-sending
  the administrator password (`MMCA.ADC/infra/main.bicep:1410`) and is declared only while effective
  (`MMCA.ADC/infra/main.bicep:1440-1454`); setting it back to `false` does not turn Entra-only off,
  and recovery is a runbook CLI step (`MMCA.ADC/infra/main.bicep:41`, `:1444`). Store declares the
  setting whenever an Entra admin is supplied and writes the flag's value, so `false` writes `false`
  (`MMCA.Store/infra/main.bicep:1347-1362`, value at `:1359`), and it too stops re-sending the
  administrator password while the flag is on (`:1326`). The pipeline exposes the three SQL
  stages (supply the Entra admin, run the per-database external-provider grants by hand, then set the
  flag) plus the per-app-identity and Entra-only switches (`MMCA.ADC/.github/workflows/deploy.yml:2055-2091`;
  `MMCA.Store/.github/workflows/deploy.yml:1746-1796`, where a guard refuses Entra-only before
  managed-identity SQL and an Entra admin at `:1789-1792`), driven by repository variables that are
  absent by default (`MMCA.ADC/.github/workflows/deploy.yml:1835-1841`,
  `MMCA.Store/.github/workflows/deploy.yml:1587-1597`).

**Adoption boundary.** The secret-reference half is shipped and identical in both deployed apps, and
the configuration-source half is now shipped on every deployable in both (see the 2026-09-10 revision;
the Gateway difference recorded here is closed) and active under the default shared identity only.
The per-app-identity and Entra-only stages are opt-in and off by default in both templates. Both
productions have opted in to per-app identities: `USE_PER_APP_IDENTITIES` is `true` for MMCA.ADC (set
2026-12-08) and MMCA.Store (set 2026-12-22), so both deploy with `KeyVault__Uri` empty and the
host-side vault read off. The SQL half is staged in both and off in both template defaults, so with the default
parameters every app-to-database connection string still carries `User ID` and `Password`
(`MMCA.ADC/infra/main.bicep:277`, `MMCA.Store/infra/main.bicep:196`). That password is itself a vault
secret and never app configuration, so what remains is a shared SQL login, not an exposed one.
Production is past that default in both: `USE_MANAGED_IDENTITY_SQL` is `true` for MMCA.ADC and
MMCA.Store (read 2026-12-18; `MMCA.Store/infra/main.bicep:1378-1380` states the same for Store), so the
deployed services sign in to SQL with their managed identity and no password.
MMCA.Common carries the posture as a reference sample rather than a
deployment: `MMCA.Common/samples/deployment/main.bicep:100` creates an RBAC-authorized vault
(`:107`), `:172` composes the SQL connection string (managed-identity authentication, no password)
and `:174` writes it into the vault, `:258-260` and `:267` attach the identity (declared `existing`
at `:66`) for both secret reads and ACR pull, `:272` declares the matching `keyVaultUrl` secret
entry, and `:284` reads it through a `secretRef`. The sample now closes the loop it used to leave
open, and CI type-checks it on every pull request that changes code; a docs-only PR skips both
compile steps (`sample-deployment-validate` at `MMCA.Common/.github/workflows/ci.yml:1052`, bicep
builds at `:1064` and `:1068`, gated at `:1063` and `:1067`).
MMCA.Helpdesk has no `infra/` directory and no deploy workflow at all: its four workflows are
`ci.yml`, the two Claude ones (`claude.yml`, `claude-code-review.yml`), and `release-templates.yml`,
which packages and publishes the `MMCA.Templates` dotnet-new pack rather than any infrastructure. So
there is nothing for it to adopt. This mirrors how ADR-018 and ADR-020 record partial adoption: the mechanism is decided, the
consumer-by-consumer state is named.

## Rationale
- **A reference has one home; a literal has as many homes as it has consumers.** Six vault secrets
  in ADC and five in Store are referenced by more than one app: Redis by all four ADC services
  (`MMCA.ADC/infra/main.bicep:2691`, `:3000`, `:3166`, `:3343`) and all three Store services
  (`MMCA.Store/infra/main.bicep:2385`, `:2616`, `:2766`), the SMTP password by two apps in each
  (`MMCA.ADC/infra/main.bicep:2699`, `:3349`; Store Identity and Sales,
  `MMCA.Store/infra/main.bicep:2392`, `:2775`), the trusted-caller key by the Gateway that checks it
  and the UI that presents it (`MMCA.ADC/infra/main.bicep:3542`, `:3709`;
  `MMCA.Store/infra/main.bicep:2938`, `:3062`), the gRPC service-token key by three ADC apps and two
  Store apps (`MMCA.ADC/infra/main.bicep:2696`, `:3169`, `:3346`; `MMCA.Store/infra/main.bicep:2389`,
  `:2768`), the origin-signing key by all four ADC services (`MMCA.ADC/infra/main.bicep:2692`, `:3001`,
  `:3167`, `:3344`) and all three Store services (`MMCA.Store/infra/main.bicep:2390`, `:2618`, `:2769`),
  and in ADC the conditional notification-hub string by Identity and Notification
  (`MMCA.ADC/infra/main.bicep:2698`, `:3348`; Notification list at `:3340`). As references they are one vault entry pointed
  at from several apps; as literals they would be several copies to keep in step. The broker string is
  deliberately not on that list: since the 2026-09-07 revision each service reads its own.
- **Reuse the identity that already existed.** The user-assigned identity was introduced to pull
  images from ACR without the registry admin password
  (`MMCA.ADC/infra/main.bicep:2266-2270`, `MMCA.Store/infra/main.bicep:1871-1875`). Granting it Key Vault
  Secrets User extends one principal rather than introducing a second credential-holding model, and
  leaves one thing to audit. The opt-in per-app identities follow the same model: `existing`
  references whose grants are bootstrapped out of band (`MMCA.ADC/infra/main.bicep:2275-2283`).
- **Keeping the grants out of the template is what keeps the deploy identity least-privileged.** A
  template that created its own role assignments would need role-assignment-write on the deploy
  principal, which is exactly the permission the deployment deliberately does not have.
- **Additive staging makes the SQL migration reversible.** The Entra admin does not disable password
  login and the flag defaults off, so stage 1 changes nothing observable, and the rollback from a bad
  `useManagedIdentitySql` flip is the same one parameter. A big-bang switch to Entra-only auth would
  have no way back if the per-database grants were wrong, which is why Entra-only is its own last,
  guarded stage. In ADC that stage is not reversed by its parameter: setting
  `sqlEntraOnlyAuthentication` back to `false` leaves Entra-only on, and recovery is a runbook CLI
  step (`MMCA.ADC/infra/main.bicep:41`, `:1444`). Store writes the flag's value, so `false` reverts it
  (`MMCA.Store/infra/main.bicep:1347-1351`, `:1359`).

## Trade-offs
- **One identity means vault-wide read for every app that carries it.** A Key Vault Secrets User grant
  is scoped to the vault, so any app running as the shared identity can read every secret in it, not
  only the ones its own `secrets` list names. That holds under the default. The opt-in
  `usePerAppIdentities` narrows each app to Key Vault Secrets User on its own secrets, bootstrapped by
  `scripts/security/bootstrap-identities.ps1` (`MMCA.ADC/infra/main.bicep:38`,
  `MMCA.Store/infra/main.bicep:2330-2335`), at two costs: several more out-of-band identities and
  grants, and the host-side vault configuration source, which needs a vault-wide list and is switched
  off under that flag. Both productions run with the flag on, so this trade-off applies to the template
  defaults only.
- **The template alone does not stand up an environment.** The vault, the identity, its AcrPull grant
  and both Key Vault roles must already exist; `main.bicep` references them
  (`MMCA.ADC/infra/main.bicep:2271-2273`, `:2363-2365`) and cannot report that a grant is missing. The
  prerequisites live in each repo's private `infra/DISASTER-RECOVERY.md` and, in distilled form, in
  `MMCA.Common/samples/deployment/DEPLOYMENT.md:14-36`.
- **The pipeline is still a plaintext path.** Values arrive as `@secure()` bicep parameters written
  from GitHub secrets into a parameters file at deploy time
  (`MMCA.ADC/.github/workflows/deploy.yml:1804-1863` maps them into the step environment, secrets at
  `:1805-1832`, RSA key at `:1807`, and `:1918-1947` writes the file, RSA keys appended at `:1949-1954`,
  the previous public key at `:1956-1962`). The vault removes the app-configuration copy, not
  the CI copy; rotating a secret that arrives this way still means rotating a GitHub secret and
  redeploying. Two kinds of secret do not arrive this way. The broker, Redis and (ADC only)
  notification-hub strings embed keys the template reads from the Azure resource with `listKeys()`
  (`MMCA.ADC/infra/main.bicep:293-296`, `:2225-2227`, `:2551`; `MMCA.Store/infra/main.bicep:220-222`,
  `:1806-1808`), so no GitHub secret or template parameter carries them. The origin-signing key is the
  only one whose value never passes through the template at all: it is created directly in the vault,
  by the deploy step or an operator (`MMCA.ADC/infra/main.bicep:2592-2595`,
  `MMCA.Store/infra/main.bicep:2163-2167`), and rotating it means moving the template to a new vault
  secret rather than replacing a GitHub secret.
- **The `unused` placeholder makes the vault a poor inventory.** A secret written as `unused` is
  indistinguishable in the vault from a configured one; only the app's `secrets` list says which
  credentials are actually live.
- **Two literal values remain in the template.** The Application Insights connection string is an
  ordinary env var (`MMCA.ADC/infra/main.bicep:333-336`, `MMCA.Store/infra/main.bicep:259-262`) and the
  Log Analytics shared key is passed inline to the managed environment
  (`MMCA.ADC/infra/main.bicep:2239-2264`, `MMCA.Store/infra/main.bicep:1856-1869`). Both are telemetry
  ingestion keys resolved at deploy time, not application credentials, and neither is covered by this
  decision: the connection string is read from the Application Insights resource's
  `properties.ConnectionString` (`MMCA.ADC/infra/main.bicep:335`, `MMCA.Store/infra/main.bicep:261`),
  and only the shared key comes from `listKeys()` (`MMCA.ADC/infra/main.bicep:2248`,
  `MMCA.Store/infra/main.bicep:1865`).
- **The host-side vault read is a hard startup dependency.** The configuration source is added
  synchronously in the host builder, so a vault read that cannot authenticate (an unpinned
  `AZURE_CLIENT_ID` is the documented case) crash-loops the app rather than degrading one feature
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs:66-68`,
  `MMCA.Store/infra/main.bicep:2341-2345`). Neither template sets `KeyVault:ReloadIntervalMinutes`, so
  the vault is read once at startup and a rotated secret reaches those hosts on their next restart
  (`AzureKeyVaultConfigurationExtensions.cs:39-41`, `:100-111`). Where `usePerAppIdentities` is on, as in
  both productions, the read is off and this dependency does not apply.
- **The staged SQL half is inert until an operator acts.** The template default still composes the
  shared SQL admin login, and a new environment stays on it until the per-database
  `CREATE USER ... FROM EXTERNAL PROVIDER` grants are run and the flag is set. Both production
  deployments have taken that step, so their services no longer authenticate with the password, but
  the stage is additive: the server goes on accepting the administrator login until Entra-only
  sign-in is turned on (`MMCA.ADC/infra/main.bicep:1423-1426`,
  `MMCA.Store/infra/main.bicep:1380-1382`), so that password still has to be protected and rotated.
  Same audit-the-inventory caveat as ADR-018 and ADR-020.

## Revision (2026-09-07)
Two changes from the 2026-09-07 security review.

1. **Per-service Service Bus SAS rules** (SEC-ADC-26 / SEC-Store-38). One namespace-wide rule shared
   by every service means any one compromised service holds every other service's rights on the
   broker, and rotating it is an all-services outage. Both templates now declare a rule per service
   and no namespace-wide shared credential at all: ADC has Identity, Conference, Engagement and
   Notification rules (`MMCA.ADC/infra/main.bicep:965`, `:977`, `:989`, `:1001`, stated at
   `:196-197`), and Store has Catalog, Sales and Identity rules
   (`MMCA.Store/infra/main.bicep:988`, `:1000`, `:1012`, stated at `:150-154`).
   Each service's connection string is sourced from its own rule, so a rotation is scoped to one
   service and a leaked credential names its holder.
2. **Data Protection key-ring posture is parameterized in ADC** (SEC-ADC-12 / SEC-ADC-48). The key
   ring is persisted to blob storage (`MMCA.ADC/infra/main.bicep:1582`, application name at `:1583`),
   which by itself leaves it unencrypted at rest. Encrypting it needs three independently reversible
   steps, because the middle one is a role assignment the deploy identity deliberately lacks
   (the same restriction as `grantAvatarStorageRole`): `createDataProtectionKeyVaultKey` mints the
   key (`:139`, resource at `:1343`), an operator grants the apps identity **Key Vault Crypto User**
   on it by hand, and only then does `dataProtectionKeyVaultKeyUri` (`:142`) switch the hosts over
   (`hasDataProtectionKek` at `:160`, env var at `:1637-1638`). With the URI set and the role
   missing, the Identity and UI hosts fail to wrap the key ring and authentication breaks, which is
   why the knobs are separate and both default off. The storage account's Shared Key posture is a
   third parameter (`:136`), documented as still required by the disaster-recovery bacpac path.

**Not changed here:** Key Vault purge protection is not enabled by either template as of this
revision.

## Revision (2026-09-10)

**ADC's Gateway now reads the vault like every other deployable, closing the one adoption difference
above.** `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:66` calls
`builder.AddCommonKeyVaultConfiguration()`, matching `MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:63`,
and ADC's template supplies the two variables the call needs on the `gatewayApp` container
(`MMCA.ADC/infra/main.bicep:2140`): `AZURE_CLIENT_ID` at `:2213` and `KeyVault__Uri` at `:2214`. All
six ADC apps and all five Store apps now carry both.

The two templates supply them differently and that is presentation, not posture: ADC writes the pair
inline in each app's env array, while Store spreads shared variables (`keyVaultUriEnv` at
`MMCA.Store/infra/main.bicep:1355` and `azureClientIdEnv` at `:1365`, used on the gateway at `:1865`
and `:1866`). The behaviour is identical either way, because the call is gated on `KeyVault:Uri` and
is inert without it.

Worth restating rather than assuming: this makes the vault a synchronous, hard startup dependency for
the Gateway too. `AddCommonKeyVaultConfiguration`
(`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Configuration/KeyVaultConfigurationExtensions.cs:78`)
reads at startup, so a vault outage or a revoked Secrets User grant is now a Gateway crash-loop rather
than a degraded backend. That is the same trade the other five apps already made, taken deliberately.

## Revision (2026-10-01)
No decision or rationale changed. Every `main.bicep`, `deploy.yml`, `Program.cs`, sample and CI
citation in the sections above is re-anchored, and the secret counts (nineteen in ADC, fourteen in
Store) and placeholder counts (seven and five) re-measured unchanged. Two statements are corrected in
place: the Application Insights connection string is read from the resource's
`properties.ConnectionString`, not `listKeys()`, which only the Log Analytics shared key uses
(`MMCA.ADC/infra/main.bicep:245`, `:1435`); and the reference-sample validation runs on every pull
request that changes code rather than on every run, since `ci.yml` is PR-only and gates both compile
steps on `needs.changes.outputs.code` (`MMCA.Common/.github/workflows/ci.yml:830`, `:834`). One
omission is recorded: Store now carries the same Data Protection key-ring knobs the 2026-09-07
revision lists for ADC (`grantDataProtectionStorageRole` at `MMCA.Store/infra/main.bicep:94`,
`dataProtectionStorageReady` at `:97`, `createDataProtectionKeyVaultKey` at `:100`,
`dataProtectionKeyVaultKeyUri` at `:103`, `hasDataProtectionKek` at `:124`, key resource at `:1275`).
The anchors inside the 2026-09-07 and 2026-09-10 revisions are left as recorded.

## Revision (2026-10-06)
No decision changed. One statement recorded in an earlier revision is corrected, and the anchors
those older revisions leave as recorded are given their current locations here.

- **Storage Shared Key is no longer documented as required by anything.** The 2026-09-07 revision
  records the ADC storage account's Shared Key posture as still required by the disaster-recovery
  bacpac path. The parameter now says the application path never needed it (the apps reach blob
  storage through the managed identity by URI) and that its one former consumer, the AtlDevCon bacpac
  restore, ended when that bacpac was deleted on 2026-10-03, so turning it off is unblocked. The
  default is still `true` (`MMCA.ADC/infra/main.bicep:138-139`).
- **Current locations for the 2026-09-07 revision.** ADC Service Bus rules
  `MMCA.ADC/infra/main.bicep:1109`, `:1121`, `:1133`, `:1145` (stated at `:226-229`); Store rules
  `MMCA.Store/infra/main.bicep:1035`, `:1047`, `:1059` (stated at `:154-158`). ADC Data Protection
  blob URI `MMCA.ADC/infra/main.bicep:1770`, application name `:1771`,
  `createDataProtectionKeyVaultKey` `:142` with its key resource at `:1529`,
  `dataProtectionKeyVaultKeyUri` `:145`, `hasDataProtectionKek` `:166`, env var `:1825-1826`
  (Identity) and `:2593-2594` (UI), `storageAllowSharedKeyAccess` `:139`.
- **Current locations for the 2026-09-10 revision.** `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:67`;
  ADC `gatewayApp` `MMCA.ADC/infra/main.bicep:2353`, `AZURE_CLIENT_ID` `:2430`, `KeyVault__Uri`
  `:2431`; Store `keyVaultUriEnv` `MMCA.Store/infra/main.bicep:1402`, `azureClientIdEnv` `:1412`,
  used on the gateway at `:1935-1936`. All six ADC apps and all five Store apps still carry both.
- Every `main.bicep`, `deploy.yml` and `Program.cs` citation in Decision, Rationale and Trade-offs
  is re-verified and re-anchored against current source; the secret counts (nineteen and fourteen)
  and placeholder counts (seven and five) are unchanged, and Key Vault purge protection is still not
  enabled by either template.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the shared identity, the `existing` vault,
the `keyVaultUrl`-only secret lists, the host-side vault read, the placeholder pattern and the
additive SQL staging all hold as written, and the counts re-measure unchanged (nineteen and fourteen
vault secrets, seven and five `unused` placeholders). One statement is added and one corrected. Every
ADC `main.bicep` and `deploy.yml` citation above that moved is re-anchored in place
(`useManagedIdentitySql` at `MMCA.ADC/infra/main.bicep:36` and `grantAvatarStorageRole` at `:133` did
not move), and four non-ADC citations are re-anchored with them: Store vault secrets
`MMCA.Store/infra/main.bicep:1288-1366`, Store SQL stages and repository variables
`MMCA.Store/.github/workflows/deploy.yml:1270-1288` and `:1164-1166`, and the sample CI steps
`MMCA.Common/.github/workflows/ci.yml:776-782`.

1. **Key Vault purge protection is a bootstrap step, not an open gap.** The 2026-09-07 and
   2026-10-06 revisions record that neither template enables purge protection. That stays literally
   true and cannot be otherwise: both templates declare the vault `existing`, so no template property
   could set it. The out-of-band bootstrap runbooks the templates point at now prescribe it: ADC
   creates the vault with `--enable-purge-protection true` (`MMCA.ADC/infra/DISASTER-RECOVERY.md:86`)
   and gives the update-and-verify pair for an existing vault (`:110-111`); Store gives the create
   flag and the update command for an existing vault, with no verify step
   (`MMCA.Store/infra/DISASTER-RECOVERY.md:114`, `:135`), and states it as mandatory, not optional
   (`:120-126`, SEC-Store-58). Whether a live vault actually has it set is not determinable from
   source. The MMCA.Common reference sample creates its own vault with no purge-protection property
   (`MMCA.Common/samples/deployment/main.bicep:69-78`).
2. **The reference sample's vault write is its own resource.** `MMCA.Common/samples/deployment/main.bicep:105`
   only composes the SQL connection string; the `kvSqlConn` secret at `:107-111` writes it into the
   vault. The Adoption-boundary sentence is corrected in place. The sample's CI gate is the
   `sample-deployment-validate` job (`MMCA.Common/.github/workflows/ci.yml:766`), whose two compile
   steps (`:776-782`) are gated on `needs.changes.outputs.code` at `:777` and `:781`; the workflow
   still triggers on `pull_request` only (`:14-15`).
3. **Anchors re-verified against current source:** shared identity `MMCA.ADC/infra/main.bicep:1497-1499`
   (comment `:1492-1496`, ACR config `:1502-1505`), identity attach `:1680`, `:1927`, `:2080`,
   `:2215`, `:2405`, `:2568`; vault `:1518-1520` (out-of-band note `:1510-1517`); vault secrets
   `:1566-1670` and Store `MMCA.Store/infra/main.bicep:1288-1366`; secret lists `:1700-1709`,
   `:1947-1951`, `:2099-2101`, `:2245-2250`; gateway secrets `:2424-2433` (`:2426`, `:2431`), UI
   `:2591`; `secretRef` uses `:1737`, `:1792`, `:1829-1830`, `:1833`, `:1835`, `:2334`, `:1838`,
   `:1842`, `:1848`, `:2033`, `:2332`, `:2484`, `:2491`, `:2650`; `AZURE_CLIENT_ID` and
   `KeyVault__Uri` `:1804`/`:1812`, `:2021-2022`, `:2165-2166`, `:2323-2324`, `:2477-2478`,
   `:2624`/`:2627`, unpinned-client-id comment `:2472-2476`; Redis `:1465`, broker strings
   `:231-234`, SQL base `:218-225` (auth segment `:218-220`, password form at `:220`); placeholders
   `:1632`, `:1639`, `:1649`, `:1654`, `:1659`, `:1664`, `:1669`, `hasSmtpPassword` `:1706`;
   Rationale Redis `:1701`, `:1948`, `:2100`, `:2246`, SMTP `:1706`, `:2250`, trusted caller
   `:2431`, `:2591`; Entra admin `:848-863` (resource at `:854`), `useManagedIdentitySql` `:36`;
   avatar grant `:1362`; App Insights `:270-273` (`:272`), Log Analytics `:1477-1490` (`listKeys()`
   at `:1486`). Pipeline `MMCA.ADC/.github/workflows/deploy.yml:1203-1234` (step at `:1202`),
   parameters file `:1262-1290`, RSA keys `:1294-1297`, repo variables `:1229-1231`, SQL stages
   `:1386-1404`; Store `MMCA.Store/.github/workflows/deploy.yml:1164-1166` and `:1270-1288`. Current
   locations for the 2026-09-07 revision: ADC Service Bus rules `MMCA.ADC/infra/main.bicep:1129`,
   `:1141`, `:1153`, `:1165` (stated at `:227-230`); Data Protection blob URI `:1802`, application
   name `:1803`, `dataProtectionKek` resource `:1553`, env var `:1857-1859` (Identity) and
   `:2641-2643` (UI); the parameters are unmoved since the 2026-10-06 revision:
   `storageAllowSharedKeyAccess` `:139`, `createDataProtectionKeyVaultKey` `:142`,
   `dataProtectionKeyVaultKeyUri` `:145`, `hasDataProtectionKek` `:166`. Current locations for the
   2026-09-10 revision: `MMCA.ADC/Source/Hosts/MMCA.ADC.Gateway/Program.cs:67`; ADC `gatewayApp`
   `MMCA.ADC/infra/main.bicep:2400`, `AZURE_CLIENT_ID` `:2477`, `KeyVault__Uri` `:2478`. The anchors inside the dated revisions above
   are left as recorded.

## Revision (2026-10-19)
Re-verified for the facts below. No decision changed: both apps still run on the shared existing identity,
the existing vault and `keyVaultUrl`-only secret lists, and the posture is the same in both repos.
Three statements were no longer true and are corrected in place:

1. **Stores vault holds fifteen secrets, not fourteen.** The fifteenth is the gRPC service-token
   signing key (`MMCA.Store/infra/main.bicep:1418-1421`); the secret block is now
   `MMCA.Store/infra/main.bicep:1367-1454`. ADC still writes nineteen (`MMCA.ADC/infra/main.bicep:1716-1820`).
2. **An HS256 secret exists, in Store only.** The service token is HS256 over a shared symmetric key by
   design (`MMCA.Common/Source/Presentation/MMCA.Common.Grpc/Authentication/ServiceTokenSettings.cs:13`),
   and Store delivers it to Identity and Sales like the RSA pair, through a `keyVaultUrl` reference
   (`MMCA.Store/infra/main.bicep:1538`, `:1854`; bound at `:1656`, `:1923`). User tokens are still RS256
   only. Whether ADC adopts service tokens is an ADR-004/ADR-012 question, not a secret-delivery one.
3. **One secret name carries `--`, deliberately.** `Grpc--ServiceToken--SigningKey`
   (`MMCA.Store/infra/main.bicep:1420`, comment `:1414-1417`) is named so the host-side vault provider maps
   it onto the same `Grpc:ServiceToken:SigningKey` key the platform reference binds.

Anchors re-pointed in place: shared identity `MMCA.ADC/infra/main.bicep:1647-1649` and
`MMCA.Store/infra/main.bicep:1219-1221`; vault `MMCA.ADC/infra/main.bicep:1668-1670` and
`MMCA.Store/infra/main.bicep:1340-1342`; secret blocks as above; Store host vault reads
`Identity.Service/Program.cs:51` and `Sales.Service/Program.cs:63`. The other `main.bicep` line anchors in
the Decision, Rationale and Trade-offs predate ADC #280/#281 and Store #212/#213 and were not re-verified in
this revision; the next `/update-adrs` pass owns them. The anchors inside the dated revisions above
are left as recorded.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: the shared existing identity, the existing
vault, the `keyVaultUrl`-only secret lists (no inline `value` anywhere), the host-side vault read on all
six ADC and all five Store deployables, the placeholder pattern (seven ADC and five Store `unused`
values) and the additive SQL staging all hold as written. Only line anchors moved, so the main.bicep
anchors the 2026-10-19 revision left unverified are now re-pointed in place.

1. **Anchors re-verified against current source:** ADC `Identity.Service/Program.cs:111` (the other
   ten host call sites are unmoved); identity attach `MMCA.ADC/infra/main.bicep:1832`, `:2085`,
   `:2238`, `:2373`, `:2563`, `:2726` and Store `MMCA.Store/infra/main.bicep:1515`, `:1697`, `:1821`,
   `:1973`, `:2102`; ACR config ADC `:1652-1655`, Store `:1224-1227`; secret lists ADC `:1850-1859`,
   `:2103-2107`, `:2255-2257`, `:2401-2406` and Store `:1533-1540`, `:1714-1716`, `:1851-1860`;
   gateway entries ADC `:2582`, `:2587`, Store `:1993`, `:1996`; UI entries ADC `:2747`, Store
   `:2120`; ADC `secretRef` uses `:1887`, `:1948`, `:1985-1986`, `:1989`, `:1991`, `:2490`, `:1994`,
   `:1998`, `:2004`, `:2189`, `:2488`, `:2640`, `:2647`, `:2806`; Store `secretRef` uses `:1569`,
   `:1602`, `:1650-1651`, `:1654`, `:1658`, `:1943`, `:2047`, `:2053`, `:2178`, Stripe `:1939-1940`;
   Store `keyVaultUriEnv` `:1490` and `azureClientIdEnv` `:1500`, used at `:1563-1564`, `:1745-1746`,
   `:1882-1883`, `:2029-2030`, `:2161-2162`; ADC `AZURE_CLIENT_ID` and `KeyVault__Uri` `:1960`/`:1968`,
   `:2177-2178`, `:2321-2322`, `:2479-2480`, `:2633-2634`, `:2780`/`:2783`, documented at
   `:1664-1667`; unpinned-client-id comments Store `:1495-1499` and ADC gateway `:2628-2632`; Redis
   `listKeys()` ADC `:1615`, Store `:1194`; Store broker strings `:163-165`, SQL base `:150-156`
   (auth segment `:150-152`, password form `:152`); ADC broker, SQL base and password form unmoved;
   placeholders ADC `:1782`, `:1789`, `:1799`, `:1804`, `:1809`, `:1814`, `:1819` and Store `:1426`,
   `:1431`, `:1436`, `:1444`, `:1453`; `hasSmtpPassword` entries ADC `:1856`, Store `:1860`;
   out-of-band notes ADC `:1660-1663`, Store `:1336-1339`; Contributor reason ADC `:1644-1645`, Store
   `:1216-1217`; identity comment ADC `:1642-1646`, Store `:1214-1218`; avatar grant resource
   `:1512`; Entra admin ADC `:996-1011`, Store `:887-902`; Store App Insights `:201-204` (`:203`);
   managed environments ADC `:1627-1640` (`listKeys()` at `:1636`), Store `:1199-1212` (`:1208`);
   Rationale Redis ADC `:1851`, `:2104`, `:2256`, `:2402` and Store `:1534`, `:1715`, `:1852`, SMTP ADC
   `:1856`, `:2406` and Store `:1540`, `:1860`, trusted caller ADC `:2587`, `:2747` and Store `:1996`,
   `:2120`. Pipeline `MMCA.ADC/.github/workflows/deploy.yml:1218-1249` (step at `:1217`), parameters
   file `:1277-1305`, RSA keys `:1309-1312`, repository variables `:1244-1246`, SQL stages
   `:1401-1419`; Store `MMCA.Store/.github/workflows/deploy.yml:1182-1184` and `:1299-1317`. Sample CI
   job `MMCA.Common/.github/workflows/ci.yml:707`, compile steps `:717-723` gated at `:718` and
   `:722`, still `pull_request` only (`:14-15`). The anchors inside the dated revisions above are left
   as recorded.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves the host-side Key Vault configuration source
out of MMCA.Common.Aspire into the `MMCA.Common.Azure` adapter. The secret model (platform-resolved
references, managed identity, one vault per deployment) is unchanged, and so are the keys.

1. **The call is renamed and moved.** `AddCommonKeyVaultConfiguration()` is now
   `AddAzureKeyVaultConfiguration()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureKeyVaultConfigurationExtensions.cs:23`, `:80`),
   with the same `KeyVault:Uri` gate (`:86`-`:94`), the same `KeyVault:ReloadIntervalMinutes` knob
   (`:102`-`:113`) and the same `DefaultAzureCredential` source (`:115`).
2. **A lost call fails startup.** `KeyVault:Uri` set without the call fails `ValidateOnStart`, naming
   it (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:23`, `:31`;
   the call's marker at `AzureKeyVaultConfigurationExtensions.cs:84`).
3. **No other cloud ships a configuration source.** `MMCA.Common.Aws` registers storage and a broker
   transport only (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:44`,
   `:79`).
4. **Corrected in place:** the Decision bullet that named `AddCommonKeyVaultConfiguration` and its
   `MMCA.Common.Aspire/Configuration/KeyVaultConfigurationExtensions.cs` anchors, and the two
   Trade-offs anchors into the same file, now point at the adapter. The consumer `Program.cs` call
   sites listed in the Decision name the call each consumer made when last verified; a consumer on
   v1.255.0 or later makes the renamed call. The anchors inside the 2026-09-10 revision are left as
   recorded.

## Revision (2026-10-25)
MMCA.Common v1.257.0 adds two more vault-as-configuration sources, one in the AWS adapter and one in
the new Google Cloud adapter (`MMCA.Common/CHANGELOG.md:7`, `:12`, `:18`). The Azure secret model this
record decides for ADC and Store is unchanged, and the Decision gains one bullet for the two sources.

1. **AWS Secrets Manager.** `AddAwsSecretsManagerConfiguration()`, gated on `SecretsManager:NamePrefix`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs:82`, `:85`,
   `:91`-`:94`). The AWS SDK v4 client is async only, so the provider's synchronous first load carries
   the one VSTHRD002 pragma
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Secrets/AwsSecretsManagerConfigurationProvider.cs:78`-`:80`);
   timed reloads never block (`:96`-`:110`) and a failed one keeps the values already loaded
   (`:124`-`:129`).
2. **Google Secret Manager.** `AddGoogleSecretManagerConfiguration()`, gated on
   `GoogleSecretManager:ProjectId` + `NamePrefix`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs:82`,
   `:92`-`:95`), over the synchronous `SecretManagerServiceClient` (`:119`;
   `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Secrets/GoogleSecretManagerConfigurationProvider.cs:24`-`:25`).
   The service's name filter is a substring match, so each listed id is re-checked ordinally as a
   prefix (`:17`-`:19`, `:164`).
3. **Same naming rule, both prefixes on the tripwire.** `--` maps to `:` in both providers
   (`AwsSecretsManagerConfigurationProvider.cs:32`, `:68`; `GoogleSecretManagerConfigurationProvider.cs:35`,
   `:81`). The tripwire checks `SecretsManager:NamePrefix` and `GoogleSecretManager:NamePrefix`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:29`, `:40`);
   for Google it checks the prefix rather than the project id, because the prefix is what declares that
   the host reads its settings from Secret Manager (`:34`-`:39`).
4. **SQL Server on RDS and Cloud SQL has no IAM sign-in.** Neither offers IAM database authentication for
   SQL Server (`MMCA.Common/CHANGELOG.md:15`, `:21`). On RDS the password connection string is held in
   Secrets Manager and loaded through `AddAwsSecretsManagerConfiguration()` (`:15`); on Cloud SQL it is
   either a password connection string from Secret Manager or, on SQL Server 2022 and later, Microsoft
   Entra ID through MMCA.Common.Azure's SqlClient extension
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:80-83`).
5. **Superseded:** the Revision (2026-10-24) item 3, "No other cloud ships a configuration source",
   which was true of v1.256.0 and no longer is. The anchors inside earlier revisions are left as
   recorded.

## Revision (2026-10-26)
Re-verified against current source. The secret model, the identity and vault posture, the staged SQL
half and the three cloud configuration sources are unchanged; the ADC and Store templates and deploy
workflows grew, MMCA.Common's `ci.yml` grew and its CHANGELOG gained four releases above v1.257.0,
and the line anchors in the live sections moved with them. The reference sample
(`MMCA.Common/samples/deployment/main.bicep`) has not changed since v1.255.0 (#596); its anchors were
already stale before this revision and are corrected here.

1. **Every deployable host makes the renamed call.** All eleven deployable ADC and Store hosts call
   `AddAzureKeyVaultConfiguration()`: Store `Identity.Service/Program.cs:52`, `Catalog.Service:47`,
   `Sales.Service:64`, `Gateway:64`, `UI.Web:45`; ADC `Identity.Service:112`, `Conference.Service:115`,
   `Engagement.Service:96`, `Notification.Service:99`, `Gateway:68`, `UI.Web:62`. The Revision
   (2026-10-24) item 4 caveat that the Decision's call sites name the call "each consumer made when
   last verified" no longer applies: the Decision's list is the current call in every host.
2. Anchors re-verified against current source:
   - ADC `main.bicep`: identity `:1683-1685` (comment and Contributor reason `:1678-1682`,
     `:1680-1681`), ACR `:1688-1691`, out-of-band note `:1696-1699`, `KeyVault__Uri` note
     `:1700-1703`, vault `:1704-1706`, nineteen secrets `:1752-1856` (placeholders `:1818`, `:1825`,
     `:1835`, `:1840`, `:1845`, `:1850`, `:1855`), identity attach `:1867`, `:2120`, `:2273`,
     `:2408`, `:2598`, `:2761`, secret lists `:1886-1895`, `:2139-2143`, `:2291-2293`, `:2437-2442`,
     Gateway `:2618`, `:2623`, UI `:2783`, `hasSmtpPassword` reference `:1892`; `secretRef` SQL
     `:1923`, broker `:1984`, RSA `:2021-2022` and JWKS `:2025`, SMTP `:2027`, `:2526`, OAuth
     `:2030`, `:2034`, `:2040`, Anthropic `:2225`, native push `:2524`, synthetic traffic `:2676`,
     trusted caller `:2683`, `:2842`; env pairs `:1996`/`:2004`, `:2213-2214`, `:2357-2358`,
     `:2515-2516`, `:2669-2670`, `:2816`/`:2819`; unpinned client id `:2664-2668`; Redis `:1651`;
     managed environment `:1663-1676` (shared key `:1672`); App Insights `:271-274` (`:273`); Entra
     admin `:1030-1045`; avatar grant `:1548`. No ADC secret name carries `--`. Unchanged: `:36`,
     `:133`, `:218-225`, `:231-234`.
   - Store `main.bicep`: identity `:1223-1225` (comment `:1218-1222`, Contributor `:1220-1221`), ACR
     `:1228-1231`, out-of-band note `:1340-1343`, vault `:1344-1346`, fifteen secrets `:1371-1458`
     (gRPC key `:1422-1426`, rationale `:1418-1421`, name `:1424`; placeholders `:1430`, `:1435`,
     `:1440`, `:1448`, `:1457`), `keyVaultUriEnv` `:1496`, `azureClientIdEnv` `:1506`, unpinned
     client id `:1501-1505`, attach `:1520`, `:1702`, `:1826`, `:1978`, `:2107`, lists `:1539-1546`,
     `:1720-1722`, `:1857-1866`, Gateway `:1999`, `:2002`, UI `:2126`; `secretRef` SQL `:1575`,
     broker `:1608`, RSA `:1656-1657` and `:1660`, gRPC `:1662`, `:1929`, SMTP `:1664`, `:1949`,
     Stripe `:1945-1946`, synthetic traffic `:2053`, trusted caller `:2059`, `:2184`; Redis `:1198`;
     managed environment `:1203-1216` (shared key `:1212`); App Insights `:202-205` (`:204`); Entra
     admin `:891-906`. Unchanged: `:26`, `:150-156`, `:163-165`.
   - `MMCA.ADC/.github/workflows/deploy.yml`: env map `:1219-1250`, parameters file `:1277-1306`, RSA
     keys `:1310-1313`, repository variables `:1245-1247`, SQL stages `:1402-1420`.
     `MMCA.Store/.github/workflows/deploy.yml`: repository variables `:1183-1185`, SQL stages
     `:1300-1318`.
   - `MMCA.Common/samples/deployment/main.bicep`: vault `:70-79`, connection string `:106`, vault write
     `:108-112`, identity `:139-141` and ACR pull `:148`, secret entry `:153`, `secretRef` `:165`.
     `MMCA.Common/.github/workflows/ci.yml`: compile steps `:770-776`, gated at `:771`, `:775`.
   - `MMCA.Common/CHANGELOG.md:77`: the RDS SQL Server password-in-Secrets-Manager note, now in the
     v1.257.0 block at `:69`.
   The anchors inside earlier revisions are left as recorded.

## Revision (2026-10-28)
Re-verified against current source. The secret model, the identity and vault posture, the staged SQL
half, the three cloud configuration sources and every count (nineteen ADC secrets, fifteen Store
secrets, seven and five `unused` placeholders, one `--` secret, eleven hosts making the call) are
unchanged. ADC's `main.bicep` lost three lines above the identity block and Store's gained one, three
host `Program.cs` files moved by a line, and MMCA.Common's `ci.yml` and CHANGELOG grew, so the line
anchors in the live sections moved with them.

1. Anchors re-verified against current source:
   - Host `Program.cs` calls to `AddAzureKeyVaultConfiguration()`: Store `Gateway:67`
     (`MMCA.Store/Source/Hosts/MMCA.Store.Gateway/Program.cs:67`), Store `UI.Web:46`
     (`MMCA.Store/Source/Hosts/UI/MMCA.Store.UI.Web/Program.cs:46`), ADC `UI.Web:63`
     (`MMCA.ADC/Source/Hosts/UI/MMCA.ADC.UI.Web/Program.cs:63`); the other eight call sites are
     unchanged.
   - ADC `main.bicep` (uniform -3): identity `:1680-1682` (comment `:1675-1679`, Contributor reason
     `:1677-1678`), ACR `:1685-1688`, out-of-band note `:1693-1696`, `KeyVault__Uri` note
     `:1697-1700`, vault `:1701-1703`, nineteen secrets `:1749-1853` (placeholders `:1815`, `:1822`,
     `:1832`, `:1837`, `:1842`, `:1847`, `:1852`), attach `:1864`, `:2117`, `:2270`, `:2405`,
     `:2595`, `:2758`, secret lists `:1883-1892`, `:2136-2140`, `:2288-2290`, `:2434-2439`, Gateway
     `:2615`, `:2620`, UI `:2780`, `hasSmtpPassword` reference `:1889`; `secretRef` SQL `:1920`,
     broker `:1981`, RSA `:2018-2019` and JWKS `:2022`, SMTP `:2024`, `:2523`, OAuth `:2027`,
     `:2031`, `:2037`, Anthropic `:2222`, native push `:2521`, synthetic traffic `:2673`, trusted
     caller `:2680`, `:2839`; env pairs `:1993`/`:2001`, `:2210-2211`, `:2354-2355`, `:2512-2513`,
     `:2666-2667`, `:2813`/`:2816`; unpinned client id `:2661-2665`; Redis `:1648`; managed
     environment `:1660-1673` (shared key `:1669`); Rationale Redis `:1884`, `:2137`, `:2289`,
     `:2435`, SMTP `:1889`, `:2439`, trusted caller `:2620`, `:2780`. Unchanged: `:36`, `:133`,
     `:218-225`, `:231-234`, `:271-274` (`:273`), Entra admin `:1030-1045`, avatar grant `:1548`.
   - Store `main.bicep` (uniform +1): identity `:1224-1226` (comment `:1219-1223`, Contributor
     `:1221-1222`), ACR `:1229-1232`, out-of-band note `:1341-1344`, vault `:1345-1347`, fifteen
     secrets `:1372-1459` (gRPC key `:1423-1427`, rationale `:1419-1422`, name `:1425`; placeholders
     `:1431`, `:1436`, `:1441`, `:1449`, `:1458`), `keyVaultUriEnv` `:1497`, `azureClientIdEnv`
     `:1507`, used at `:1570-1571`, `:1752-1753`, `:1889-1890`, `:2036-2037`, `:2168-2169`,
     unpinned client id `:1502-1506`, attach `:1521`, `:1703`, `:1827`, `:1979`, `:2108`, lists
     `:1540-1547`, `:1721-1723`, `:1858-1867` (gRPC `:1545`, `:1861`), Gateway `:2000`, `:2003`, UI
     `:2127`; `secretRef` SQL `:1576`, broker `:1609`, RSA `:1657-1658` and `:1661`, gRPC `:1663`,
     `:1930`, SMTP `:1665`, `:1950`, Stripe `:1946-1947`, synthetic traffic `:2054`, trusted caller
     `:2060`, `:2185`; `hasSmtpPassword` `:1867`; Redis `:1199`; managed environment `:1204-1217`
     (shared key `:1213`); Rationale Redis `:1541`, `:1722`, `:1859`, SMTP `:1547`, `:1867`, trusted
     caller `:2003`, `:2127`. Unchanged: `:26`, `:150-156`, `:163-165`, `:202-205` (`:204`), Entra
     admin `:891-906`.
   - `MMCA.Common/.github/workflows/ci.yml`: job `sample-deployment-validate` `:792`, compile steps
     `:802-808`, gated at `:803`, `:807`, still pull-request only.
   - `MMCA.Common/CHANGELOG.md:120`: the RDS SQL Server password-in-Secrets-Manager note, in the
     v1.257.0 block at `:112`.
   The anchors inside earlier revisions are left as recorded.

## Revision (2026-11-23)
Re-verified against current source. Unchanged: the `existing` vault, the `keyVaultUrl`-only secret
lists, the host-side vault read on all eleven deployables under the default parameters, the
three cloud configuration sources and the additive `useManagedIdentitySql` stage. What moved: ADC now
provisions the gRPC service-token key, both templates gain opt-in per-app identities and an opt-in
Entra-only SQL stage, and the Key Vault extension now lives in its own package.

1. **ADC holds twenty vault secrets, and the HS256 key exists in both repos.**
   `Grpc--ServiceToken--SigningKey` is written in ADC as in Store (`MMCA.ADC/infra/main.bicep:2080-2084`,
   rationale `:2075-2079`; `MMCA.Store/infra/main.bicep:1731-1735`) and delivered to Identity,
   Engagement and Notification (`MMCA.ADC/infra/main.bicep:2161`, `:2583`, `:2742`; bound at `:2305`,
   `:2646`, `:2813`). Each repo now has exactly one `--` name. Store's count of fifteen is unchanged
   (`MMCA.Store/infra/main.bicep:1680-1767`).
2. **Per-app identities are an opt-in in both templates.** `usePerAppIdentities` defaults to `false`
   (`MMCA.ADC/infra/main.bicep:38-39`, `MMCA.Store/infra/main.bicep:29`). Under the default every
   per-app symbol resolves to the shared identity (`MMCA.ADC/infra/main.bicep:1876-1903`,
   `MMCA.Store/infra/main.bicep:1515-1527`), so the shared-identity statements hold by default. With
   the flag on, each identity holds Key Vault Secrets User on its own secrets only, granted by
   `scripts/security/bootstrap-identities.ps1`, and `KeyVault__Uri` is set empty so the host-side vault
   read is off (`MMCA.ADC/infra/main.bicep:2278`, `:2503`, `:2659`, `:2823`, `:2977`, `:3126`;
   `MMCA.Store/infra/main.bicep:1805-1814`). The Decision, the vault-wide-read trade-off and the
   Adoption boundary are corrected in place.
3. **Entra-only SQL sign-in is a separate opt-in stage.** `sqlEntraOnlyAuthentication` defaults to
   `false` (`MMCA.ADC/infra/main.bicep:41-42`, `MMCA.Store/infra/main.bicep:32`). ADC applies it only
   with managed-identity SQL and an Entra admin (`:1145`, `:1193-1201`), and setting it back to
   `false` does not turn it off (`:41`); Store writes the flag's value whenever an Entra admin is
   supplied, so it is reversible (`MMCA.Store/infra/main.bicep:1097-1111`). Both pipelines expose the
   per-app-identity and Entra-only switches (`MMCA.ADC/.github/workflows/deploy.yml:1660-1664`,
   `:1862-1876`; `MMCA.Store/.github/workflows/deploy.yml:1404-1412`, `:1564-1578`). The Rationale's
   "rollback is the same one parameter" is narrowed to the `useManagedIdentitySql` flip.
4. **The Key Vault extension moved to MMCA.Common.Azure.Startup.**
   `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs`,
   type-forwarded by MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/PublicAPI.Shipped.txt:5-7`).
   The call and its keys are unchanged.
5. **Redis and Service Bus identity sign-in are opt-in.** With `useEntraRedis` the Redis string carries
   no key (`MMCA.ADC/infra/main.bicep:44-45`, `:1838-1840`; `MMCA.Store/infra/main.bicep:35`,
   `:1419`); in ADC, `useEntraServiceBus` with local auth off leaves the broker strings `unused`
   (`MMCA.ADC/infra/main.bicep:50-54`, `:260-263`). Store's broker strings stay unconditional
   `listKeys()` (`MMCA.Store/infra/main.bicep:206-208`).
6. **The shared-secret Rationale counts five in ADC and four in Store**, adding the gRPC key in both
   and ADC's notification-hub string (`MMCA.ADC/infra/main.bicep:2163`).
7. **The reference sample's connection string uses managed-identity authentication with no password**
   (`MMCA.Common/samples/deployment/main.bicep:126`).
8. Anchors re-verified against current source:
   - ADC `main.bicep`: shared identity `:1872-1874` (comment `:1867-1871`), vault `:1964`, secrets
     `:2012-2126`, identity attach `:2137`, `:2408`, `:2562`, `:2710`, `:2905`, `:3068`, secret lists
     `:2154`, `:2425`, `:2579`, `:2737`, `:2923`, `:3089`, SQL auth segment `:244-245` (base
     `:244-251`), Entra admin `:1171-1186`, avatar grant `:155` (resource `:1722`), Log Analytics
     shared key `:1861`. Unchanged: `useManagedIdentitySql` `:36`.
   - Store `main.bicep`: shared identity `:1489-1491` (comment `:1484-1488`), vault `:1653`, secrets
     `:1680-1767`, gRPC key `:1731-1735` (name `:1733`), identity attach `:1835`, `:2034`, `:2158`,
     `:2329`, `:2458`, secret lists `:1852`, `:2051`, `:2187`, `:2348`, `:2476`, `keyVaultUriEnv`
     `:1811-1814`, `azureClientIdEnv` `:1821`, Entra admin `:1082-1095`, SQL auth segment
     `:180-182` (base `:183`, per-database strings `:188-199`), unpinned-client-id comment
     `:1816-1820`, Log Analytics shared key `:1478`, Identity SQL `secretRef` `:1890`.
     Unchanged: `:26`.
   - ADC additions: Entra-only `:1145`, `:1158`, `:1188-1201`, `:41`; Identity SQL `secretRef`
     `:2196`; Identity `AZURE_CLIENT_ID` `:2270`. `deploy.yml` SQL stages ADC `:1840-1876`
     (variables `:1658-1664`), Store `:1533-1582` (variables `:1402-1412`).
   - Host callbacks: all nine non-Gateway hosts use `ConfigureConfigurationSources` (ADC Conference
     as a block lambda at `Program.cs:91-97`).
   - Host `Program.cs` calls: Store `Identity.Service:48`, `Catalog.Service:42`, `Sales.Service:63`,
     `Gateway:67`, `UI.Web:39`; ADC `Identity.Service:94`, `Conference.Service:97`,
     `Engagement.Service:70`, `Notification.Service:70`, `Gateway:75`, `UI.Web:39`.
   - `AzureKeyVaultConfigurationExtensions.cs` (moved file): class `:23`, method `:80-120`, gate
     `:89-92` (comment `:84-88`), `--` naming `:45-48`, synchronous read `:66-68`, reload doc
     `:39-41`, reload parse `:100-111`, tripwire marker `:115`, `AddAzureKeyVault` `:117`.
   - `HostIntegrationTripwire.cs`: `:29`, `:40`, checks `:107`, `:117`;
     `GcpServiceCollectionExtensions.cs:81-84`; `MMCA.Common/CHANGELOG.md:1057`.
   - `MMCA.Common/samples/deployment/main.bicep`: identity `:62`, vault `:80`, connection string `:126`,
     vault write `:128`, attach `:170-172`, ACR `:179`, secret entry `:184`, `secretRef` `:196`;
     `MMCA.Common/.github/workflows/ci.yml`: job `:995`, bicep build `:1011`.
   Not re-verified in this revision, so left as written: the `secretRef` line anchors for broker,
   RSA, SMTP, OAuth, Anthropic, native push and synthetic traffic, the other ADC `AZURE_CLIENT_ID`
   lines, the placeholder lines and counts, the out-of-band and Contributor notes, the App Insights
   lines, and the ADC `deploy.yml` env map, parameters file and RSA lines. The anchors inside earlier revisions are
   left as recorded.

## Revision (2026-12-06)
Re-verified against current source. Unchanged: the shared `existing` identity with opt-in per-app
identities, the `existing` vault, the `keyVaultUrl`-only secret lists, the host-side vault read on
all eleven deployables, the three cloud configuration sources, the additive `useManagedIdentitySql`
stage and the opt-in Entra-only stage. What moved: both templates provision one more vault secret,
the previous RSA public key, and the ADC and Store templates and deploy workflows grew, so the line
anchors in the live sections moved with them.

1. **The previous RSA public key is a vault secret in both repos.** During a JWKS signing-key
   rotation the outgoing key's public half stays published and accepted. Both templates write it as
   `rsa-previous-public-key-pem`, `unused` when `rsaPreviousPublicKeyPem` is empty
   (`MMCA.ADC/infra/main.bicep:66`, `:201`, secret `:2529-2533`; `MMCA.Store/infra/main.bicep:74`,
   `:164`, secret `:2110-2114`). Identity references it only while the parameter is set
   (`MMCA.ADC/infra/main.bicep:2627`, `MMCA.Store/infra/main.bicep:2353`) and binds it as
   `Jwks__AdditionalKeys__0__RsaPublicKeyPem` (`MMCA.ADC/infra/main.bicep:2798`,
   `MMCA.Store/infra/main.bicep:2492`). The Decision's vault and `secretRef` bullets are corrected
   in place.
2. **Counts re-measured.** ADC writes twenty-one vault secrets (`MMCA.ADC/infra/main.bicep:2462-2584`)
   and Store sixteen (`MMCA.Store/infra/main.bicep:2059-2155`). Eight ADC values and six Store values
   are `unused` placeholders when their parameter is empty, now inline in the secret resources
   (`MMCA.ADC/infra/main.bicep:2532`, `:2547`, `:2554`, `:2564`, `:2569`, `:2574`, `:2579`, `:2584`;
   `MMCA.Store/infra/main.bicep:2113`, `:2127`, `:2132`, `:2137`, `:2145`, `:2154`). The four ADC
   broker strings written `unused` (`MMCA.ADC/infra/main.bicep:280-283`) are gated on Service Bus
   local auth being off, not on an empty parameter, and stay under the composite-strings bullet.
3. **Where the 2026-12-02 Status sentence's citations now sit.** The v1.329.0 type-forward removal is
   `MMCA.Common/CHANGELOG.md:255` (section `:251`) and `MMCA.Common/UPGRADING.md:130` (section
   `:128`); MMCA.Common.Azure still references MMCA.Common.Azure.Startup
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`). The Status sentence
   is left as written.
4. Anchors re-verified against current source:
   - ADC `main.bicep`: parameters `useManagedIdentitySql` `:36` (description `:35`),
     `usePerAppIdentities` `:38-39`, `sqlEntraOnlyAuthentication` `:41-42`; `hasSmtpPassword` `:205`;
     broker strings `:280-283` (gate `:279`); SQL segments `:264-267` (password form `:264`),
     per-service strings `:268-271`; `sqlEntraOnlyEffective` `:1371`, password omitted `:1384`,
     Entra admin `:1397-1412`, Entra-only `:1414-1428` (CLI note `:1418`); ACR comment `:2223-2227`,
     shared identity `:2228-2230`, per-app note `:2232-2240`, per-app symbols `:2241-2259`; vault
     `:2320-2322`; secret resources `:2462-2585`; notification-hub conditional `:2505`; gRPC key
     resource `:2539-2543` (name `:2541`, rationale `:2534-2538`); secret lists Identity `:2613`,
     Conference `:2913`, Engagement `:3076`, Notification `:3248`, Gateway entries `:3441`, `:3446`,
     UI entry `:3606`; gRPC `keyVaultUrl` entries `:2620`, `:3080`, `:3253`, bound `:2777`, `:3149`,
     `:3329`; `secretRef` SQL `:2656`, broker `:2725`, native push `:2785`, `:3347`, SMTP `:2787`,
     `:3349`, OAuth `:2803`, `:2807`, `:2813`, Anthropic `:3011`, synthetic traffic `:3499`, trusted
     caller `:3506`, `:3665`; identity attach `:2596`, `:2896`, `:3059`,
     `:3221`, `:3421`, `:3584`; Identity RSA `secretRef` `:2769-2770`, JWKS `:2773`;
     `AZURE_CLIENT_ID` example `:2741`; `KeyVault__Uri` `:2749`, `:3000`, `:3166`, `:3339`, `:3493`,
     `:3642`.
   - Store `main.bicep`: `hasSmtpPassword` `:169`; SQL auth segment `:194-196` (password `:196`),
     base `:197`, `perAppSql` `:202`, per-database strings `:205-213`, broker strings `:220-222`; gRPC
     key resource `:2119-2123` (name `:2121`, rationale `:2115-2118`); secret lists Identity `:2343`,
     Catalog `:2570`, Sales `:2716`, Gateway entries `:2883`, `:2886`, UI entry `:3010`; gRPC
     `keyVaultUrl` entries `:2350`, `:2721`, bound `:2479`, `:2795`; `secretRef` SQL `:2382`, broker
     `:2420`, SMTP `:2481`, `:2815`, Stripe `:2811-2812`, synthetic traffic `:2937`, trusted caller
     `:2943`, `:3066`; Entra admin `:1329-1344`, Entra-only `:1346-1361`
     (value `:1358`); ACR comment `:1870-1874`, shared identity `:1875-1877`, per-app note
     `:1879-1884`, per-app identities `:1885-1899`, id and client-id variables `:1904-1913`; vault
     `:2029-2031`; per-app-empty comment `:2291-2296`, `keyVaultUriEnv` `:2297-2300`,
     `AZURE_CLIENT_ID` comment `:2302-2306`, `azureClientIdEnv` `:2307-2310` (per-app `union` at
     `:2377`, `:2603`, `:2750`, `:2920`, `:3051`); identity attach `:2326`, `:2553`, `:2687`,
     `:2862`, `:2991`; Identity RSA `secretRef` `:2473-2474`, JWKS `:2477`.
   - Host `Program.cs` calls to `AddAzureKeyVaultConfiguration()`: Store `Identity.Service:49`,
     `Catalog.Service:43`, `Sales.Service:64`, `Gateway:67`, `UI.Web:39`; ADC `Identity.Service:88`,
     `Conference.Service:103` (block lambda `:97-103`), `Engagement.Service:71`,
     `Notification.Service:70`, `Gateway:75`, `UI.Web:40`.
   - `MMCA.ADC/.github/workflows/deploy.yml`: parameters step `:1786`, env map `:1787-1842`
     (secrets `:1788-1815`, RSA key `:1790`, SMTP `:1813`), repository variables `:1818-1824`,
     parameters file `:1897-1926`, RSA keys appended `:1930-1941`, SQL, per-app and Entra-only stages
     `:2034-2070`. `MMCA.Store/.github/workflows/deploy.yml`: repository variables `:1587-1597`,
     stages `:1746-1796`, Entra-only guard `:1789-1792`.
   - AWS `AwsSecretsManagerConfigurationExtensions.cs`: method `:83`, read `:86`, no-op `:92`,
     marker `:126`; Google `GoogleSecretManagerConfigurationExtensions.cs`: method `:83`, reads
     `:86-87`, no-op `:93`, marker `:117`; `HostIntegrationTripwire.cs` `:29`, `:40`, `:107`, `:117`
     unchanged; the RDS SQL Server password note `MMCA.Common/CHANGELOG.md:1669`.
   - `MMCA.Common/samples/deployment/main.bicep`: identity `:64`, vault `:98` (RBAC `:105`),
     connection string `:170`, vault write `:172`, attach `:256-258`, ACR `:265`, secret entry
     `:270`, `secretRef` `:282`. `MMCA.Common/.github/workflows/ci.yml`: job `:1040`, bicep builds
     `:1052` and `:1056` gated at `:1051` and `:1055`, still `pull_request` only (`:15`).
   Not re-verified in this revision, so left as written: the Rationale section's shared-reference
   anchors, the Redis, App Insights, Log Analytics, out-of-band and Contributor notes, and the
   avatar-grant lines. The anchors inside earlier revisions are left as recorded.

## Revision (2026-12-08)
Re-verified against current source. Unchanged: the shared `existing` identity with opt-in per-app
identities, the `existing` vault, the twenty-one ADC and sixteen Store vault secrets, the
`keyVaultUrl`-only secret lists, the `unused` placeholders, the host-side vault read emptied under
`usePerAppIdentities`, the three cloud configuration sources, the composite strings, the two
telemetry literals and the staged SQL migration. What moved: the ADC avatar-grant sentence no longer
matches the template, and the ADC `main.bicep` and `deploy.yml`, MMCA.Common's `ci.yml`, CHANGELOG,
UPGRADING and cloud providers, and the reference sample shifted, so the live anchors moved with them.

1. **ADR-045's avatar-storage grant is not in the ADC template at all.** The Decision used to say it
   sat behind a default-false flag; the template has no such parameter and no role-assignment
   resource. It states that the Storage Blob Data Contributor grant is not declared there, because
   the deploy identity lacks role-assignment-write, and that `scripts/security/bootstrap-identities.ps1`
   creates it per identity and per container (`MMCA.ADC/infra/main.bicep:2085-2090`; the script scopes
   the grant to the container at `MMCA.ADC/scripts/security/bootstrap-identities.ps1:259`). The
   Conference app's comment at `MMCA.ADC/infra/main.bicep:3022-3023` still calls it account-scoped and
   is out of step with the script. The Decision's out-of-band bullet is corrected in place.
2. **The Rationale's shared-reference anchors are re-verified.** The counts hold (five shared ADC
   secrets, four Store). Redis is referenced at `MMCA.ADC/infra/main.bicep:2635`, `:2935`, `:3097`,
   `:3270` and `MMCA.Store/infra/main.bicep:2346`, `:2572`, `:2719`; SMTP at
   `MMCA.ADC/infra/main.bicep:2642`, `:3275`; the trusted-caller key at `:3465` and `:3625`
   (`MMCA.Store/infra/main.bicep:2886`, `:3010`); the gRPC key at `MMCA.ADC/infra/main.bicep:2639`,
   `:3099`, `:3272` (`MMCA.Store/infra/main.bicep:2350`, `:2721`); the notification-hub string at
   `MMCA.ADC/infra/main.bicep:2641`, `:3274`. The Store SMTP
   citations now point at the `smtp-password` entries themselves (`MMCA.Store/infra/main.bicep:2352`,
   `:2727`), not the list openers.
3. **Where the 2026-12-02 Status sentence's citations now sit.** The v1.329.0 type-forward removal
   is `MMCA.Common/CHANGELOG.md:324` (section `:320`) and `MMCA.Common/UPGRADING.md:209` (section
   `:207`, table row `:213`). The Status sentence and the Revision (2026-12-06) item 3 are left as
   written.
4. Anchors re-verified against current source:
   - ADC `main.bicep`: `hasPreviousRsaKey` `:207`, `hasSmtpPassword` `:211`; SQL password segment
     `:271`, managed-identity prefix `:272`, per-service strings `:275-278`; Service Bus gate
     `serviceBusLocalAuthOff` `:286`, broker strings `:287-290`; `appInsightsConnectionStringEnv`
     `:327-330` (`properties.ConnectionString` `:329`); `sqlEntraOnlyEffective` `:1378`, password
     omitted `:1391`, Entra admin `:1404-1419`, Entra-only `:1421-1435` (CLI note `:1425`); avatar
     grant note `:2085-2090`; Redis string `:2201-2203`; managed environment `:2215-2226`
     (`sharedKey` `:2224`); ACR comment `:2242-2246` (Contributor reason `:2244-2245`), shared
     identity `:2247-2249`, per-app note `:2251-2259`, per-app symbols `:2260-2278`; vault notes
     `:2331-2334`, vault `:2339-2341`; secret resources `:2481-2604`, notification-hub conditional
     `:2524`, previous RSA key `:2548-2552`, gRPC key `:2558-2562` (name `:2560`, rationale
     `:2553-2557`); `unused` values `:2551`, `:2566`, `:2573`, `:2583`, `:2588`, `:2593`, `:2598`,
     `:2603`; identity attach `:2615`, `:2915`, `:3078`, `:3240`, `:3440`, `:3603`; secret lists
     Identity `:2632`, Conference `:2932`, Engagement `:3095`, Notification `:3267`, Gateway entries
     `:3460`, `:3465`, UI entry `:3625`; previous-key reference `:2646`; gRPC `keyVaultUrl` entries
     `:2639`, `:3099`, `:3272`, bound `:2796`, `:3168`, `:3348`; `secretRef` SQL `:2675`, broker
     `:2744`, RSA `:2788-2789`, JWKS `:2792`, `Jwks__AdditionalKeys__0__RsaPublicKeyPem` `:2817`,
     native push `:2804`, `:3366`, SMTP `:2806`, `:3368`, OAuth `:2822`, `:2826`, `:2832`, Anthropic
     `:3030`, synthetic traffic `:3518`, trusted caller `:3525`, `:3684`; `AZURE_CLIENT_ID` example
     `:2760`; `KeyVault__Uri` `:2768`, `:3019`, `:3185`, `:3358`, `:3512`, `:3661`.
   - Store `main.bicep`: `appInsightsConnectionStringEnv` `:259-262` (`:261`); Redis string
     `:1805`; managed environment `:1855-1867` (`sharedKey` `:1864`); Contributor reason
     `:1872-1873`; vault notes `:2025-2028`.
   - `MMCA.ADC/.github/workflows/deploy.yml`: parameters step `:1803`, env map `:1804-1863`
     (secrets `:1805-1832`, RSA key `:1807`), repository variables `:1835-1841`, parameters file
     `:1918-1947`, RSA keys appended `:1949-1954`, previous public key `:1956-1962`, SQL, per-app and
     Entra-only stages `:2055-2091`.
   - AWS `AwsSecretsManagerConfigurationProvider.cs`: `BatchSize` `:33`, chunking `:148`,
     `BatchGetSecretValueAsync` `:190`, failing-secret throw `:196`, VSTHRD002 pragma `:88-90`, `--`
     mapping `:35`, `:78`; Google `GoogleSecretManagerConfigurationProvider.cs`: synchronous-methods
     comment `:26-27`, list call `:173`, enabled-version check `:214`, `AccessSecretVersion` `:221`,
     `--` mapping `:38`, `:91`; `GcpServiceCollectionExtensions.cs` SQL Server note `:89-92`; the
     RDS SQL Server password note `MMCA.Common/CHANGELOG.md:1738`.
   - `MMCA.Common/samples/deployment/main.bicep`: identity `:66`, vault `:100` (RBAC `:107`),
     connection string `:172`, vault write `:174`, attach `:258-260`, ACR `:267`, secret entry
     `:272`, `secretRef` `:284`. `MMCA.Common/.github/workflows/ci.yml`: job `:1052`, bicep builds
     `:1064` and `:1068` gated at `:1063` and `:1067`, still `pull_request` only (`:15`).
   The anchors inside earlier revisions, including the 2026-10-07 `DISASTER-RECOVERY.md`
   purge-protection lines and the Revision (2026-12-06) item 4 list, are left as recorded.

## Revision (2026-12-18)
Re-verified against current source. Unchanged: the `existing` vault, the `keyVaultUrl`-only secret
lists, the twenty-one ADC and sixteen Store secrets the templates write, the eight and six `unused`
placeholders, the one `--` name in each repo, the `AddAzureKeyVaultConfiguration()` call on all eleven
deployables, the three cloud configuration sources and every template default. What moved: the
production state of two staged flags is now recorded, each vault holds one secret the template only
references, and the ADC and Store `main.bicep` grew, so the live anchors moved with them.

1. **Managed-identity SQL is on in production in both repos.** The Adoption boundary used to call the
   `USE_MANAGED_IDENTITY_SQL` repository variable not determinable from source. It is `true` for
   MMCA.ADC and MMCA.Store (read 2026-12-18), and Store's template says so
   (`MMCA.Store/infra/main.bicep:1378-1380`). The password connection string is the template default
   only (`MMCA.ADC/infra/main.bicep:36`, `MMCA.Store/infra/main.bicep:26`). The Adoption boundary and
   the last trade-off are corrected in place. The stage is additive: it does not by itself turn the
   administrator login off.
2. **Per-app identities are on in ADC production, and not in Store.** `USE_PER_APP_IDENTITIES` is
   `true` for MMCA.ADC (set 2026-12-08) and not set for MMCA.Store (both read 2026-12-18). ADC
   production therefore deploys with `KeyVault__Uri` empty
   (`MMCA.ADC/infra/main.bicep:2833`, `:3088`, `:3258`, `:3435`, `:3589`, `:3745`) and no host-side
   vault read, so the vault-wide-read and hard-startup-dependency trade-offs apply to Store and to the
   template defaults. The Decision's lead now qualifies both the host-side read and the SQL stage by
   default and production state.
3. **The origin-signing key is a vault secret the template references but does not write.** It is
   declared `existing` (`MMCA.ADC/infra/main.bicep:2609-2612`,
   `MMCA.Store/infra/main.bicep:2177-2180`) and the deploy generates it when absent
   (`MMCA.ADC/.github/workflows/deploy.yml:2188-2219`,
   `MMCA.Store/.github/workflows/deploy.yml:1894-1925`). Because every service in a repo reads it, the
   shared-secret count in the Rationale is six in ADC and five in Store, and the plaintext-pipeline
   trade-off names it as the only secret whose value never passes through the template, next to the
   broker, Redis and notification-hub strings the template builds with `listKeys()`.
   [ADR-150](150-authenticated-origin-on-background-hops.md) owns the signing design.
4. **Store also omits the administrator password under its Entra-only flag**
   (`MMCA.Store/infra/main.bicep:1326`), which the Decision attributed to ADC only.
5. **The ADR-037 and ADR-045 citations name their section instead of a line.** Both files had moved
   away from the cited lines.
6. Anchors re-verified against current source:
   - ADC `main.bicep`: SQL segments and per-service strings `:277-284`; Service Bus gate `:292`, broker
     strings `:293-296`; App Insights `:333-336` (`:335`); `sqlEntraOnlyEffective` `:1397`, password
     omitted `:1410`, Entra admin `:1423-1438`, Entra-only `:1440-1454` (CLI note `:1444`); avatar
     grant note `:2105-2110`; Redis `:2225-2227`; managed environment `:2239-2264` (`sharedKey`
     `:2248`); ACR comment `:2266-2270`, shared identity `:2271-2273`, per-app note `:2275-2283`,
     per-app symbols `:2284-2302`; vault note `:2355-2358`, vault `:2363-2365`; secret resources
     `:2505-2660` (hub conditional `:2548`, previous RSA key `:2572-2576`, gRPC key `:2582-2586`);
     `unused` values `:2575`, `:2622`, `:2629`, `:2639`, `:2644`, `:2649`, `:2654`, `:2659`;
     identity attach `:2671`, `:2980`, `:3147`, `:3313`, `:3517`, `:3687`; secret lists `:2688`,
     `:2997`, `:3164`, `:3340`, Gateway entries `:3537`, `:3542`, UI entry `:3709`; `secretRef` SQL
     `:2733`, broker `:2809`, RSA `:2853-2854`, JWKS `:2857`, previous key `:2882`, gRPC `:2861`,
     `:3241`, `:3425`, native push `:2869`, `:3443`, SMTP `:2871`, `:3445`, OAuth `:2887`, `:2891`,
     `:2897`, Anthropic `:3099`, synthetic traffic `:3595`, trusted caller `:3602`, `:3768`;
     `AZURE_CLIENT_ID` example `:2825`. The container-scoped avatar grant is
     `MMCA.ADC/scripts/security/bootstrap-identities.ps1:262`, and the Conference comment that still
     calls it account-scoped is `MMCA.ADC/infra/main.bicep:3091-3092`.
   - Store `main.bicep`: Entra admin `:1330-1345`, Entra-only `:1347-1362` (value `:1359`); Redis
     `:1806`; managed environment `:1856-1869` (`sharedKey` `:1865`); ACR comment `:1871-1875`, shared
     identity `:1876-1878`, per-app note `:1880-1885`, per-app identities `:1886-1900`, id and
     client-id variables `:1905-1914`; vault note `:2026-2029`, vault `:2030-2032`; secret resources
     `:2060-2156` (previous RSA key `:2111-2115`, gRPC key `:2120-2124`); `unused` values `:2114`,
     `:2128`, `:2133`, `:2138`, `:2146`, `:2155`; `keyVaultUriEnv` `:2336-2339` (comment
     `:2330-2335`), `azureClientIdEnv` `:2346-2349` (comment `:2341-2345`), used at `:2417`, `:2648`,
     `:2798`, `:2972`, `:3103`; identity attach `:2365`, `:2597`, `:2734`, `:2914`, `:3043`; secret
     lists `:2382`, `:2614`, `:2763`, Gateway entries `:2935`, `:2938`, UI entry `:3062`; `secretRef`
     SQL `:2422`, broker `:2460`, RSA `:2513-2514`, JWKS `:2517`, gRPC `:2519`, `:2843`, SMTP
     `:2521`, `:2863`, previous key `:2532`, Stripe `:2859-2860`, synthetic traffic `:2989`, trusted
     caller `:2995`, `:3118`.
   - Store `Sales.Service/Program.cs:66` (the other ten host calls are unmoved); the RDS SQL Server
     password note `MMCA.Common/CHANGELOG.md:1846`. Both `deploy.yml` ranges, the AWS and Google
     provider lines, and the reference-sample and `ci.yml` lines in the live sections are unmoved.
   - Current locations for older citations left as recorded: the 2026-12-02 Status sentence's
     type-forward removal is in `MMCA.Common/CHANGELOG.md:428-432` and
     `MMCA.Common/UPGRADING.md:387-393`; the Revision (2026-10-07) purge-protection steps are
     `MMCA.ADC/infra/DISASTER-RECOVERY.md:103` and `:127`, and
     `MMCA.Store/infra/DISASTER-RECOVERY.md:143`, `:163` and `:177`.

## Revision (2026-12-22)

Per-app identities are on in Store production. `USE_PER_APP_IDENTITIES`, `USE_ENTRA_REDIS` and
`USE_ENTRA_SERVICE_BUS` are `true` for MMCA.Store (set 2026-12-22), and each of its five container apps
runs as its own `mmca-prod-uami-<app>` identity, which resolves only that app's vault secrets. Store
production therefore deploys with `KeyVault__Uri` empty, as ADC production does, and the vault-wide-read
and hard-startup-dependency trade-offs that Revision (2026-12-18) item 2 recorded for Store now apply to
the template defaults only. The Adoption boundary is corrected in place. The one-way stages (Redis access
keys off, Service Bus local authentication off, Entra-only SQL) are not set in Store.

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
