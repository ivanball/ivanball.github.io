# ADR-134: Cloud-Neutral Core With Vendor Adapter Packages

## Status
Accepted (2026-10-24). The change is the MMCA.Common v1.255.0 entry of the framework changelog
(`MMCA.Common/CHANGELOG.md:154`, Added at `:158-164`, Fixed at `:168`, Breaking at `:172-176`) and
its upgrade section (`MMCA.Common/UPGRADING.md:98`). It amends the records whose Azure integrations
moved: [ADR-041](041-observability-and-telemetry.md), [ADR-044](044-native-push-delivery.md),
[ADR-045](045-managed-file-storage-and-avatars.md), [ADR-061](061-runtime-secret-management.md),
[ADR-066](066-broker-transport-selection.md), [ADR-069](069-shared-data-protection-key-ring.md),
[ADR-015](015-architecture-fitness-functions.md) and
[ADR-118](118-message-transport-library-policy.md); each carries a 2026-10-24 revision.

Revised 2026-10-25 (MMCA.Common v1.257.0, `MMCA.Common/CHANGELOG.md:112`): AWS gains the vault configuration, DataProtection key
ring and native push Azure already had, plus passwordless PostgreSQL through RDS IAM (Azure covers
passwordless SQL Server through Entra instead) (`:116-120`); a third cloud adapter, MMCA.Common.Gcp, covers storage, secrets, the key ring, push,
passwordless PostgreSQL and telemetry for Google Cloud (`:121-128`); Google Cloud has no MassTransit v8
Pub/Sub transport, so its broker answer is a built-in, cloud-neutral `PostgreSql` provider (`:129`);
the core gains the `INpgsqlDataSourceConfigurator` hook and the public `NativePushPayloads` builders
the adapters share (`:130-131`); the startup tripwires gain one check per new gate and the key-ring
rule now fails when more than one of three key-ring gates is set (`:132`, `:138`); and the type-level
vendor rule, which had passed vacuously for every Azure and AWS type, is fixed (`:137`). The Decision
below reads as the current state; the options weighed on 2026-10-25 are added to Alternatives
rejected. Revised 2026-10-26: the MassTransit pins behind the SQS and PostgreSQL transports read
8.5.12 after v1.260.0, and anchors refreshed against v1.261.0. Revised 2026-10-28: the
`MMCA.Common.Testing.Azure` pin of the type-level vendor rule is recorded beside the three adapter
pins, and anchors refreshed after v1.265.1. Revised 2026-11-12 (v1.289.0,
`MMCA.Common/CHANGELOG.md:7`): the Azure start-up calls ship in a fourth adapter package,
MMCA.Common.Azure.Startup (`:46`, `:67`); the composed service host takes vendor calls only as
callbacks; MMCA.Common.Aws gains an OpenTelemetry exporter and MMCA.Common.Azure gains PostgreSQL
Entra token login, each with its startup tripwire; and anchors refreshed. Revised 2026-11-23:
MMCA.Common.Azure gains Entra token login for Azure Redis through a new core Redis configurator
hook and managed-identity sign-in for the Service Bus transport, the host tripwire checks four
boolean gates (adding RDS IAM, Cloud SQL IAM and Azure Redis Entra), the infrastructure tripwire
also checks passkeys and machine clients, the `aws-integration` floor is 13 tests, and anchors
refreshed after v1.315.0.
Amended 2026-11-24 (MMCA.Common 1.318.0): the AWS key ring is one S3 object gated on
`DataProtection:S3ObjectUri` instead of Parameter Store (the `Amazon.AspNetCore.DataProtection.SSM`
dependency is gone, [ADR-069](069-shared-data-protection-key-ring.md) Amendment (2026-11-24)), native
push reaches Azure Notification Hubs through an own REST client instead of the
`Microsoft.Azure.NotificationHubs` SDK (same `NativePush` configuration), the composed service host
no longer references MinVer, and the vendor-rule note names the package's own rule engine. The
Decision's AWS bullet, the tripwire key list and the service-host bullet are corrected in place.
Revised 2026-12-02 (MMCA.Common v1.329.0, `MMCA.Common/CHANGELOG.md:13`): the type forwards
MMCA.Common.Azure kept for the three moved start-up classes are removed (13 forwarded PublicAPI
entries). Source is unchanged, because MMCA.Common.Azure still references MMCA.Common.Azure.Startup
and the namespace stays `MMCA.Common.Azure`; only a host binary compiled against an older
MMCA.Common.Azure is rebuilt (`MMCA.Common/UPGRADING.md:39-47`). The Decision's MMCA.Common.Azure
bullet is corrected in place.
Revised 2026-12-05 (MMCA.Common v1.335.0, `MMCA.Common/CHANGELOG.md:30`): the adapters keep the
Result contract under credential, transport and wire-format failures, SQS host queues keep messages
14 days, SNS sends to 16 users at a time, and the first GCP telemetry token fetch is bounded; see
Revision (2026-12-05) at the end.

## Context
Before v1.255.0 the core packages carried the Azure SDKs themselves: MMCA.Common.Infrastructure,
MMCA.Common.Aspire, MMCA.Common.API and MMCA.Common.Testing each referenced Azure packages, and
MMCA.Common.Testing brought Testcontainers.ServiceBus, Azure.Messaging.ServiceBus and
MassTransit.Azure.ServiceBus.Core into every test project that used it (`MMCA.Common/CHANGELOG.md:1109`).
A consumer that never runs on Azure (a self-hosted deployment, or one on AWS) still restored, audited
and shipped those dependencies, and the broker selection was a closed enum, `MessageBusProvider`, so a
second cloud's transport could only be added by editing the core (`MMCA.Common/CHANGELOG.md:1110`).

The framework already had a working shape for optional vendor code. The AI boundary
([ADR-120](120-governed-chat-client-boundary.md)) keeps the provider SDKs in separate packages
(`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`) and resolves a configured provider name against
the factories those packages register, failing at boot when the name matches none
(`MMCA.Common/Source/Core/MMCA.Common.AI/Providers/AiProviderValidator.cs:6-12`, `:16`). The cloud
integrations had no equivalent: their SDKs were unconditional references of the core.

## Decision
**The core packages reference no cloud SDK. Each vendor integration ships in an adapter package that
references the core, and a host opts in with one registration call per capability.** The framework
guide states the rule (`MMCA.Common/AGENTS.md:165`).

- **Four cloud adapter packages and one test adapter.** Azure ships as two packages, the AWS and
  Google Cloud adapters as one each; the authoritative package list is `MMCA.Common/FACTS.md`
  (`MMCA.Common.Azure.Startup` at `:42`, the two Azure packages' references at `:79-80`). Every call
  is opt-in and a no-op until its gate key is set (`MMCA.Common/CHANGELOG.md:1053`, `:1058`).
  - `MMCA.Common.Azure.Startup`: the Azure start-up calls, with no EF Core or MassTransit
    dependency, so a gateway or any host that needs only start-up wiring takes them without EF Core,
    MassTransit, Service Bus, Notification Hubs or the Blob file storage adapter; it keeps the Blob
    SDK, because the key ring is stored in a blob
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj:4`,
    `:14-19`, `:21`, `:25`; `MMCA.Common/CHANGELOG.md:551`, `:567`). Key Vault as a configuration source,
    `AddAzureKeyVaultConfiguration()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs:23`, `:80`);
    the Blob plus Key Vault DataProtection key ring, `AddAzureDataProtection()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs:20`, `:54`); and
    the Azure Monitor exporter, `AddAzureMonitorExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:12`, `:42`,
    calling `UseAzureMonitor()` at `:65`). The three types keep the `MMCA.Common.Azure` namespace
    (`MMCA.Common.Azure.Startup.csproj:5-7`). The package carries only the Key Vault configuration,
    DataProtection, Blob storage, Azure.Identity and Azure Monitor SDKs (`:21-29`, the direct
    `Azure.Storage.Blobs` reference at `:25`) and references MMCA.Common.Aspire alone, for the
    `HostIntegrationMarker` receipt (`:37`), which brings that package's health-check, Npgsql,
    SqlClient and Redis references with it
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/MMCA.Common.Aspire.csproj:17-41`); the `EnforceAzureStartupBoundary`
    build target holds it to an allow-list of MMCA.Common.Aspire and MMCA.Common.Shared
    (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:296-314`).
  - `MMCA.Common.Azure`: references MMCA.Common.Azure.Startup, so a host on the full adapter still
    gets the three start-up calls
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`). It carries no type
    forwards for the three moved types, so a host compiled against an older `MMCA.Common.Azure` binary
    is rebuilt to resolve them in `MMCA.Common.Azure.Startup` (`MMCA.Common/CHANGELOG.md:13`;
    `MMCA.Common/UPGRADING.md:39-47`).
    What stays here is everything beyond start-up: Blob file storage,
    `AddAzureBlobFileStorage(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:44`); Notification
    Hubs native push, `AddAzureNotificationHubsPush(configuration)` (`:86`); the Service Bus
    transport, `AddAzureServiceBusTransport()` (`:125`), which signs in with a `DefaultAzureCredential`
    Entra token when `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is set (pinned to
    `MessageBus:AzureServiceBus:ManagedIdentityClientId` when that is set), so the namespace can run
    with shared access keys off, and otherwise resolves a connection string (`:113-122`;
    enforced at `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:67-77`;
    `MMCA.Common/CHANGELOG.md:81`); Entra token login for Azure Database
    for PostgreSQL, `AddAzurePostgreSqlEntraAuthentication(configuration)` (`:152`), gated on the
    boolean `AzurePostgreSql:EntraAuthentication:Enabled` (`:130`, `:156-162`; section at
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationSettings.cs:13`);
    and Entra token login for Azure Cache for Redis and Azure Managed Redis,
    `AddAzureRedisEntraAuthentication(configuration)` (`:201`), gated on the boolean
    `AzureRedis:EntraAuthentication:Enabled` (`:185`, `:205-211`).
    The PostgreSQL login is one more configurator registered through `AddNpgsqlDataSourceConfigurator`
    (`AzureServiceCollectionExtensions.cs:178`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationConfigurator.cs:23`):
    Npgsql's periodic password provider sends a `DefaultAzureCredential` token for the
    `https://ossrdbms-aad.database.windows.net/.default` scope (`AzureServiceCollectionExtensions.cs:129-134`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlAccessTokenSource.cs:15`),
    refreshed every four minutes (`AzurePostgreSqlEntraAuthenticationConfigurator.cs:26`), and a
    configured PostgreSQL connection string that does not require TLS fails registration, because the
    token travels as the password (`AzureServiceCollectionExtensions.cs:138-141`, `:164-166`). It has
    not been tried against a live Azure Database for PostgreSQL server. The Redis login is a
    configurator registered through the core `AddRedisConfigurationOptionsConfigurator`
    (`AzureServiceCollectionExtensions.cs:223-224`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Redis/AzureRedisEntraAuthenticationConfigurator.cs:21`)
    over Microsoft.Azure.StackExchangeRedis (`MMCA.Common.Azure.csproj:38`;
    `MMCA.Common/Directory.Packages.props:215`), which re-authenticates open connections before each
    token expires; a Redis connection string that carries a password or sets `ssl=false` fails when
    its connection is configured (`AzureServiceCollectionExtensions.cs:194-196`;
    `AzureRedisEntraAuthenticationConfigurator.cs:45-60`;
    `MMCA.Common/CHANGELOG.md:80`). The Entra ID SQL
    authentication provider (`Microsoft.Data.SqlClient.Extensions.Azure`,
    `MMCA.Common.Azure.csproj:35`) arrives by referencing the package, with no call
    (`MMCA.Common/CHANGELOG.md:1095`).
  - `MMCA.Common.Aws`: S3-compatible storage, `AddS3FileStorage(configuration)`, and the SQS/SNS
    transport, `AddAmazonSqsTransport()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:30`, `:51`, `:86`);
    Secrets Manager as a configuration source, `AddAwsSecretsManagerConfiguration()`, reading the
    `SecretsManager` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs:25`,
    `:82`); the S3 key ring, `AddAwsDataProtection()`, one object written by the framework's own repository,
    gated on `DataProtection:S3ObjectUri` with an optional `DataProtection:KmsKeyId` selecting SSE-KMS
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsDataProtectionExtensions.cs:70`, `:23`, `:24`;
    no DataProtection package, only `AWSSDK.S3`; [ADR-069](069-shared-data-protection-key-ring.md)
    Amendment (2026-11-24)); SNS mobile
    push with a DynamoDB installation registry, `AddAmazonSnsPush(configuration)`
    (`AwsServiceCollectionExtensions.cs:174`; `MMCA.Common/CHANGELOG.md:1056`); and RDS / Aurora IAM
    authentication for PostgreSQL, `AddAwsRdsIamAuthentication(configuration)` (`AwsServiceCollectionExtensions.cs:108`), gated on the
    `Rds:IamAuthentication` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationSettings.cs:11`) with the
    token refreshed every 10 minutes
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs:24`); and
    the OpenTelemetry exporter, `AddAwsTelemetryExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsTelemetryExporterExtensions.cs:89`), gated on
    `AwsTelemetry:Region` (`:47`, `:103-108`), which must follow `AddServiceDefaults()` (`:91-99`)
    and sends traces to X-Ray and, when `AwsTelemetry:LogGroup` and `AwsTelemetry:LogStream` are both
    set, logs to CloudWatch Logs, over OTLP/HTTP signed with AWS Signature Version 4 (`:40-41`,
    `:50-51`). It exports no metrics: one request is capped at 1,000 data points and the
    OpenTelemetry .NET SDK cannot split one metric, so metrics go through an ADOT collector
    (`:66-69`). Without static keys, the default credential chain is warmed by a hosted service while
    the host starts, never at registration, and a failed warm-up is logged without failing the host
    (`:57-62`, `:128-136`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Telemetry/AwsTelemetryCredentialWarmup.cs:19-21`). The
    signature covers a fixed header set: `host`, `content-type`, the `x-amz-*` headers the signer
    adds and, on a logs request, `x-aws-log-group` and `x-aws-log-stream`; every other header goes out
    unsigned (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Telemetry/AwsSigV4ExportHandler.cs:16-18`).
    The exporter is tested against the SDK signer and a loopback receiver and has not been exercised
    against live X-Ray or CloudWatch Logs endpoints (`AwsTelemetryExporterExtensions.cs:72-74`).
  - `MMCA.Common.Gcp`, over Application Default Credentials throughout (`MMCA.Common/CHANGELOG.md:1058`):
    Cloud Storage, `AddGoogleCloudStorage(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:27`, `:49`), gated
    on `FileStorage:GcsBucket`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Storage/GcsFileStorageSettings.cs:15`, `:18`); Secret
    Manager as a configuration source, `AddGoogleSecretManagerConfiguration()`, reading the
    `GoogleSecretManager` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs:25`,
    `:82`); the key ring in one Cloud Storage object, `AddGoogleCloudDataProtection()`, gated on
    `DataProtection:GcsObjectUri` with optional Cloud KMS encryption at `DataProtection:GcpKmsKeyName`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs:24`, `:37`,
    `:42`, `:77`);
    FCM HTTP v1 push with a Firestore installation registry, `AddFirebaseCloudMessagingPush(configuration)`
    (`GcpServiceCollectionExtensions.cs:149`), which accepts FCM registration tokens only
    (`MMCA.Common/CHANGELOG.md:1062`); Cloud SQL IAM authentication for PostgreSQL,
    `AddCloudSqlIamAuthentication(configuration)` (`GcpServiceCollectionExtensions.cs:91`), gated on the `CloudSql:IamAuthentication`
    section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationSettings.cs:13`)
    with the token refreshed every minute
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs:26`);
    and the Telemetry (OTLP) API exporter, `AddGoogleCloudTelemetryExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs:101`),
    which must follow `AddServiceDefaults()` (`:107-109`) and exports traces and logs only: the API
    accepts at most 200 data points per metric request and the OpenTelemetry .NET SDK cannot split one
    metric, so metrics go through the Google-built OpenTelemetry Collector (`:78-88`). The Google
    adapter has no broker transport (see the `PostgreSql` provider below).
  - `MMCA.Common.Testing.Azure`: the Service Bus emulator broker-parity fixture,
    `ServiceBusEmulatorFixtureBase`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:54`).
- **Configuration sections and keys are unchanged.** Only the call and the type names moved; no shim
  or `[Obsolete]` alias is left in the core (`MMCA.Common/CHANGELOG.md:1109`). Each adapter binds the
  section the core used: Blob storage and S3 both read `FileStorage`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3StorageClientFactory.cs:13`), and the
  Notification Hubs registration keeps the `NativePush` gate of `Enabled` plus a connection string and
  hub name (`AzureServiceCollectionExtensions.cs:91-96`).
- **The message bus provider is a string resolved against registered transports.**
  `MessageBusSettings.Provider` is a `string` defaulting to `InProcess`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:25`), and the
  built-in names are the `MessageBusProviders` constants `InProcess`, `RabbitMq` and `PostgreSql`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs:10`,
  `:16`, `:19`, `:27`). The extension point is `IBrokerTransport`, a `Name` plus a
  `Configure(IBusRegistrationConfigurator, BrokerTransportContext)`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:25`,
  `:31`, `:41`; `BrokerTransportContext.cs:10`), registered through `AddBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:159`, added as
  an enumerable singleton at `:168`). `AddBrokerMessaging` (`:48`) returns early for `InProcess`
  (`:57`), otherwise resolves the transport by name (`:69`, `ResolveBrokerTransport` at `:188`, with
  RabbitMQ and PostgreSQL built in at `:190-198`) and hands it the bus configurator (`:109`). A name
  with no registered transport throws there, naming the adapter package and call for the two known
  adapter names, `AzureServiceBus` and `AmazonSqs` (`MessageBusProviders.cs:34-39`;
  `DependencyInjection.Messaging.cs:215-220`). Every transport,
  built in or adapter, applies the same receive policies through `BrokerTransportPolicies`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs:25`:
  `ApplyReceivePolicies` at `:37` and `:56`, `ApplyMessageRetry` at `:80`, `ApplyBackpressure` at
  `:103`, `BuildRedeliveryIntervals` at `:131` and `:144`).
- **A broker that needs only a database is built in: `PostgreSql`.** `PostgreSqlBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSqlBrokerTransport.cs:40`,
  `Name` at `:43`) runs MassTransit's SQL transport, `MassTransit.SqlTransport.PostgreSQL` at 8.5.12
  (`MMCA.Common/Directory.Packages.props:194-199`), so any PostgreSQL is the broker, which is why it is
  core rather than an adapter (`PostgreSqlBrokerTransport.cs:10-14`). It is the broker for Google
  Cloud, which has no MassTransit v8 Pub/Sub transport (`MMCA.Common/CHANGELOG.md:1066`). The
  `MessageBus:PostgreSql` section
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSqlTransportSettings.cs:11`)
  carries `Schema` and `Role` (`:20`, `:26`; both default `transport`, `PostgreSqlBrokerTransport.cs:18-19`)
  and `MigrateOnStartup`, default `true` (`PostgreSqlTransportSettings.cs:36`). Delayed redelivery is
  native and unconditional (`PostgreSqlBrokerTransport.cs:24-27`).
- **Passwordless PostgreSQL goes through one cloud-neutral hook, and Redis through a sibling.**
  `INpgsqlDataSourceConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs:23`,
  `Configure(NpgsqlDataSourceBuilder)` at `:27`) is registered with `AddNpgsqlDataSourceConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Persistence.cs:24`, as an
  enumerable at `:28`), which switches PostgreSQL onto one shared `NpgsqlDataSource` per connection
  string (`:32-34`) for the contexts, the readiness check and the `PostgreSql` broker alike
  (`PostgreSqlBrokerTransport.cs:30-33`). With none registered the raw connection string path is
  unchanged (`INpgsqlDataSourceConfigurator.cs:12-13`). `AddAwsRdsIamAuthentication` and
  `AddCloudSqlIamAuthentication` are both configurators behind this hook (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs:21`,
  `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs:23`).
  The Redis twin is `IRedisConfigurationOptionsConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/IRedisConfigurationOptionsConfigurator.cs:30`),
  registered with `AddRedisConfigurationOptionsConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:253`): it
  adjusts the StackExchange.Redis `ConfigurationOptions` of every Redis connection the framework
  opens (the distributed cache, the Redis client, the output cache, the SignalR backplane and the
  Redis health check), and with none registered each connection is built from its connection string
  unchanged (`MMCA.Common/CHANGELOG.md:79`). `AddAzureRedisEntraAuthentication` is its one
  configurator today.
- **The push payload builders are core.** `NativePushPayloads`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NativePushPayloads.cs:13`,
  `BuildFcmV1Payload` at `:20`, `BuildApnsPayload` at `:42`) is public and called by the
  Notification Hubs sender
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs:22-23`)
  and the SNS message builder (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushMessage.cs:29-30`);
  the FCM adapter maps the same fields onto FirebaseAdmin's typed `Message`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushMessage.cs:7-9`).
- **OTLP is the only built-in exporter.** `AddServiceDefaults()` turns on `UseOtlpExporter()` when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:166`, `:170`). Azure Monitor
  is the adapter call `AddAzureMonitorExporter()`, which throws when it runs before
  `AddServiceDefaults()` because the framework's outbox and probe filter processors must be registered
  ahead of the exporter (`AzureMonitorExporterExtensions.cs:45-50`; `Extensions.Telemetry.cs:146`;
  `MMCA.Common/CHANGELOG.md:1111`).
- **Startup tripwires fail fast when vendor configuration exists without its adapter.** Two
  `IValidateOptions` validators run under `ValidateOnStart`, before any hosted service starts.
  `CloudAdapterTripwire`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:32`,
  registered by `AddInfrastructure` at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:244-246`) fails
  `NativePush:Enabled=true` whose `INativePushSender` is still the null default (`:35`, `:77-82`),
  naming the call of each of the three push adapters (`:81`). The same validator also fails
  `Passkeys:Enabled` without the passkey ceremony and `MachineClients:Enabled` without machine
  clients (`:42`, `:49`, `:64-75`), so it is not cloud-only. A tripwire fires only on a key that
  declares intent, so a `FileStorage` section, which is routinely shared across a solution's
  services, is deliberately not checked (`:24-28`); a host that lost its storage adapter fails each
  upload with `FileStorage.NotConfigured` instead (v1.256.0, `MMCA.Common/CHANGELOG.md:1081-1089`).
  `HostIntegrationTripwire`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:15`, `:87`,
  registered by `AddServiceDefaults()` at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:50-52`)
  checks one gate key per host-level adapter call: `APPLICATIONINSIGHTS_CONNECTION_STRING`,
  `KeyVault:Uri` and `DataProtection:BlobStorageUri` (`:20`, `:23`, `:26`), `SecretsManager:NamePrefix`,
  `DataProtection:S3ObjectUri` and `AwsTelemetry:Region` (`:29`, `:32`, `:56`), and
  `GoogleSecretManager:NamePrefix`, `DataProtection:GcsObjectUri` and `GoogleCloudTelemetry:ProjectId`
  (`:40`, `:43`, `:46`; the checks at `:91-135`), against the `HostIntegrationMarker` each adapter call
  registers
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationMarker.cs:10`,
  names at `HostIntegrationNames.cs:17`, `:20`, `:23`, `:26`, `:29`, `:32`, `:35`, `:38`, `:41`; registered at
  `AzureKeyVaultConfigurationExtensions.cs:115`, `AzureDataProtectionExtensions.cs:71`,
  `AzureMonitorExporterExtensions.cs:63`, `AwsSecretsManagerConfigurationExtensions.cs:125`,
  `AwsDataProtectionExtensions.cs:72`, `AwsTelemetryExporterExtensions.cs:122`,
  `GoogleSecretManagerConfigurationExtensions.cs:116`, `GoogleCloudDataProtectionExtensions.cs:103`,
  `GoogleCloudTelemetryExporterExtensions.cs:127`). The three Azure start-up messages name
  MMCA.Common.Azure.Startup, or MMCA.Common.Azure, which includes it (`HostIntegrationTripwire.cs:94`,
  `:99`, `:104`). Four keys are boolean gates, one per passwordless login call:
  `AzurePostgreSql:EntraAuthentication:Enabled`, `Rds:IamAuthentication:Enabled`,
  `CloudSql:IamAuthentication:Enabled` and `AzureRedis:EntraAuthentication:Enabled` (`:56`, `:62`,
  `:68`, `:74`; checks at `:137-156`). True without
  `AddAzurePostgreSqlEntraAuthentication(configuration)`, `AddAwsRdsIamAuthentication(configuration)`,
  `AddCloudSqlIamAuthentication(configuration)` or `AddAzureRedisEntraAuthentication(configuration)`
  respectively fails, and so does a value that is neither blank nor a boolean (`:179-193`, read at
  `:202-211`; names at `HostIntegrationNames.cs:44`, `:50`, `:53`, `:47`, registered at
  `AzureServiceCollectionExtensions.cs:175`, `AwsServiceCollectionExtensions.cs:137`,
  `GcpServiceCollectionExtensions.cs:113` and `AzureServiceCollectionExtensions.cs:220`). It also fails a host that sets more than
  one of the three key-ring gates, since two rings split cookies across replicas
  (`HostIntegrationTripwire.cs:76-82`, `:158-166`). A section holding only blank placeholders stays
  silent (`:195`).
- **The boundary is gated twice, matched on package id.** The `EnforceCloudVendorBoundary` build target
  fails a core project whose `PackageReference` is an Azure, AWS or Google Cloud package (an
  `Azure.*`, `Microsoft.Azure.*`, `AWSSDK.*` or `Google.*` id, `FirebaseAdmin` or `Grpc.Auth`), a vendor
  MassTransit transport, or whose `ProjectReference` names an adapter project, `MMCA.Common.Gcp` and
  `MMCA.Common.Azure.Startup` included
  (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:110-114`, adapters at `:129`,
  target at `:131`, patterns at `:139-148`, adapter references at `:149-150`, errors at `:152` and
  `:154`). `CloudVendorIsolationTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs:16`)
  fails a core assembly that names a vendor type or references a vendor or adapter assembly
  (`:28-30`, `:32-34`), against the namespace roots `Azure`, `Microsoft.Azure`, `Amazon`, `Google`,
  `FirebaseAdmin` and `Grpc.Auth` plus the vendor transports and adapters
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs:30-41`)
  and the matching assembly-name prefixes (`:51-62`). The `MMCA.Common.Azure` entries (`:38`, `:59`)
  also cover MMCA.Common.Azure.Startup, whose types keep that namespace
  (`MMCA.Common.Azure.Startup.csproj:7`) and whose assembly name starts with that prefix. The roots
  carry no trailing dot because the rule engine matches whole namespace segments and an entry ending in a
  dot matches nothing (`ArchitectureRules.CloudVendors.cs:28-29`); each cloud adapter test project (Azure, Aws, Gcp) pins that with a `CloudVendorRulesTests` case naming its own
  SDK
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/CloudVendorRulesTests.cs:22`,
  `MMCA.Common/Tests/Hosting/MMCA.Common.Aws.Tests/CloudVendorRulesTests.cs:21`,
  `MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/CloudVendorRulesTests.cs:28`), and the test
  adapter's project pins its own adapter entry with a type naming `ServiceBusEmulatorFixtureBase`
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/CloudVendorRulesTests.cs:21`,
  `:24`), since the assembly rule also catches any name ending in `.Azure` and could not detect that
  entry being dropped (`:9-12`).
- **Exactly two references are exempt, both database engines rather than cloud services.**
  `Microsoft.EntityFrameworkCore.Cosmos` in MMCA.Common.Infrastructure, because Cosmos DB is one of the
  framework's data engines and brings `Microsoft.Azure.Cosmos` transitively, so that namespace is
  allowed in Infrastructure alone; and `Aspire.Hosting.Azure.CosmosDB` in MMCA.Common.Aspire.Hosting,
  the AppHost-side emulator resource that never reaches a service process
  (`MMCA.Common.LayerEnforcement.targets:118-125`, exemptions at `:135-136`;
  `CloudVendorIsolationTestsBase.cs:21-26`). Neither the Google Cloud additions nor
  MMCA.Common.Azure.Startup added an exemption.
- **The composed service host takes vendor calls only as callbacks.** MMCA.Common.ServiceHost
  references API, Aspire and Grpc and takes no package reference of its own
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MMCA.Common.ServiceHost.csproj:10-12`, `:18-20`);
  `EnforceCloudVendorBoundary` covers it like any core project (`MMCA.Common.LayerEnforcement.targets:274-275`).
  A host passes its vendor registrations into `AddMmcaServiceHost` through `MmcaServiceHostOptions`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs:12`, `:16`):
  `ConfigureConfigurationSources` runs first, for Key Vault for example (`:62-66`);
  `AfterServiceDefaults` runs right after `AddServiceDefaults()`, for an exporter such as Azure
  Monitor and the shared key ring (`:68-72`); and `RegisterBrokerTransports` runs immediately before
  the application pipeline, for the Service Bus transport for example (`:80-84`).
- **S3-compatible, not S3-only.** `AddS3FileStorage` targets Amazon S3, Cloudflare R2, MinIO and the
  GCS XML API from one `FileStorage` section (`MMCA.Common/CHANGELOG.md:1096`;
  `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3FileStorageSettings.cs:13`,
  `S3FileStorageService.cs:23`). Request checksum calculation and response checksum validation both
  default to `WHEN_REQUIRED` rather than the AWS SDK default
  (`S3FileStorageSettings.cs:59`, `:65`, `:72`; `AwsServiceCollectionExtensions.cs:41-42`), the posture
  that keeps the non-AWS stores working. The native Google adapter reads its own `Gcs`-prefixed keys
  of the same section, so the two never collide (`MMCA.Common/CHANGELOG.md:1059`).
- **The SQS transport works within SQS limits.** `AmazonSqsTransport` registers under the provider
  name `AmazonSqs`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:37`, `:40`) and uses
  `MassTransit.AmazonSQS` at 8.5.12, the same version as every other MassTransit pin
  (`MMCA.Common/Directory.Packages.props:188-193`). SQS caps a message delay at 900 seconds
  (`MaxDelaySeconds`, `AmazonSqsTransport.cs:43`), so an unconfigured redelivery list defaults to
  `[60, 300, 900]` (`:55`, applied at `:128`) and a configured interval over 900 fails
  `AddBrokerMessaging` instead of being silently shortened (`:159-161`). The `MMCA-*` ambient headers
  (`:46`) travel in the MassTransit envelope body, not as SQS/SNS message attributes (`:30-33`,
  `:134-135`), so they never compete for the 10-attribute cap (`MMCA.Common/CHANGELOG.md:1096`).
- **The adapters are exercised against real infrastructure.** The `aws-integration` CI job runs
  MMCA.Common.Aws against LocalStack through Testcontainers
  (`MMCA.Common/.github/workflows/ci.yml:1197`, test run with a floor of 13 tests at `:1245`, one
  fewer since the broadcast-topic test was removed on 2026-11-07, `:1236-1238`), and
  the `gcp-integration` job runs MMCA.Common.Gcp against fake-gcs-server and the Firestore emulator
  (`:1257`, floor of 14 at `:1312`); neither is a required check (`MMCA.Common/CHANGELOG.md:1065`,
  `:1101`). The PostgreSQL tier covers a periodic password provider and the `PostgreSql` broker
  (`:1070`).

## Rationale
- **A broker that needs a database, not a cloud service, belongs in the core.** The SQL transport
  runs on any PostgreSQL, managed or self-hosted (`PostgreSqlBrokerTransport.cs:10-14`), so putting it
  in MMCA.Common.Gcp would have hidden a cloud-neutral broker behind one vendor's package.
- **A consumer pays only for the cloud it runs on.** With the SDKs in adapters, a self-hosted or AWS
  deployment restores, audits and ships no Azure package, and an Azure deployment carries no AWS one.
- **The AI provider shape already worked.** Optional vendor code in its own package, selected by name
  and refused at boot when the name has no registration (`AiProviderValidator.cs:6-12`), is the model
  the cloud adapters follow, so a reader of one boundary already knows the other.
- **A string provider is open to extension without editing the core.** A closed enum forced every new
  transport into MMCA.Common.Infrastructure; `IBrokerTransport` lets an adapter add one, and
  `BrokerTransportPolicies` keeps retry, redelivery and backpressure identical across all of them.
- **Unchanged configuration keeps the move to code.** A deployment's environment variables, Bicep and
  Key Vault names stay as they are; only the package reference and the registration calls change.
- **Silent degradation is the failure mode the tripwires remove.** Before the move, the core wired
  each integration itself. After it, a host that keeps its configuration but loses the call would
  otherwise start with the null storage, the null push sender, no telemetry export, no vault secrets
  or a per-replica key ring. Failing startup with the call named turns that into a deploy-time error.

## Trade-offs
- **Every Azure host gains calls it did not need before.** `AddAzureMonitorExporter()` after
  `AddServiceDefaults()` and `AddAzureServiceBusTransport()` before `AddBrokerMessaging` are new, and
  the Key Vault, DataProtection and push calls are renamed (`MMCA.Common/UPGRADING.md:876`).
- **Registration order matters in two places.** The exporter must follow `AddServiceDefaults()`
  (`AzureMonitorExporterExtensions.cs:45-50`), and an adapter transport must be registered before
  `AddBrokerMessaging` resolves it (`DependencyInjection.Messaging.cs:148`, `:177`).
- **The Cosmos engine still brings an Azure assembly into Infrastructure.** `Microsoft.Azure.Cosmos`
  arrives transitively through `Microsoft.EntityFrameworkCore.Cosmos`, so the core is cloud-neutral in
  its cloud-service integrations, not free of every Azure assembly
  (`MMCA.Common.LayerEnforcement.targets:120-123`).
- **SQS redelivery is shorter than the framework default.** The framework default is
  `[60, 600, 3600]` (`MessageBusSettings.cs:217`); SQS cannot delay an hour, so its default stops at
  900 seconds (`AmazonSqsTransport.cs:55`).
- **The AWS and Google Cloud tiers are not required checks.** A regression in MMCA.Common.Aws or
  MMCA.Common.Gcp shows as a red `aws-integration` or `gcp-integration` job without blocking a merge
  (`MMCA.Common/CHANGELOG.md:1065`, `:1101`).
- **Every consumer of MMCA.Common.Infrastructure restores the SQL transport.** The built-in
  `PostgreSql` provider brings `MassTransit.SqlTransport.PostgreSQL` and Dapper to every consumer,
  whichever broker it selects (`MMCA.Common/CHANGELOG.md:1066`).
- **An IAM-only broker database cannot migrate at startup.** MassTransit's schema migrator opens its
  own connections from the connection string, so such a host sets `MigrateOnStartup=false` and
  creates the transport schema in a deployment step that connects with a password
  (`PostgreSqlBrokerTransport.cs:33-37`).
- **Google Cloud metrics need a collector.** `AddGoogleCloudTelemetryExporter()` ships traces and
  logs; metrics reach Google only through the Google-built OpenTelemetry Collector
  (`GoogleCloudTelemetryExporterExtensions.cs:78-88`).
- **AWS metrics need a collector too.** `AddAwsTelemetryExporter()` ships traces and logs; metrics
  reach AWS only through an ADOT collector (`AwsTelemetryExporterExtensions.cs:66-69`).
- **Two capabilities have not run against the live cloud.** The AWS exporter is proven against the
  SDK signer and a loopback receiver only (`AwsTelemetryExporterExtensions.cs:72-74`), and the Azure
  PostgreSQL Entra login has not been tried on a live Azure Database for PostgreSQL server. Both are
  open items.
- **The Google push adapter takes FCM tokens only.** An APNs-platform registration fails validation,
  so an iOS client registers an FCM token (`MMCA.Common/CHANGELOG.md:1062`).
- **Neither managed SQL Server offers IAM database authentication.** RDS for SQL Server keeps a password connection
  string loaded from Secrets Manager (`MMCA.Common/CHANGELOG.md:1057`); Cloud SQL for SQL Server (`:1063`)
  takes either a password connection string from Secret Manager or, on SQL Server 2022 and later, Entra
  ID through MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:81-84`).

## Alternatives rejected
Weighed and rejected on 2026-10-24.
- **Leave the Azure SDKs in the core.** Simplest for the Azure-hosted consumers, but every other
  consumer keeps restoring, auditing and shipping Azure packages it never calls, and a test project
  keeps pulling the Service Bus emulator stack through MMCA.Common.Testing. Revisit only if every
  consumer is permanently Azure-only.
- **Add AWS to the core next to Azure.** It would serve AWS deployments without new packages, but it
  doubles the dependency footprint every consumer carries instead of removing it, and the closed
  provider enum would grow with each cloud. Revisit never: it worsens the problem this record solves.
- **One package per capability per vendor** (for example separate Blob, Key Vault, Service Bus and
  Monitor packages). It gives the finest-grained dependency control, but multiplies the package count
  the dual-registry release publishes and versions in lockstep, and the maintenance that comes with
  each. One package per vendor with one call per capability keeps the opt-in at the call while the
  package count stays at one per cloud. Revisit if one capability's SDK becomes heavy enough that
  hosts using the others object to carrying it. Revisited on 2026-11-12 for Azure alone: a gateway
  needs only Key Vault configuration, the exporter and the key ring, and should not carry EF Core,
  MassTransit, Service Bus, Notification Hubs or the Blob file storage adapter for them (the Blob SDK
  stays, for the key ring), so those three calls moved
  to MMCA.Common.Azure.Startup
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj:14-19`;
  `MMCA.Common.LayerEnforcement.targets:296-302`). The split is by host shape, not by capability:
  the rest of the Azure adapter stays one package, and so does every other cloud.

Weighed and rejected on 2026-10-25.
- **A hand-written MassTransit transport for Google Pub/Sub.** It would give Google Cloud a native
  broker, but no MassTransit v8 Pub/Sub transport exists (`MMCA.Common/CHANGELOG.md:1066`), so the
  framework would own a broker transport's delivery, redelivery and topology outside the MassTransit
  project. The `PostgreSql` provider gives Google Cloud a broker on Cloud SQL instead. Revisit if
  MassTransit ships a supported Pub/Sub transport on the line
  [ADR-118](118-message-transport-library-policy.md) pins.
- **MassTransit v9 for a wider transport set.** v9 is commercial with a runtime licence key, which
  [ADR-118](118-message-transport-library-policy.md) already rejects. Revisit on the condition that
  record names.
- **Google's own DataProtection packages.** They are prerelease only, and a stable package cannot
  depend on a prerelease (NU5104), so the key-ring repository and the Cloud KMS encryptor are the
  framework's own (`MMCA.Common/CHANGELOG.md:1061`; `MMCA.Common/Directory.Packages.props:255-259`).
  Revisit when Google publishes a stable release.
- **Exporting Google Cloud metrics without a collector.** The Telemetry API caps a metric request at
  200 data points and the OpenTelemetry .NET SDK offers no supported way to split one metric's points
  across requests, so a host with more than 200 time series would have whole batches rejected
  (`GoogleCloudTelemetryExporterExtensions.cs:78-81`). Revisit when the SDK can split a metric or the
  API cap rises.
- **The PostgreSQL transport inside MMCA.Common.Gcp.** It would keep the core free of one more
  package, but the transport needs only a database and works on any PostgreSQL
  (`PostgreSqlBrokerTransport.cs:10-14`), so an AWS, Azure or self-hosted consumer would have to
  reference the Google adapter to use it. Revisit if the transport ever needs a Google SDK.

## Consequences
- **The change is breaking.** The renames, moved types and new calls are mapped once in
  `MMCA.Common/UPGRADING.md:876` (the old-to-new table at `:884-900` and the seven-step fix per host
  at `:929-953`) rather than restated here; `Microsoft.Data.SqlClient.Extensions.Azure` now arrives only through
  MMCA.Common.Azure, so any process whose SQL connection string uses `Authentication=Active Directory
  ...` references that package (`MMCA.Common/CHANGELOG.md:1109`).
- **A configured redelivery list now replaces the default.** Making the provider a string came with
  `RedeliveryIntervalsSeconds` becoming `null` when unconfigured
  (`MessageBusSettings.cs:240`), which fixes the binder appending a configured list to the old
  initializer, so `[0]` turns second-level redelivery off as documented
  (`BrokerTransportPolicies.cs:124-125`; `MMCA.Common/CHANGELOG.md:1105`).
- **A new cloud is an adapter, not a core change.** A transport implements `IBrokerTransport`, storage
  implements `IFileStorageService`, and a tripwire message names the call, with the build and
  architecture gates holding the core free of the new SDK.
- **The residual Cosmos dependency stays.** The two engine exemptions are the only vendor references
  in the core; adding a third is a deliberate edit to both gates, not a drift either can miss.

## Revision (2026-10-26)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the three cloud adapters and the test adapter keep their calls and gates, and both boundary gates
still hold. What moved is the MassTransit pin version and a set of line numbers. Most moved with
releases v1.258.0 through v1.261.0 (the CHANGELOG, UPGRADING, AGENTS, ci.yml and several source
anchors); the `IBrokerTransport.cs`, `S3StorageClientFactory.cs` and
`MMCA.Common.LayerEnforcement.targets` anchors were already stale at v1.257.0, since those files are
unchanged since that release.

1. The MassTransit family moved from 8.5.11 to 8.5.12 in v1.260.0
   (`MMCA.Common/CHANGELOG.md:43`), so `MassTransit.AmazonSQS` reads 8.5.12
   (`MMCA.Common/Directory.Packages.props:130`) and `MassTransit.SqlTransport.PostgreSQL` reads 8.5.12
   (`MMCA.Common/Directory.Packages.props:136`); both stay on the same version as every other
   MassTransit pin (`MMCA.Common/Directory.Packages.props:125-127`).
2. Anchors re-verified against current source: the v1.255.0 entry at `MMCA.Common/CHANGELOG.md:111`
   (Added `:115-121`, Fixed `:125`, Breaking `:129-133`), the v1.256.0 entry at `:97` (Fixed `:101-109`), and the
   v1.257.0 entry at `:69` (Added `:73-90`, Fixed `:94-95`); the upgrade section at
   `MMCA.Common/UPGRADING.md:98` (table `:106-122`, seven-step fix `:151-175`); the guide bullet at
   `MMCA.Common/AGENTS.md:146`; `IBrokerTransport.cs:25`, `:31`, `:41`; `NativePushPayloads.cs:13`,
   `:20`, `:42`; `MessageBusSettings.cs:217` (default intervals) and `:240`
   (`RedeliveryIntervalsSeconds`); `S3StorageClientFactory.cs:13`; `S3FileStorageService.cs:23`;
   `MMCA.Common.LayerEnforcement.targets:119-122` (the Cosmos-transitive note); and the CI jobs
   `aws-integration` at `MMCA.Common/.github/workflows/ci.yml:902-903` (floor 14 at `:940`) and
   `gcp-integration` at `:942-943` (floor 14 at `:987`).

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the adapters keep their calls and gates, both boundary gates still hold, and both CI tier floors
are still 14 tests. What moved is line numbers in the CHANGELOG, AGENTS and ci.yml after releases
through v1.265.1, plus one test pin the record had not named.

1. The type-level vendor rule has a fourth pin: MMCA.Common.Testing.Azure.Tests names
   `ServiceBusEmulatorFixtureBase` and asserts the type rule flags it
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/CloudVendorRulesTests.cs:21`,
   `:24`), because the assembly rule also matches any name ending in `.Azure` and so cannot catch
   that adapter entry being dropped (`:9-12`). Listed under Fixed in v1.258.0 (`MMCA.Common/CHANGELOG.md:110`).
2. Anchors re-verified against current source: the v1.255.0 entry at `MMCA.Common/CHANGELOG.md:154`
   (Added `:158-164`, Fixed `:168`, Breaking `:172-176`), the v1.256.0 entry at `:140` (Fixed
   `:144-152`), and the v1.257.0 entry at `:112` (Added `:116-133`, Fixed `:137-138`); the guide
   bullet at `MMCA.Common/AGENTS.md:147`; the CI jobs `aws-integration` at
   `MMCA.Common/.github/workflows/ci.yml:934-935` (floor 14 at `:972`) and `gcp-integration` at
   `:974-975` (floor 14 at `:1019`); and the two method anchors now named in full,
   `AwsServiceCollectionExtensions.cs:107` (`AddAwsRdsIamAuthentication`) and
   `GcpServiceCollectionExtensions.cs:90` (`AddCloudSqlIamAuthentication`).

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, both boundary gates still
hold, and every MassTransit pin still reads 8.5.12. What moved is the Azure adapter's scope (a Redis
login and managed-identity Service Bus sign-in, v1.313.0), the startup tripwires (three more
boolean gates, v1.310.0 and v1.313.0), one CI floor, and line numbers across the CHANGELOG,
UPGRADING, AGENTS, ci.yml, Directory.Packages.props and the adapter sources through v1.315.0.

1. MMCA.Common.Azure gains `AddAzureRedisEntraAuthentication(configuration)`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:201`), gated
   on `AzureRedis:EntraAuthentication:Enabled` (`:185`, `:205-211`), which puts every framework
   Redis connection on Entra token login through
   `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Redis/AzureRedisEntraAuthenticationConfigurator.cs:21`
   over Microsoft.Azure.StackExchangeRedis 3.3.1 (`MMCA.Common/Directory.Packages.props:215`,
   `MMCA.Common.Azure.csproj:38`; `MMCA.Common/CHANGELOG.md:80`).
2. The core gains a Redis sibling of the PostgreSQL hook: `IRedisConfigurationOptionsConfigurator`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/IRedisConfigurationOptionsConfigurator.cs:30`),
   registered with `AddRedisConfigurationOptionsConfigurator`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:253`;
   `MMCA.Common/CHANGELOG.md:79`). The Decision bullet on passwordless connections now names both.
3. `AddAzureServiceBusTransport()` signs in with a `DefaultAzureCredential` Entra token when
   `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is set, optionally pinned by
   `MessageBus:AzureServiceBus:ManagedIdentityClientId`
   (`AzureServiceCollectionExtensions.cs:113-122`; `Messaging/AzureServiceBusTransport.cs:67-77`;
   `MMCA.Common/CHANGELOG.md:81`).
4. `HostIntegrationTripwire` checks four boolean gates, not one:
   `AzurePostgreSql:EntraAuthentication:Enabled`, `Rds:IamAuthentication:Enabled`,
   `CloudSql:IamAuthentication:Enabled` and `AzureRedis:EntraAuthentication:Enabled`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:56`,
   `:62`, `:68`, `:74`; checks `:137-156`), with names at `HostIntegrationNames.cs:44`, `:50`,
   `:53`, `:47` and receipts at `AzureServiceCollectionExtensions.cs:175`,
   `AwsServiceCollectionExtensions.cs:137`, `GcpServiceCollectionExtensions.cs:113` and
   `AzureServiceCollectionExtensions.cs:220`. The RDS and
   Cloud SQL gates landed in v1.310.0 (`MMCA.Common/CHANGELOG.md:145`, `:149`).
5. `CloudAdapterTripwire` also fails `Passkeys:Enabled` without the passkey ceremony and
   `MachineClients:Enabled` without machine clients
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:42`,
   `:49`, `:64-75`), so the Decision no longer describes it as push-only.
6. The `aws-integration` floor is 13 tests, not 14: the broadcast-topic test went with
   `BroadcastAsync` on 2026-11-07 (`MMCA.Common/.github/workflows/ci.yml:1236-1238`, `:1245`). The
   `gcp-integration` floor stays 14 (`:1312`).
7. Anchors re-verified against current source: the v1.255.0 entry at `MMCA.Common/CHANGELOG.md:1091`
   (Added `:1095-1101`, Fixed `:1105`, Breaking `:1109-1113`), the v1.256.0 entry at `:1077` (Fixed
   `:1081-1089`), the v1.257.0 entry at `:1049` (Added `:1053-1070`, Fixed `:1074-1075`) and the
   v1.289.0 entry at `:511` (`:551`, `:567`, `:573`); the upgrade section at
   `MMCA.Common/UPGRADING.md:876` (table `:884-900`, seven-step fix `:929-953`); the guide bullet at
   `MMCA.Common/AGENTS.md:165`; the CI jobs `aws-integration` at
   `MMCA.Common/.github/workflows/ci.yml:1197` and `gcp-integration` at `:1257`; the pins at
   `MMCA.Common/Directory.Packages.props:188-193` (MassTransit family and AmazonSQS), `:194-199`
   (SqlTransport.PostgreSQL), `:232` (DataProtection.SSM) and the Google prerelease note at
   `:255-259`; `AzureServiceCollectionExtensions.cs:44`, `:86`, `:125`, `:152`, `:178`;
   `AwsServiceCollectionExtensions.cs:30`, `:51`, `:86`, `:108`, `:174`, checksum doc `:41-42`;
   `GcpServiceCollectionExtensions.cs:27`, `:49`, `:91`, `:149`, `:81-84`;
   `AzureDataProtectionExtensions.cs:54` (receipt `:71`), `AzureKeyVaultConfigurationExtensions.cs`
   receipt `:115`, `AzureMonitorExporterExtensions.cs:65` (receipt `:63`),
   `GoogleCloudDataProtectionExtensions.cs:77` (receipt `:103`); `MMCA.Common.Azure.csproj:47`
   (the Azure.Startup reference); `MMCA.Common.Azure.Startup.csproj:21-29`, `:25`, `:37`;
   `HostIntegrationTripwire.cs:87` (Validate), `:91-135`, `:94`, `:99`, `:104`, `:76-82`,
   `:158-166`, `:179-193`, `:195`, `:202-211`; `CloudAdapterTripwire.cs:32`, `:35`, `:77-82`, `:81`,
   `:24-28`, registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:244-246`;
   and `HostIntegrationTripwire` registered at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:50-52`.

## Revision (2026-12-05)
MMCA.Common v1.335.0 tightens what each cloud adapter does under failure and load. The decision is
unchanged: the core references no cloud SDK and every adapter keeps its call and gate.

1. **SQS host queues keep messages 14 days**, the SQS maximum: the topology provisioner sets
   `MessageRetentionPeriod` to 1,209,600 seconds on the host queue and its error queue when it
   creates them (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTopologyProvisioner.cs:31`, `:195`, `:202`);
   a queue that already exists keeps the attributes it was created with (`:188-189`).
2. **SNS native push sends with bounded parallelism.** `SnsNativePushSender` runs each user's registry
   lookup and publishes 16 users at a time
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsNativePushSender.cs:48`, `Parallel.ForEachAsync` at
   `:67-69`) instead of one after another.
3. **Credential and transport failures are failed Results.** The S3 store and the SNS registrar report
   an `AmazonClientException` (a credential chain that cannot resolve) as well as a service error
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsCallFailure.cs:23-25`; `SnsPushDeviceRegistrar.cs:70`, `:110`, `:145`);
   Blob storage reports `AuthenticationFailedException` (ADR-045); the FCM registrar catches the
   transport-failure set the SNS and Notification Hubs registrars use
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs:68`, `:96`, `:121`); and the
   Notification Hubs REST client wraps an unreadable success body (`JsonException`,
   `FormatException`, `XmlException`) in `NotificationHubException` as its interface promises
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/NotificationHubWireFormat.cs:241-242`,
   `NotificationHubRestClient.cs:121-124`, `:177`). The GCS client is the exception by design: it is
   built and validated at host start (ADR-045), so a missing credential fails the boot rather than
   hiding behind per-call failures.
4. **The first GCP telemetry token fetch is bounded.** `GoogleCloudTelemetryAccessToken.StartAsync`
   waits at most 10 seconds for the first token, then logs and lets the background refresh loop keep
   trying, so an unreachable metadata server no longer holds the host start
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs:45`, `:51-69`).
