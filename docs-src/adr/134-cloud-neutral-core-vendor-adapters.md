# ADR-134: Cloud-Neutral Core With Vendor Adapter Packages

## Status
Accepted (2026-10-24). The change is the MMCA.Common v1.255.0 entry of the framework changelog
(`MMCA.Common/CHANGELOG.md:1880`, Added at `:1884-1890`, Fixed at `:1894`, Breaking at `:1898-1902`) and
its upgrade section (`MMCA.Common/UPGRADING.md:1503`). It amends the records whose Azure integrations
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
Revised 2026-12-06: the broker description follows the framework's own transports after MassTransit
left in v1.316.0 (`IBrokerTransport` registers services and declares a redelivery cap, the SQS cap
shortens intervals instead of failing, headers travel in one `mmca-headers` attribute, the
PostgreSQL broker shares the configured data source including its migration), the two
MassTransit-only trade-offs are dropped, the Pub/Sub rejection is restated, the CI bullet gains the
`azure-integration` tier and the 18-test AWS floor, and anchors refreshed after v1.335.0; see
Revision (2026-12-06) at the end.
Revised 2026-12-08: the infrastructure tripwire also fails `AuditTrail:Enabled` without
`AddAuditTrail` (v1.339.0), the framework guide lists 12 required contexts rather than nine, and
anchors refreshed after v1.341.0; see Revision (2026-12-08) at the end.
Revised 2026-12-18: the framework guide lists 13 required contexts rather than 12, and anchors
refreshed after v1.346.0; see Revision (2026-12-18) at the end.

## Context
Before v1.255.0 the core packages carried the Azure SDKs themselves: MMCA.Common.Infrastructure,
MMCA.Common.Aspire, MMCA.Common.API and MMCA.Common.Testing each referenced Azure packages, and
MMCA.Common.Testing brought Testcontainers.ServiceBus, Azure.Messaging.ServiceBus and
MassTransit.Azure.ServiceBus.Core into every test project that used it (`MMCA.Common/CHANGELOG.md:1898`).
A consumer that never runs on Azure (a self-hosted deployment, or one on AWS) still restored, audited
and shipped those dependencies, and the broker selection was a closed enum, `MessageBusProvider`, so a
second cloud's transport could only be added by editing the core (`MMCA.Common/CHANGELOG.md:1899`).

The framework already had a working shape for optional vendor code. The AI boundary
([ADR-120](120-governed-chat-client-boundary.md)) keeps the provider SDKs in separate packages
(`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`) and resolves a configured provider name against
the factories those packages register, failing at boot when the name matches none
(`MMCA.Common/Source/Core/MMCA.Common.AI/Providers/AiProviderValidator.cs:6-12`, `:16`). The cloud
integrations had no equivalent: their SDKs were unconditional references of the core.

## Decision
**The core packages reference no cloud SDK. Each vendor integration ships in an adapter package that
references the core, and a host opts in with one registration call per capability.** The framework
guide states the rule (`MMCA.Common/AGENTS.md:167`).

- **Four cloud adapter packages and one test adapter.** Azure ships as two packages, the AWS and
  Google Cloud adapters as one each; the authoritative package list is `MMCA.Common/FACTS.md`
  (`MMCA.Common.Azure.Startup` at `:42`, the two Azure packages' references at `:79-80`). Every call
  is opt-in and a no-op until its gate key is set (`MMCA.Common/CHANGELOG.md:1842`, `:1847`).
  - `MMCA.Common.Azure.Startup`: the Azure start-up calls, with no EF Core or messaging
    dependency, so a gateway or any host that needs only start-up wiring takes them without EF Core,
    the broker transports, Service Bus, Notification Hubs or the Blob file storage adapter; it keeps
    the Blob SDK, because the key ring is stored in a blob
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj:4`,
    `:14-19`, `:21`, `:25`; `MMCA.Common/CHANGELOG.md:1340`, `:1356`). Key Vault as a configuration source,
    `AddAzureKeyVaultConfiguration()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs:23`, `:80`);
    the Blob plus Key Vault DataProtection key ring, `AddAzureDataProtection()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs:20`, `:54`); and
    the Azure Monitor exporter, `AddAzureMonitorExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs:12`, `:55`,
    calling `UseAzureMonitor()` at `:86`). The three types keep the `MMCA.Common.Azure` namespace
    (`MMCA.Common.Azure.Startup.csproj:5-7`). The package carries only the Key Vault configuration,
    DataProtection, Blob storage, Azure.Identity and Azure Monitor SDKs (`:21-29`, the direct
    `Azure.Storage.Blobs` reference at `:25`) and references MMCA.Common.Aspire alone, for the
    `HostIntegrationMarker` receipt (`:33`), which brings that package's RabbitMQ, Npgsql,
    SQLite, SqlClient and Redis driver references (for its own health checks) with it
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/MMCA.Common.Aspire.csproj:28-48`); the `EnforceAzureStartupBoundary`
    build target holds it to an allow-list of MMCA.Common.Aspire and MMCA.Common.Shared
    (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:320-339`).
  - `MMCA.Common.Azure`: references MMCA.Common.Azure.Startup, so a host on the full adapter still
    gets the three start-up calls
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj:39`). It carries no type
    forwards for the three moved types, so a host compiled against an older `MMCA.Common.Azure` binary
    is rebuilt to resolve them in `MMCA.Common.Azure.Startup` (`MMCA.Common/CHANGELOG.md:432`;
    `MMCA.Common/UPGRADING.md:387`).
    What stays here is everything beyond start-up: Blob file storage,
    `AddAzureBlobFileStorage(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:44`); Notification
    Hubs native push, `AddAzureNotificationHubsPush(configuration)` (`:97`); the Service Bus
    transport, `AddAzureServiceBusTransport()` (`:156`), which signs in with a `DefaultAzureCredential`
    Entra token when `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is set (pinned to
    `MessageBus:AzureServiceBus:ManagedIdentityClientId` when that is set), so the namespace can run
    with shared access keys off, and otherwise resolves a connection string (`:142-153`;
    enforced at `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:67-77`;
    `MMCA.Common/CHANGELOG.md:870`); Entra token login for Azure Database
    for PostgreSQL, `AddAzurePostgreSqlEntraAuthentication(configuration)` (`:183`), gated on the
    boolean `AzurePostgreSql:EntraAuthentication:Enabled` (`:161`, `:187-193`; section at
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationSettings.cs:13`);
    and Entra token login for Azure Cache for Redis and Azure Managed Redis,
    `AddAzureRedisEntraAuthentication(configuration)` (`:232`), gated on the boolean
    `AzureRedis:EntraAuthentication:Enabled` (`:216`, `:236-242`).
    The PostgreSQL login is one more configurator registered through `AddNpgsqlDataSourceConfigurator`
    (`AzureServiceCollectionExtensions.cs:209`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationConfigurator.cs:23`):
    Npgsql's periodic password provider sends a `DefaultAzureCredential` token for the
    `https://ossrdbms-aad.database.windows.net/.default` scope (`AzureServiceCollectionExtensions.cs:160-166`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlAccessTokenSource.cs:15`),
    refreshed every four minutes (`AzurePostgreSqlEntraAuthenticationConfigurator.cs:26`), and a
    configured PostgreSQL connection string that does not require TLS fails registration, because the
    token travels as the password (`AzureServiceCollectionExtensions.cs:169-172`, `:195-197`). It has
    not been tried against a live Azure Database for PostgreSQL server. The Redis login is a
    configurator registered through the core `AddRedisConfigurationOptionsConfigurator`
    (`AzureServiceCollectionExtensions.cs:254-255`;
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Redis/AzureRedisEntraAuthenticationConfigurator.cs:21`)
    over Microsoft.Azure.StackExchangeRedis (`MMCA.Common.Azure.csproj:34`;
    `MMCA.Common/Directory.Packages.props:190`), which re-authenticates open connections before each
    token expires; a Redis connection string that carries a password or sets `ssl=false` fails when
    its connection is configured (`AzureServiceCollectionExtensions.cs:225-227`;
    `AzureRedisEntraAuthenticationConfigurator.cs:45-60`;
    `MMCA.Common/CHANGELOG.md:869`). The Entra ID SQL
    authentication provider (`Microsoft.Data.SqlClient.Extensions.Azure`,
    `MMCA.Common.Azure.csproj:31`) arrives by referencing the package, with no call
    (`MMCA.Common/CHANGELOG.md:1884`).
  - `MMCA.Common.Aws`: S3-compatible storage, `AddS3FileStorage(configuration)`, and the SQS/SNS
    transport, `AddAmazonSqsTransport()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:30`, `:51`, `:86`);
    Secrets Manager as a configuration source, `AddAwsSecretsManagerConfiguration()`, reading the
    `SecretsManager` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs:26`,
    `:83`); the S3 key ring, `AddAwsDataProtection()`, one object written by the framework's own repository,
    gated on `DataProtection:S3ObjectUri` with an optional `DataProtection:KmsKeyId` selecting SSE-KMS
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsDataProtectionExtensions.cs:70`, `:23`, `:24`;
    no DataProtection package, only `AWSSDK.S3`; [ADR-069](069-shared-data-protection-key-ring.md)
    Amendment (2026-11-24)); SNS mobile
    push with a DynamoDB installation registry, `AddAmazonSnsPush(configuration)`
    (`AwsServiceCollectionExtensions.cs:174`; `MMCA.Common/CHANGELOG.md:1845`); and RDS / Aurora IAM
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
  - `MMCA.Common.Gcp`, over Application Default Credentials throughout (`MMCA.Common/CHANGELOG.md:1847`):
    Cloud Storage, `AddGoogleCloudStorage(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:27`, `:50`), gated
    on `FileStorage:GcsBucket`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Storage/GcsFileStorageSettings.cs:15`, `:18`); Secret
    Manager as a configuration source, `AddGoogleSecretManagerConfiguration()`, reading the
    `GoogleSecretManager` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs:26`,
    `:83`); the key ring in one Cloud Storage object, `AddGoogleCloudDataProtection()`, gated on
    `DataProtection:GcsObjectUri` with optional Cloud KMS encryption at `DataProtection:GcpKmsKeyName`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs:24`, `:37`,
    `:42`, `:77`);
    FCM HTTP v1 push with a Firestore installation registry, `AddFirebaseCloudMessagingPush(configuration)`
    (`GcpServiceCollectionExtensions.cs:157`), which accepts FCM registration tokens only
    (`MMCA.Common/CHANGELOG.md:1851`); Cloud SQL IAM authentication for PostgreSQL,
    `AddCloudSqlIamAuthentication(configuration)` (`GcpServiceCollectionExtensions.cs:99`), gated on the `CloudSql:IamAuthentication`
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
    (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:57`).
- **Configuration sections and keys are unchanged.** Only the call and the type names moved; no shim
  or `[Obsolete]` alias is left in the core (`MMCA.Common/CHANGELOG.md:1898`). Each adapter binds the
  section the core used: Blob storage and S3 both read `FileStorage`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3StorageClientFactory.cs:13`), and the
  Notification Hubs registration keeps the `NativePush` gate of `Enabled` plus a connection string and
  hub name (`AzureServiceCollectionExtensions.cs:105-110`).
- **The message bus provider is a string resolved against registered transports.**
  `MessageBusSettings.Provider` is a `string` defaulting to `InProcess`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:26`), and the
  built-in names are the `MessageBusProviders` constants `InProcess`, `RabbitMq` and `PostgreSql`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs:10`,
  `:16`, `:19`, `:28`). The extension point is `IBrokerTransport`: a `Name`, a
  `MaxRedeliveryDelay` (`null` when the broker has no delay cap) and
  `Register(IServiceCollection, BrokerTransportContext)`, which registers the transport's publisher
  and hosted receiver
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:29`,
  `:36`, `:53`; `BrokerTransportContext.cs:11`), registered through `AddBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:208`, added as
  an enumerable singleton at `:217`). `AddBrokerMessaging` (`:66`) returns early for `InProcess`
  (`:75-78`), otherwise resolves the transport by name (`:87`, `ResolveBrokerTransport` at `:233`, with
  RabbitMQ and PostgreSQL built in at `:235-243`) and calls its `Register` (`:186`). A name
  with no registered transport throws there, naming the adapter package and call for the two known
  adapter names, `AzureServiceBus` and `AmazonSqs` (`MessageBusProviders.cs:35-40`;
  `DependencyInjection.Messaging.cs:257-265`). A transport only moves bytes: the topology, the wire
  format, the receive pipeline (origin restore, inbox, retry, redelivery and dead-letter decisions),
  the outbox-only publish path and the tracing are framework code, the same on every broker, with
  one exception: the PostgreSQL receiver's own delivery limit for a row claimed too often without a
  decision (`IBrokerTransport.cs:8-15`), with one `IBrokerReceivePipeline` registered at
  `DependencyInjection.Messaging.cs:125-135`. `BrokerTransportPolicies`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs:18`)
  holds the shared pure functions: the in-process retry delay, `RetryDelay` (`:38`), and the
  second-level redelivery intervals, `BuildRedeliveryIntervals` (`:63`, and `:76` clamped to the
  transport's `MaxRedeliveryDelay`). Backpressure is no policy there: each transport reads
  `PrefetchCount` and `ConcurrentMessageLimit` directly (`:7-9`).
- **A broker that needs only a database is built in: `PostgreSql`.** `PostgreSqlBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:40`,
  `Name` at `:59`) keeps subscriptions, queued messages and dead letters in three tables of one
  PostgreSQL database, written on Npgsql against the same `IBrokerTransport` contract an adapter
  implements, so any PostgreSQL is the broker, which is why it is core rather than an adapter
  (`PostgreSqlBrokerTransport.cs:11-17`). It is the broker for Google Cloud, for which the
  framework ships no Pub/Sub transport (see Alternatives rejected). The `MessageBus:PostgreSql` section
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSettings.cs:11`)
  carries `Schema` and `Role` (`:21`, `:28`; both default `transport`, `:14`) and
  `MigrateOnStartup`, default `true` (`:36`). A redelivery pushes the row's `visible_after` out, so
  there is no delay cap (`PostgreSqlBrokerTransport.cs:21-23`; `MaxRedeliveryDelay` is `null` at
  `:62`), and a consuming host also runs `PostgreSqlDeadLetterCleanupService` over its queue's dead
  letters (`:31-32`).
- **Passwordless PostgreSQL goes through one cloud-neutral hook, and Redis through a sibling.**
  `INpgsqlDataSourceConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs:23`,
  `Configure(NpgsqlDataSourceBuilder)` at `:27`) is registered with `AddNpgsqlDataSourceConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Persistence.cs:24`, as an
  enumerable at `:28`), which switches PostgreSQL onto one shared `NpgsqlDataSource` per connection
  string (`:32-34`) for the contexts, the readiness check and the `PostgreSql` broker alike, the
  broker's startup schema migration included (`PostgreSqlBrokerTransport.cs:35-37`, the message
  store built on the shared data source at `:120-122`). With none registered the raw connection string path is
  unchanged (`INpgsqlDataSourceConfigurator.cs:12-13`). `AddAwsRdsIamAuthentication` and
  `AddCloudSqlIamAuthentication` are both configurators behind this hook (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs:21`,
  `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs:23`).
  The Redis twin is `IRedisConfigurationOptionsConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/IRedisConfigurationOptionsConfigurator.cs:29`),
  registered with `AddRedisConfigurationOptionsConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs:291`): it
  adjusts the StackExchange.Redis `ConfigurationOptions` of every Redis connection the framework
  opens (the distributed cache, the Redis client, the output cache, the SignalR backplane and the
  Redis health check), and with none registered each connection is built from its connection string
  unchanged (`MMCA.Common/CHANGELOG.md:868`). `AddAzureRedisEntraAuthentication` is its one
  configurator today.
- **The push payload builders are core.** `NativePushPayloads`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NativePushPayloads.cs:13`,
  `BuildFcmV1Payload` at `:20`, `BuildApnsPayload` at `:42`) is public and called by the
  Notification Hubs sender
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs:35-36`)
  and the SNS message builder (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushMessage.cs:29-30`);
  the FCM adapter maps the same fields onto FirebaseAdmin's typed `Message`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushMessage.cs:7-9`).
- **OTLP is the only built-in exporter.** `AddServiceDefaults()` turns on `UseOtlpExporter()` when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs:220`, `:224`). Azure Monitor
  is the adapter call `AddAzureMonitorExporter()`, which throws when it runs before
  `AddServiceDefaults()` because the framework's outbox and probe filter processors must be registered
  ahead of the exporter (`AzureMonitorExporterExtensions.cs:63-64`; `Extensions.Telemetry.cs:171`;
  `MMCA.Common/CHANGELOG.md:1900`).
- **Startup tripwires fail fast when vendor configuration exists without its adapter.** Two
  `IValidateOptions` validators run under `ValidateOnStart`, before any hosted service starts.
  `CloudAdapterTripwire`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:34`,
  registered by `AddInfrastructure` at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:289-291`) fails
  `NativePush:Enabled=true` whose `INativePushSender` is still the null default (`:37`, `:89-94`),
  naming the call of each of the three push adapters (`:93`). The same validator also fails
  `Passkeys:Enabled` without the passkey ceremony, `MachineClients:Enabled` without machine
  clients (`:44`, `:51`, `:74-85`) and, since v1.339.0, `AuditTrail:Enabled` without
  `AddAuditTrail` (`:59`, `:87`; `MMCA.Common/CHANGELOG.md:179`), so it is not cloud-only. A
  tripwire fires only on a key that declares intent, so a `FileStorage` section, which is routinely
  shared across a solution's services, is deliberately not checked (`:26-30`); a host that lost its
  storage adapter fails each upload with `FileStorage.NotConfigured` instead (v1.256.0,
  `MMCA.Common/CHANGELOG.md:1870-1878`).
  `HostIntegrationTripwire`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:15`, `:87`,
  registered by `AddServiceDefaults()` at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:65-67`)
  checks one gate key per host-level adapter call: `APPLICATIONINSIGHTS_CONNECTION_STRING`,
  `KeyVault:Uri` and `DataProtection:BlobStorageUri` (`:20`, `:23`, `:26`), `SecretsManager:NamePrefix`,
  `DataProtection:S3ObjectUri` and `AwsTelemetry:Region` (`:29`, `:32`, `:49`), and
  `GoogleSecretManager:NamePrefix`, `DataProtection:GcsObjectUri` and `GoogleCloudTelemetry:ProjectId`
  (`:40`, `:43`, `:46`; the checks at `:91-135`), against the `HostIntegrationMarker` each adapter call
  registers
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationMarker.cs:10`,
  names at `HostIntegrationNames.cs:17`, `:20`, `:23`, `:26`, `:29`, `:32`, `:35`, `:38`, `:41`; registered at
  `AzureKeyVaultConfigurationExtensions.cs:115`, `AzureDataProtectionExtensions.cs:71`,
  `AzureMonitorExporterExtensions.cs:76`, `AwsSecretsManagerConfigurationExtensions.cs:126`,
  `AwsDataProtectionExtensions.cs:88`, `AwsTelemetryExporterExtensions.cs:122`,
  `GoogleSecretManagerConfigurationExtensions.cs:117`, `GoogleCloudDataProtectionExtensions.cs:103`,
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
  `AzureServiceCollectionExtensions.cs:206`, `AwsServiceCollectionExtensions.cs:137`,
  `GcpServiceCollectionExtensions.cs:121` and `AzureServiceCollectionExtensions.cs:251`). It also fails a host that sets more than
  one of the three key-ring gates, since two rings split cookies across replicas
  (`HostIntegrationTripwire.cs:76-82`, `:158-166`). A section holding only blank placeholders stays
  silent (`:195`).
- **The boundary is gated twice, matched on package id.** The `EnforceCloudVendorBoundary` build target
  fails a core project whose `PackageReference` is an Azure, AWS or Google Cloud package (an
  `Azure.*`, `Microsoft.Azure.*`, `AWSSDK.*` or `Google.*` id, `FirebaseAdmin` or `Grpc.Auth`), a
  retired MassTransit vendor transport id (still refused), or whose `ProjectReference` names an
  adapter project, `MMCA.Common.Gcp` and `MMCA.Common.Azure.Startup` included
  (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:133-138`, adapters at `:153`,
  target at `:155`, patterns at `:162-172`, adapter references at `:173-174`, errors at `:176-177`
  and `:178-179`). `CloudVendorIsolationTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs:16`)
  fails a core assembly that names a vendor type or references a vendor or adapter assembly
  (`:28-30`, `:32-34`), against the namespace roots `Azure`, `Microsoft.Azure`, `Amazon`, `Google`,
  `FirebaseAdmin` and `Grpc.Auth` plus the vendor transports and adapters
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs:32-43`,
  the retired MassTransit vendor transports still listed at `:38-39`)
  and the matching assembly-name prefixes (through `:64`, MassTransit at `:59-60`). The
  `MMCA.Common.Azure` entries (`:40`, `:61`)
  also cover MMCA.Common.Azure.Startup, whose types keep that namespace
  (`MMCA.Common.Azure.Startup.csproj:7`) and whose assembly name starts with that prefix. The roots
  carry no trailing dot because the rule engine matches whole namespace segments and an entry ending in a
  dot matches nothing (`ArchitectureRules.CloudVendors.cs:30-31`); each cloud adapter test project (Azure, Aws, Gcp) pins that with a `CloudVendorRulesTests` case naming its own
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
  (`MMCA.Common.LayerEnforcement.targets:142-149`, exemptions at `:159-160`;
  `CloudVendorIsolationTestsBase.cs:21-26`). Neither the Google Cloud additions nor
  MMCA.Common.Azure.Startup added an exemption.
- **The composed service host takes vendor calls only as callbacks.** MMCA.Common.ServiceHost
  references API, Aspire and Grpc and takes no package reference of its own
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MMCA.Common.ServiceHost.csproj:10-12`, `:18-20`);
  `EnforceCloudVendorBoundary` covers it like any core project (`MMCA.Common.LayerEnforcement.targets:298-299`).
  A host passes its vendor registrations into `AddMmcaServiceHost` through `MmcaServiceHostOptions`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs:12`, `:16`):
  `ConfigureConfigurationSources` runs first, for Key Vault for example (`:62-66`);
  `AfterServiceDefaults` runs right after `AddServiceDefaults()`, for an exporter such as Azure
  Monitor and the shared key ring (`:68-72`); and `RegisterBrokerTransports` runs immediately before
  the application pipeline, for the Service Bus transport for example (`:80-84`).
- **S3-compatible, not S3-only.** `AddS3FileStorage` targets Amazon S3, Cloudflare R2, MinIO and the
  GCS XML API from one `FileStorage` section (`MMCA.Common/CHANGELOG.md:1885`;
  `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3FileStorageSettings.cs:13`,
  `S3FileStorageService.cs:23`). Request checksum calculation and response checksum validation both
  default to `WHEN_REQUIRED` rather than the AWS SDK default
  (`S3FileStorageSettings.cs:59`, `:65`, `:72`; `AwsServiceCollectionExtensions.cs:41-42`), the posture
  that keeps the non-AWS stores working. The native Google adapter reads its own `Gcs`-prefixed keys
  of the same section, so the two never collide (`MMCA.Common/CHANGELOG.md:1848`).
- **The SQS transport works within SQS limits.** `AmazonSqsTransport`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:40`) registers under
  the provider name `AmazonSqs` (`:43`) and runs on the AWS SDK SQS and SNS clients alone
  (`:13-16`). SQS caps a message delay at 900 seconds (`MaxDelaySeconds`, `:46`), which the
  transport declares as its `MaxRedeliveryDelay` (`:65`); the receive pipeline shortens every
  second-level redelivery interval to that cap (`:28-30`; `BrokerTransportPolicies.cs:76-85`), so a
  configured interval over 900 seconds is shortened rather than refused. Every framework header
  travels packed into one SNS/SQS message attribute, `mmca-headers`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsMessageMapping.cs:13-22`;
  `AmazonSqsTransport.cs:24-25`), so a fully stamped message never meets the 10-attribute cap.
- **The adapters are exercised against real infrastructure.** The `aws-integration` CI job runs
  MMCA.Common.Aws against LocalStack through Testcontainers
  (`MMCA.Common/.github/workflows/ci.yml:1308`, test run with a floor of 18 tests at `:1356`, the
  per-area count stated at `:1347-1349`), the `gcp-integration` job runs MMCA.Common.Gcp against
  fake-gcs-server and the Firestore emulator (`:1368`, floor of 14 at `:1422`), and the
  `azure-integration` job runs the Service Bus emulator tier (`:1434`, floor of 6 at `:1482`); none
  is a required check (`MMCA.Common/AGENTS.md:38`; the 13 required contexts are listed at `:39`).
  The PostgreSQL tier covers a periodic password provider and the `PostgreSql` broker
  (`MMCA.Common/CHANGELOG.md:1859`).

## Rationale
- **A broker that needs a database, not a cloud service, belongs in the core.** The PostgreSQL
  transport runs on any PostgreSQL, managed or self-hosted (`PostgreSqlBrokerTransport.cs:11-17`), so putting it
  in MMCA.Common.Gcp would have hidden a cloud-neutral broker behind one vendor's package.
- **A consumer pays only for the cloud it runs on.** With the SDKs in adapters, a self-hosted or AWS
  deployment restores, audits and ships no Azure package, and an Azure deployment carries no AWS one.
- **The AI provider shape already worked.** Optional vendor code in its own package, selected by name
  and refused at boot when the name has no registration (`AiProviderValidator.cs:6-12`), is the model
  the cloud adapters follow, so a reader of one boundary already knows the other.
- **A string provider is open to extension without editing the core.** A closed enum forced every new
  transport into MMCA.Common.Infrastructure; `IBrokerTransport` lets an adapter add one, and
  because a transport only moves bytes, the framework receive pipeline and `BrokerTransportPolicies`
  keep retry, redelivery and dead-letter decisions identical across all of them, save the
  PostgreSQL receiver's delivery limit (`IBrokerTransport.cs:8-15`).
- **Unchanged configuration keeps the move to code.** A deployment's environment variables, Bicep and
  Key Vault names stay as they are; only the package reference and the registration calls change.
- **Silent degradation is the failure mode the tripwires remove.** Before the move, the core wired
  each integration itself. After it, a host that keeps its configuration but loses the call would
  otherwise start with the null storage, the null push sender, no telemetry export, no vault secrets
  or a per-replica key ring. Failing startup with the call named turns that into a deploy-time error.

## Trade-offs
- **Every Azure host gains calls it did not need before.** `AddAzureMonitorExporter()` after
  `AddServiceDefaults()` and `AddAzureServiceBusTransport()` before `AddBrokerMessaging` are new, and
  the Key Vault, DataProtection and push calls are renamed (`MMCA.Common/UPGRADING.md:1503`).
- **Registration order matters in two places.** The exporter must follow `AddServiceDefaults()`
  (`AzureMonitorExporterExtensions.cs:63-64`), and an adapter transport must be registered before
  `AddBrokerMessaging` resolves it (`DependencyInjection.Messaging.cs:201-202`, `:87`).
- **The Cosmos engine still brings an Azure assembly into Infrastructure.** `Microsoft.Azure.Cosmos`
  arrives transitively through `Microsoft.EntityFrameworkCore.Cosmos`, so the core is cloud-neutral in
  its cloud-service integrations, not free of every Azure assembly
  (`MMCA.Common.LayerEnforcement.targets:144-147`).
- **SQS redelivery is shorter than the framework default.** The framework default is
  `[60, 600, 3600]` (`MessageBusSettings.cs:197`); SQS cannot delay an hour, so the pipeline clamps
  that list to `[60, 600, 900]` (`AmazonSqsTransport.cs:65`; `BrokerTransportPolicies.cs:76-85`).
- **The cloud integration tiers are not required checks.** A regression in MMCA.Common.Aws,
  MMCA.Common.Gcp or the Service Bus transport shows as a red `aws-integration`, `gcp-integration`
  or `azure-integration` job without blocking a merge (`MMCA.Common/CHANGELOG.md:1854`, `:1890`;
  `MMCA.Common/AGENTS.md:38`).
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
  so an iOS client registers an FCM token (`MMCA.Common/CHANGELOG.md:1851`).
- **Neither managed SQL Server offers IAM database authentication.** RDS for SQL Server keeps a password connection
  string loaded from Secrets Manager (`MMCA.Common/CHANGELOG.md:1846`); Cloud SQL for SQL Server (`:1852`)
  takes either a password connection string from Secret Manager or, on SQL Server 2022 and later, Entra
  ID through MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:89-91`).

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
  `MMCA.Common.LayerEnforcement.targets:320-326`). The split is by host shape, not by capability:
  the rest of the Azure adapter stays one package, and so does every other cloud.

Weighed and rejected on 2026-10-25.
- **A Google Pub/Sub transport.** It would give Google Cloud a native broker. When it was weighed,
  no MassTransit v8 Pub/Sub transport existed (`MMCA.Common/CHANGELOG.md:1855`); that reason no
  longer separates it from the others, since the framework now owns every transport over the vendor
  SDKs behind one receive pipeline (`IBrokerTransport.cs:8-20`;
  [ADR-118](118-message-transport-library-policy.md)). The rejection rests on the `PostgreSql`
  provider already giving Google Cloud a broker on Cloud SQL, so a Pub/Sub transport would be one
  more transport to own and keep at parity for a capability the provider already covers. Revisit
  when a Google Cloud host needs a broker that Cloud SQL cannot serve.
- **MassTransit v9 for a wider transport set.** v9 is commercial with a runtime licence key, which
  [ADR-118](118-message-transport-library-policy.md) rejects. The option is closed: MassTransit left
  the framework in v1.316.0 (`MMCA.Common/CHANGELOG.md:756`) and `DependencyVersionTests` fails the
  build on any `MassTransit*` pin (`MMCA.Common/Directory.Packages.props:172-175`).
- **Google's own DataProtection packages.** They are prerelease only, and a stable package cannot
  depend on a prerelease (NU5104), so the key-ring repository and the Cloud KMS encryptor are the
  framework's own (`MMCA.Common/CHANGELOG.md:1850`; `MMCA.Common/Directory.Packages.props:229-233`).
  Revisit when Google publishes a stable release.
- **Exporting Google Cloud metrics without a collector.** The Telemetry API caps a metric request at
  200 data points and the OpenTelemetry .NET SDK offers no supported way to split one metric's points
  across requests, so a host with more than 200 time series would have whole batches rejected
  (`GoogleCloudTelemetryExporterExtensions.cs:78-81`). Revisit when the SDK can split a metric or the
  API cap rises.
- **The PostgreSQL transport inside MMCA.Common.Gcp.** It would keep the core free of one more
  package, but the transport needs only a database and works on any PostgreSQL
  (`PostgreSqlBrokerTransport.cs:11-17`), so an AWS, Azure or self-hosted consumer would have to
  reference the Google adapter to use it. Revisit if the transport ever needs a Google SDK.

## Consequences
- **The change is breaking.** The renames, moved types and new calls are mapped once in
  `MMCA.Common/UPGRADING.md:1503` (the old-to-new table at `:1511` and the seven-step fix per host
  at `:1558-1580`) rather than restated here; `Microsoft.Data.SqlClient.Extensions.Azure` now arrives only through
  MMCA.Common.Azure, so any process whose SQL connection string uses `Authentication=Active Directory
  ...` references that package (`MMCA.Common/CHANGELOG.md:1898`).
- **A configured redelivery list now replaces the default.** Making the provider a string came with
  `RedeliveryIntervalsSeconds` becoming `null` when unconfigured
  (`MessageBusSettings.cs:220`), which fixes the binder appending a configured list to the old
  initializer, so `[0]` turns second-level redelivery off as documented
  (`BrokerTransportPolicies.cs:56-59`, `:82-85`; `MMCA.Common/CHANGELOG.md:1894`).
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

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, and both boundary gates
still hold. What moved is the broker description, which still described MassTransit mechanics after
MassTransit left the framework in v1.316.0 (`MMCA.Common/CHANGELOG.md:577`; no messaging library is
pinned, `MMCA.Common/Directory.Packages.props:164-167`), one CI floor and a new CI tier, and line
numbers across the CHANGELOG, UPGRADING, AGENTS, ci.yml and the adapter sources through v1.335.0.

1. `IBrokerTransport` is a `Name`, a `MaxRedeliveryDelay` and
   `Register(IServiceCollection, BrokerTransportContext)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:29`,
   `:36`, `:53`), and `AddBrokerMessaging` calls `Register`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:167`). A
   transport only moves bytes; topology, wire format and the retry, redelivery and dead-letter
   decisions are the framework receive pipeline's, except the PostgreSQL receiver's delivery limit
   for a row claimed too often without a decision (`IBrokerTransport.cs:8-15`;
   `DependencyInjection.Messaging.cs:117-124`).
2. `BrokerTransportPolicies` holds the shared delay functions, `RetryDelay` and
   `BuildRedeliveryIntervals`, the latter clamped to a transport's delay cap
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs:38`,
   `:63`, `:76`), plus the internal 30-second `SettleFailureBackoff` (`:27`); transports read `PrefetchCount` and `ConcurrentMessageLimit` directly (`:7-9`). The
   Decision and Rationale bullets are corrected.
3. The `PostgreSql` broker is framework code on Npgsql under `Transports/PostgreSql/`
   (`PostgreSqlBrokerTransport.cs:11-17`, `:40`, `Name` at `:59`, no delay cap at `:62`), with
   `Schema`, `Role` and `MigrateOnStartup` at `PostgreSqlTransportSettings.cs:21`, `:28`, `:36` and a
   dead-letter cleanup service (`PostgreSqlBrokerTransport.cs:31-32`). With an
   `INpgsqlDataSourceConfigurator` registered it runs on the shared data source, the startup
   migration included (`:35-37`, `:120-122`), so the trade-off that an IAM-only broker database
   cannot migrate at startup is dropped, as is the trade-off that every consumer restores the SQL
   transport and Dapper.
4. `AmazonSqsTransport` declares the 900-second SQS cap as its `MaxRedeliveryDelay`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:46`, `:65`), and the
   pipeline shortens a longer interval to it instead of failing registration (`:28-30`), so the
   effective SQS default is `[60, 600, 900]`, the framework default
   (`MessageBusSettings.cs:197`) clamped. Headers travel in one `mmca-headers` message attribute
   (`AmazonSqsMessageMapping.cs:13-22`).
5. The Google Pub/Sub rejection no longer rests on MassTransit lacking a Pub/Sub transport; it rests
   on the `PostgreSql` provider already serving Google Cloud on Cloud SQL. The MassTransit v9 entry
   is recorded as closed. The 2026-10-25 Status sentence keeps its original wording.
6. The `aws-integration` floor is 18 tests (`MMCA.Common/.github/workflows/ci.yml:1344`, count at
   `:1335-1337`), and a third cloud tier, `azure-integration`, runs the Service Bus emulator
   (`:1422`, floor 6 at `:1470`); none of the three is a required check.
7. Anchors re-verified against current source: the v1.255.0 entry at `MMCA.Common/CHANGELOG.md:1703`
   (body `:1707-1723`), v1.256.0 at `:1689`, v1.257.0 at `:1661` (body `:1665-1682`), v1.289.0 at
   `:1123`, v1.313.0 at `:658` (`:691-693`), v1.329.0 at `:251` and v1.335.0 at `:63`; the upgrade
   sections at `MMCA.Common/UPGRADING.md:1244` and `:128`; the guide bullet at
   `MMCA.Common/AGENTS.md:166`; `AzureServiceCollectionExtensions.cs:97`, `:105-110`, `:156`, `:183`,
   `:206`, `:209`, `:232`, `:251`, `:254`; `MMCA.Common.Azure.csproj:31`, `:34`, `:39`;
   `MMCA.Common/Directory.Packages.props:182`; `GcpServiceCollectionExtensions.cs:50`, `:89-91`,
   `:99`, `:121`, `:157`; `HostIntegrationTripwire.cs:49`; receipts
   `AzureMonitorExporterExtensions.cs:76`, `AwsSecretsManagerConfigurationExtensions.cs:126`,
   `AwsDataProtectionExtensions.cs:88`, `GoogleSecretManagerConfigurationExtensions.cs:117`;
   `AzureMonitorExporterExtensions.cs:55`, `:63-64`, `:86`; `IRedisConfigurationOptionsConfigurator.cs:29`;
   `DependencyInjection.Caching.cs:291`; `MessageBusSettings.cs:26`, `:220`;
   `MessageBusProviders.cs:28`, `:35-40`; `ServiceBusEmulatorFixtureBase.cs:57`;
   `MMCA.Common.LayerEnforcement.targets:155`, `:159-160`, `:142-149`, `:298-299`, `:320-339`, `:320-326`;
   `MMCA.Common/Directory.Packages.props:221-226`; `MMCA.Common/AGENTS.md:37-38`; and
   `ArchitectureRules.CloudVendors.cs:40`, `:61`.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, both boundary gates still
hold, and the three cloud CI floors are still 18, 14 and 6 tests. What moved is one more
infrastructure tripwire check (v1.339.0), the count of required contexts the framework guide
lists, and line numbers across the CHANGELOG, UPGRADING, AGENTS, ci.yml, Directory.Packages.props
and several core sources through v1.341.0.

1. `CloudAdapterTripwire` also fails `AuditTrail:Enabled` when `AddAuditTrail` was never called,
   since an enabled section without the call writes no change history and raises no error
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs:53-59`,
   the check at `:87`; `MMCA.Common/CHANGELOG.md:71`; `MMCA.Common/UPGRADING.md:107`). The Decision's
   tripwire bullet names it beside passkeys and machine clients.
2. The framework guide lists 12 required contexts, not nine; the three cloud tiers are still not
   among them (`MMCA.Common/AGENTS.md:38`, `:39`). The Decision's CI bullet is corrected.
3. Anchors re-verified against current source: the v1.255.0 entry at `MMCA.Common/CHANGELOG.md:1772`
   (body `:1776-1792`), v1.256.0 at `:1758` (`:1762-1770`), v1.257.0 at `:1730` (body
   `:1734-1751`), v1.289.0 at `:1192` (`:1232`, `:1248`), v1.313.0 at `:727` (`:760-762`), v1.316.0
   at `:646`, v1.329.0 at `:320` and v1.335.0 at `:132`; the upgrade sections at
   `MMCA.Common/UPGRADING.md:1323` (table `:1331`, seven-step fix `:1378-1400`) and `:207`; the
   guide bullet at `MMCA.Common/AGENTS.md:167`; the CI jobs `aws-integration` at
   `MMCA.Common/.github/workflows/ci.yml:1308` (floor 18 at `:1356`, count at `:1347-1349`),
   `gcp-integration` at `:1368` (floor 14 at `:1422`) and `azure-integration` at `:1434` (floor 6
   at `:1482`); `MMCA.Common/Directory.Packages.props:166-169` (no messaging library pinned),
   `:184` (Microsoft.Azure.StackExchangeRedis) and `:223-227` (the Google prerelease note);
   `CloudAdapterTripwire.cs:34`, `:37`, `:44`, `:51`, `:74-85`, `:89-94`, `:93`, `:26-30`,
   registered at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:289-291`;
   `HostIntegrationTripwire` registered at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs:65-67`; the driver references at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/MMCA.Common.Aspire.csproj:26-46`; and
   `Extensions.Telemetry.cs:220`, `:224` (the OTLP exporter) and `:171` (the outbox filter
   processor).

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, both startup tripwires
check the same keys, both boundary gates still hold, and the three cloud CI floors are still 18, 14
and 6 tests. What moved is the count of required contexts the framework guide lists, and line
numbers in the CHANGELOG, UPGRADING, Directory.Packages.props, MMCA.Common.Aspire.csproj and the
broker registration through v1.346.0, plus a few anchors that earlier refreshes had left stale.

1. The framework guide lists 13 required contexts, not 12; the added one is `coverage-risk`, and the
   three cloud tiers are still not among them (`MMCA.Common/AGENTS.md:38`, `:39`). The Decision's CI
   bullet is corrected.
2. Anchors re-verified against current source: the v1.255.0 entry at `MMCA.Common/CHANGELOG.md:1880`
   (Added `:1884-1890`, Fixed `:1894`, Breaking `:1898-1902`), v1.256.0 at `:1866` (`:1870-1878`),
   v1.257.0 at `:1838` (body `:1842-1859`), v1.289.0 at `:1300` (`:1340`, `:1356`), v1.313.0 at
   `:835` (`:868-870`), v1.316.0 at `:754` (`:756`), v1.329.0 at `:428` (`:432`) and v1.339.0 at
   `:133` (`:179`); the upgrade sections at `MMCA.Common/UPGRADING.md:1503` (table `:1511`,
   seven-step fix `:1558-1580`) and `:387`; `MMCA.Common/Directory.Packages.props:172-175` (no
   messaging library pinned), `:190` (Microsoft.Azure.StackExchangeRedis) and `:229-233` (the Google
   prerelease note);
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:66`
   (`AddBrokerMessaging`), `:75-78`, `:87`, `:125-135` (the receive pipeline), `:186`, `:201-202`,
   `:208` (`AddBrokerTransport`), `:217`, `:233` (`ResolveBrokerTransport`), `:235-243` and
   `:257-265`; `BrokerTransportContext.cs:11`; `AwsSecretsManagerConfigurationExtensions.cs:26`,
   `:83`; `GoogleSecretManagerConfigurationExtensions.cs:26`, `:83`;
   `AzureNotificationHubNativePushSender.cs:35-36`; `MMCA.Common.Azure.Startup.csproj:33` (the Aspire
   reference); `ArchitectureRules.CloudVendors.cs:30-31` (an entry ending in a dot matches nothing);
   and the driver references at
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/MMCA.Common.Aspire.csproj:28-48`.
