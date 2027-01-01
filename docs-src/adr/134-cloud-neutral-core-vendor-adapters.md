# ADR-134: Cloud-Neutral Core With Vendor Adapter Packages

## Status
Accepted (2026-10-24). The change is the MMCA.Common v1.255.0 entry of the framework changelog
(`MMCA.Common/CHANGELOG.md`, Added, Fixed, Breaking) and
its upgrade section (`MMCA.Common/UPGRADING.md`). It amends the records whose Azure integrations
moved: [ADR-041](041-observability-and-telemetry.md), [ADR-044](044-native-push-delivery.md),
[ADR-045](045-managed-file-storage-and-avatars.md), [ADR-061](061-runtime-secret-management.md),
[ADR-066](066-broker-transport-selection.md), [ADR-069](069-shared-data-protection-key-ring.md),
[ADR-015](015-architecture-fitness-functions.md) and
[ADR-118](118-message-transport-library-policy.md); each carries a 2026-10-24 revision.

Revised 2026-10-25 (MMCA.Common v1.257.0, `MMCA.Common/CHANGELOG.md`): AWS gains the vault configuration, DataProtection key
ring and native push Azure already had, plus passwordless PostgreSQL through RDS IAM (Azure covers
passwordless SQL Server through Entra instead); a third cloud adapter, MMCA.Common.Gcp, covers storage, secrets, the key ring, push,
passwordless PostgreSQL and telemetry for Google Cloud; Google Cloud has no MassTransit v8
Pub/Sub transport, so its broker answer is a built-in, cloud-neutral `PostgreSql` provider;
the core gains the `INpgsqlDataSourceConfigurator` hook and the public `NativePushPayloads` builders
the adapters share; the startup tripwires gain one check per new gate and the key-ring
rule now fails when more than one of three key-ring gates is set; and the type-level
vendor rule, which had passed vacuously for every Azure and AWS type, is fixed. The Decision
below reads as the current state; the options weighed on 2026-10-25 are added to Alternatives
rejected. Revised 2026-10-26: the MassTransit pins behind the SQS and PostgreSQL transports read 8.5.12 after
v1.260.0. Revised 2026-10-28: the `MMCA.Common.Testing.Azure` pin of the type-level vendor rule is recorded
beside the three adapter pins. Revised 2026-11-12 (v1.289.0, `MMCA.Common/CHANGELOG.md`): the Azure start-up
calls ship in a fourth adapter package, MMCA.Common.Azure.Startup; the composed service host takes vendor
calls only as callbacks; MMCA.Common.Aws gains an OpenTelemetry exporter and MMCA.Common.Azure gains
PostgreSQL Entra token login, each with its startup tripwire. Revised 2026-11-23: MMCA.Common.Azure gains
Entra token login for Azure Redis through a new core Redis configurator hook and managed-identity sign-in for
the Service Bus transport, the host tripwire checks four boolean gates (adding RDS IAM, Cloud SQL IAM and
Azure Redis Entra), the infrastructure tripwire also checks passkeys and machine clients, and the
`aws-integration` floor is 13 tests. Amended 2026-11-24 (MMCA.Common 1.318.0): the AWS key ring is one S3
object gated on `DataProtection:S3ObjectUri` instead of Parameter Store (the
`Amazon.AspNetCore.DataProtection.SSM` dependency is gone, [ADR-069](069-shared-data-protection-key-ring.md)
Amendment (2026-11-24)), native push reaches Azure Notification Hubs through an own REST client instead of the
`Microsoft.Azure.NotificationHubs` SDK (same `NativePush` configuration), the composed service host no longer
references MinVer, and the vendor-rule note names the package's own rule engine. The Decision's AWS bullet,
the tripwire key list and the service-host bullet are corrected in place. Revised 2026-12-02 (MMCA.Common
v1.329.0, `MMCA.Common/CHANGELOG.md`): the type forwards MMCA.Common.Azure kept for the three moved start-up
classes are removed (13 forwarded PublicAPI entries). Source is unchanged, because MMCA.Common.Azure still
references MMCA.Common.Azure.Startup and the namespace stays `MMCA.Common.Azure`; only a host binary compiled
against an older MMCA.Common.Azure is rebuilt (`MMCA.Common/UPGRADING.md`). The Decision's MMCA.Common.Azure
bullet is corrected in place. Revised 2026-12-05 (MMCA.Common v1.335.0, `MMCA.Common/CHANGELOG.md`): the
adapters keep the Result contract under credential, transport and wire-format failures, SQS host queues keep
messages 14 days, SNS sends to 16 users at a time, and the first GCP telemetry token fetch is bounded; see
Revision (2026-12-05) at the end. Revised 2026-12-06: the broker description follows the framework's own
transports after MassTransit left in v1.316.0 (`IBrokerTransport` registers services and declares a redelivery
cap, the SQS cap shortens intervals instead of failing, headers travel in one `mmca-headers` attribute, the
PostgreSQL broker shares the configured data source including its migration), the two MassTransit-only
trade-offs are dropped, the Pub/Sub rejection is restated, and the CI bullet gains the `azure-integration`
tier and the 18-test AWS floor; see Revision (2026-12-06) at the end. Revised 2026-12-08: the infrastructure
tripwire also fails `AuditTrail:Enabled` without `AddAuditTrail` (v1.339.0), and the framework guide lists 12
required contexts rather than nine; see Revision (2026-12-08) at the end. Revised 2026-12-18: the framework
guide lists 13 required contexts rather than 12; see Revision (2026-12-18) at the end. Revised 2027-01-01: a
red cloud integration tier can block a merge indirectly, through the required `coverage-risk` check; the CI
bullet names where the test floors live instead of restating them, and the build-target bullet adds the
`.Azure` segment match; see Revision (2027-01-01) at the end.

## Context
Before v1.255.0 the core packages carried the Azure SDKs themselves: MMCA.Common.Infrastructure,
MMCA.Common.Aspire, MMCA.Common.API and MMCA.Common.Testing each referenced Azure packages, and
MMCA.Common.Testing brought Testcontainers.ServiceBus, Azure.Messaging.ServiceBus and
MassTransit.Azure.ServiceBus.Core into every test project that used it (`MMCA.Common/CHANGELOG.md`).
A consumer that never runs on Azure (a self-hosted deployment, or one on AWS) still restored, audited
and shipped those dependencies, and the broker selection was a closed enum, `MessageBusProvider`, so a
second cloud's transport could only be added by editing the core (`MMCA.Common/CHANGELOG.md`).

The framework already had a working shape for optional vendor code. The AI boundary
([ADR-120](120-governed-chat-client-boundary.md)) keeps the provider SDKs in separate packages
(`MMCA.Common.AI.Anthropic`, `MMCA.Common.AI.OpenAI`) and resolves a configured provider name against
the factories those packages register, failing at boot when the name matches none
(`MMCA.Common/Source/Core/MMCA.Common.AI/Providers/AiProviderValidator.cs`). The cloud
integrations had no equivalent: their SDKs were unconditional references of the core.

## Decision
**The core packages reference no cloud SDK. Each vendor integration ships in an adapter package that
references the core, and a host opts in with one registration call per capability.** The framework
guide states the rule (`MMCA.Common/AGENTS.md`).

- **Four cloud adapter packages and one test adapter.** Azure ships as two packages, the AWS and
  Google Cloud adapters as one each; the authoritative package list is `MMCA.Common/FACTS.md`
  (`MMCA.Common.Azure.Startup`, the two Azure packages' references). Every call
  is opt-in and a no-op until its gate key is set (`MMCA.Common/CHANGELOG.md`).
  - `MMCA.Common.Azure.Startup`: the Azure start-up calls, with no EF Core or messaging
    dependency, so a gateway or any host that needs only start-up wiring takes them without EF Core,
    the broker transports, Service Bus, Notification Hubs or the Blob file storage adapter; it keeps
    the Blob SDK, because the key ring is stored in a blob
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj`; `MMCA.Common/CHANGELOG.md`). Key Vault as a configuration source,
    `AddAzureKeyVaultConfiguration()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs`);
    the Blob plus Key Vault DataProtection key ring, `AddAzureDataProtection()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureDataProtectionExtensions.cs`); and
    the Azure Monitor exporter, `AddAzureMonitorExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/AzureMonitorExporterExtensions.cs`, calling `UseAzureMonitor()`). The three types keep the `MMCA.Common.Azure` namespace
    (`MMCA.Common.Azure.Startup.csproj`). The package carries only the Key Vault configuration,
    DataProtection, Blob storage, Azure.Identity and Azure Monitor SDKs (the direct
    `Azure.Storage.Blobs` reference) and references MMCA.Common.Aspire alone, for the
    `HostIntegrationMarker` receipt, which brings that package's RabbitMQ, Npgsql,
    SQLite, SqlClient and Redis driver references (for its own health checks) with it
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/MMCA.Common.Aspire.csproj`); the `EnforceAzureStartupBoundary`
    build target holds it to an allow-list of MMCA.Common.Aspire and MMCA.Common.Shared
    (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`).
  - `MMCA.Common.Azure`: references MMCA.Common.Azure.Startup, so a host on the full adapter still
    gets the three start-up calls
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/MMCA.Common.Azure.csproj`). It carries no type
    forwards for the three moved types, so a host compiled against an older `MMCA.Common.Azure` binary
    is rebuilt to resolve them in `MMCA.Common.Azure.Startup` (`MMCA.Common/CHANGELOG.md`; `MMCA.Common/UPGRADING.md`).
    What stays here is everything beyond start-up: Blob file storage,
    `AddAzureBlobFileStorage(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`); Notification
    Hubs native push, `AddAzureNotificationHubsPush(configuration)`; the Service Bus
    transport, `AddAzureServiceBusTransport()`, which signs in with a `DefaultAzureCredential`
    Entra token when `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is set (pinned to
    `MessageBus:AzureServiceBus:ManagedIdentityClientId` when that is set), so the namespace can run
    with shared access keys off, and otherwise resolves a connection string (enforced at `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`; `MMCA.Common/CHANGELOG.md`); Entra token login for Azure Database
    for PostgreSQL, `AddAzurePostgreSqlEntraAuthentication(configuration)`, gated on the
    boolean `AzurePostgreSql:EntraAuthentication:Enabled` (section at
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationSettings.cs`);
    and Entra token login for Azure Cache for Redis and Azure Managed Redis,
    `AddAzureRedisEntraAuthentication(configuration)`, gated on the boolean
    `AzureRedis:EntraAuthentication:Enabled`.
    The PostgreSQL login is one more configurator registered through `AddNpgsqlDataSourceConfigurator`
    (`AzureServiceCollectionExtensions.cs`; `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationConfigurator.cs`):
    Npgsql's periodic password provider sends a `DefaultAzureCredential` token for the
    `https://ossrdbms-aad.database.windows.net/.default` scope (`AzureServiceCollectionExtensions.cs`; `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlAccessTokenSource.cs`),
    refreshed every four minutes (`AzurePostgreSqlEntraAuthenticationConfigurator.cs`), and a
    configured PostgreSQL connection string that does not require TLS fails registration, because the
    token travels as the password (`AzureServiceCollectionExtensions.cs`). It has
    not been tried against a live Azure Database for PostgreSQL server. The Redis login is a
    configurator registered through the core `AddRedisConfigurationOptionsConfigurator`
    (`AzureServiceCollectionExtensions.cs`; `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Redis/AzureRedisEntraAuthenticationConfigurator.cs`)
    over Microsoft.Azure.StackExchangeRedis (`MMCA.Common.Azure.csproj`; `MMCA.Common/Directory.Packages.props`), which re-authenticates open connections before each
    token expires; a Redis connection string that carries a password or sets `ssl=false` fails when
    its connection is configured (`AzureServiceCollectionExtensions.cs`; `AzureRedisEntraAuthenticationConfigurator.cs`; `MMCA.Common/CHANGELOG.md`). The Entra ID SQL
    authentication provider (`Microsoft.Data.SqlClient.Extensions.Azure`, `MMCA.Common.Azure.csproj`) arrives by referencing the package, with no call
    (`MMCA.Common/CHANGELOG.md`).
  - `MMCA.Common.Aws`: S3-compatible storage, `AddS3FileStorage(configuration)`, and the SQS/SNS
    transport, `AddAmazonSqsTransport()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`);
    Secrets Manager as a configuration source, `AddAwsSecretsManagerConfiguration()`, reading the
    `SecretsManager` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs`); the S3 key ring, `AddAwsDataProtection()`, one object written by the framework's own repository,
    gated on `DataProtection:S3ObjectUri` with an optional `DataProtection:KmsKeyId` selecting SSE-KMS
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsDataProtectionExtensions.cs`; no DataProtection package, only `AWSSDK.S3`; [ADR-069](069-shared-data-protection-key-ring.md)
    Amendment (2026-11-24)); SNS mobile
    push with a DynamoDB installation registry, `AddAmazonSnsPush(configuration)`
    (`AwsServiceCollectionExtensions.cs`; `MMCA.Common/CHANGELOG.md`); and RDS / Aurora IAM
    authentication for PostgreSQL, `AddAwsRdsIamAuthentication(configuration)` (`AwsServiceCollectionExtensions.cs`), gated on the
    `Rds:IamAuthentication` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationSettings.cs`) with the
    token refreshed every 10 minutes
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs`); and
    the OpenTelemetry exporter, `AddAwsTelemetryExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsTelemetryExporterExtensions.cs`), gated on
    `AwsTelemetry:Region`, which must follow `AddServiceDefaults()`
    and sends traces to X-Ray and, when `AwsTelemetry:LogGroup` and `AwsTelemetry:LogStream` are both
    set, logs to CloudWatch Logs, over OTLP/HTTP signed with AWS Signature Version 4. It exports no metrics: one request is capped at 1,000 data points and the
    OpenTelemetry .NET SDK cannot split one metric, so metrics go through an ADOT collector. Without static keys, the default credential chain is warmed by a hosted service while
    the host starts, never at registration, and a failed warm-up is logged without failing the host
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Telemetry/AwsTelemetryCredentialWarmup.cs`). The
    signature covers a fixed header set: `host`, `content-type`, the `x-amz-*` headers the signer
    adds and, on a logs request, `x-aws-log-group` and `x-aws-log-stream`; every other header goes out
    unsigned (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Telemetry/AwsSigV4ExportHandler.cs`).
    The exporter is tested against the SDK signer and a loopback receiver and has not been exercised
    against live X-Ray or CloudWatch Logs endpoints (`AwsTelemetryExporterExtensions.cs`).
  - `MMCA.Common.Gcp`, over Application Default Credentials throughout (`MMCA.Common/CHANGELOG.md`):
    Cloud Storage, `AddGoogleCloudStorage(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`), gated
    on `FileStorage:GcsBucket`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Storage/GcsFileStorageSettings.cs`); Secret
    Manager as a configuration source, `AddGoogleSecretManagerConfiguration()`, reading the
    `GoogleSecretManager` section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs`); the key ring in one Cloud Storage object, `AddGoogleCloudDataProtection()`, gated on
    `DataProtection:GcsObjectUri` with optional Cloud KMS encryption at `DataProtection:GcpKmsKeyName`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudDataProtectionExtensions.cs`);
    FCM HTTP v1 push with a Firestore installation registry, `AddFirebaseCloudMessagingPush(configuration)`
    (`GcpServiceCollectionExtensions.cs`), which accepts FCM registration tokens only
    (`MMCA.Common/CHANGELOG.md`); Cloud SQL IAM authentication for PostgreSQL,
    `AddCloudSqlIamAuthentication(configuration)` (`GcpServiceCollectionExtensions.cs`), gated on the `CloudSql:IamAuthentication`
    section
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationSettings.cs`)
    with the token refreshed every minute
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs`);
    and the Telemetry (OTLP) API exporter, `AddGoogleCloudTelemetryExporter()`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GoogleCloudTelemetryExporterExtensions.cs`),
    which must follow `AddServiceDefaults()` and exports traces and logs only: the API
    accepts at most 200 data points per metric request and the OpenTelemetry .NET SDK cannot split one
    metric, so metrics go through the Google-built OpenTelemetry Collector. The Google
    adapter has no broker transport (see the `PostgreSql` provider below).
  - `MMCA.Common.Testing.Azure`: the Service Bus emulator broker-parity fixture,
    `ServiceBusEmulatorFixtureBase`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs`).
- **Configuration sections and keys are unchanged.** Only the call and the type names moved; no shim
  or `[Obsolete]` alias is left in the core (`MMCA.Common/CHANGELOG.md`). Each adapter binds the
  section the core used: Blob storage and S3 both read `FileStorage`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3StorageClientFactory.cs`), and the
  Notification Hubs registration keeps the `NativePush` gate of `Enabled` plus a connection string and
  hub name (`AzureServiceCollectionExtensions.cs`).
- **The message bus provider is a string resolved against registered transports.**
  `MessageBusSettings.Provider` is a `string` defaulting to `InProcess`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`), and the
  built-in names are the `MessageBusProviders` constants `InProcess`, `RabbitMq` and `PostgreSql`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs`). The extension point is `IBrokerTransport`: a `Name`, a
  `MaxRedeliveryDelay` (`null` when the broker has no delay cap) and
  `Register(IServiceCollection, BrokerTransportContext)`, which registers the transport's publisher
  and hosted receiver
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`; `BrokerTransportContext.cs`), registered through `AddBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`, added as
  an enumerable singleton). `AddBrokerMessaging` returns early for `InProcess`, otherwise resolves the transport by name (`ResolveBrokerTransport`, with
  RabbitMQ and PostgreSQL built in) and calls its `Register`. A name
  with no registered transport throws there, naming the adapter package and call for the two known
  adapter names, `AzureServiceBus` and `AmazonSqs` (`MessageBusProviders.cs`; `DependencyInjection.Messaging.cs`). A transport only moves bytes: the topology, the wire
  format, the receive pipeline (origin restore, inbox, retry, redelivery and dead-letter decisions),
  the outbox-only publish path and the tracing are framework code, the same on every broker, with
  one exception: the PostgreSQL receiver's own delivery limit for a row claimed too often without a
  decision (`IBrokerTransport.cs`), with one `IBrokerReceivePipeline` registered at
  `DependencyInjection.Messaging.cs`. `BrokerTransportPolicies`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`)
  holds the shared pure functions: the in-process retry delay, `RetryDelay`, and the
  second-level redelivery intervals, `BuildRedeliveryIntervals` (clamped to the
  transport's `MaxRedeliveryDelay`). Backpressure is no policy there: each transport reads
  `PrefetchCount` and `ConcurrentMessageLimit` directly.
- **A broker that needs only a database is built in: `PostgreSql`.** `PostgreSqlBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`, `Name`) keeps subscriptions, queued messages and dead letters in three tables of one
  PostgreSQL database, written on Npgsql against the same `IBrokerTransport` contract an adapter
  implements, so any PostgreSQL is the broker, which is why it is core rather than an adapter
  (`PostgreSqlBrokerTransport.cs`). It is the broker for Google Cloud, for which the
  framework ships no Pub/Sub transport (see Alternatives rejected). The `MessageBus:PostgreSql` section
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSettings.cs`)
  carries `Schema` and `Role` (both default `transport`) and
  `MigrateOnStartup`, default `true`. A redelivery pushes the row's `visible_after` out, so
  there is no delay cap (`PostgreSqlBrokerTransport.cs`; `MaxRedeliveryDelay` is `null`), and a consuming host also runs `PostgreSqlDeadLetterCleanupService` over its queue's dead
  letters.
- **Passwordless PostgreSQL goes through one cloud-neutral hook, and Redis through a sibling.**
  `INpgsqlDataSourceConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs`, `Configure(NpgsqlDataSourceBuilder)`) is registered with `AddNpgsqlDataSourceConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Persistence.cs`, as an
  enumerable), which switches PostgreSQL onto one shared `NpgsqlDataSource` per connection
  string for the contexts, the readiness check and the `PostgreSql` broker alike, the
  broker's startup schema migration included (`PostgreSqlBrokerTransport.cs`, the message
  store built on the shared data source). With none registered the raw connection string path is
  unchanged (`INpgsqlDataSourceConfigurator.cs`). `AddAwsRdsIamAuthentication` and
  `AddCloudSqlIamAuthentication` are both configurators behind this hook (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs`).
  The Redis twin is `IRedisConfigurationOptionsConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/IRedisConfigurationOptionsConfigurator.cs`),
  registered with `AddRedisConfigurationOptionsConfigurator`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`): it
  adjusts the StackExchange.Redis `ConfigurationOptions` of every Redis connection the framework
  opens (the distributed cache, the Redis client, the output cache, the SignalR backplane and the
  Redis health check), and with none registered each connection is built from its connection string
  unchanged (`MMCA.Common/CHANGELOG.md`). `AddAzureRedisEntraAuthentication` is its one
  configurator today.
- **The push payload builders are core.** `NativePushPayloads`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Notifications/Push/NativePushPayloads.cs`, `BuildFcmV1Payload`, `BuildApnsPayload`) is public and called by the
  Notification Hubs sender
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/AzureNotificationHubNativePushSender.cs`)
  and the SNS message builder (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsPushMessage.cs`);
  the FCM adapter maps the same fields onto FirebaseAdmin's typed `Message`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushMessage.cs`).
- **OTLP is the only built-in exporter.** `AddServiceDefaults()` turns on `UseOtlpExporter()` when
  `OTEL_EXPORTER_OTLP_ENDPOINT` is set
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Telemetry.cs`). Azure Monitor
  is the adapter call `AddAzureMonitorExporter()`, which throws when it runs before
  `AddServiceDefaults()` because the framework's outbox and probe filter processors must be registered
  ahead of the exporter (`AzureMonitorExporterExtensions.cs`; `Extensions.Telemetry.cs`; `MMCA.Common/CHANGELOG.md`).
- **Startup tripwires fail fast when vendor configuration exists without its adapter.** Two
  `IValidateOptions` validators run under `ValidateOnStart`, before any hosted service starts.
  `CloudAdapterTripwire`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, registered by `AddInfrastructure` at
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`) fails
  `NativePush:Enabled=true` whose `INativePushSender` is still the null default,
  naming the call of each of the three push adapters. The same validator also fails
  `Passkeys:Enabled` without the passkey ceremony, `MachineClients:Enabled` without machine
  clients and, since v1.339.0, `AuditTrail:Enabled` without
  `AddAuditTrail` (`MMCA.Common/CHANGELOG.md`), so it is not cloud-only. A
  tripwire fires only on a key that declares intent, so a `FileStorage` section, which is routinely
  shared across a solution's services, is deliberately not checked; a host that lost its
  storage adapter fails each upload with `FileStorage.NotConfigured` instead (v1.256.0, `MMCA.Common/CHANGELOG.md`).
  `HostIntegrationTripwire`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`, registered by `AddServiceDefaults()` at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.cs`)
  checks one gate key per host-level adapter call: `APPLICATIONINSIGHTS_CONNECTION_STRING`,
  `KeyVault:Uri` and `DataProtection:BlobStorageUri`, `SecretsManager:NamePrefix`,
  `DataProtection:S3ObjectUri` and `AwsTelemetry:Region`, and `GoogleSecretManager:NamePrefix`,
  `DataProtection:GcsObjectUri` and `GoogleCloudTelemetry:ProjectId`, against the `HostIntegrationMarker` each
  adapter call registers
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationMarker.cs`, names at
  `HostIntegrationNames.cs`; registered at `AzureKeyVaultConfigurationExtensions.cs`,
  `AzureDataProtectionExtensions.cs`, `AzureMonitorExporterExtensions.cs`,
  `AwsSecretsManagerConfigurationExtensions.cs`, `AwsDataProtectionExtensions.cs`,
  `AwsTelemetryExporterExtensions.cs`, `GoogleSecretManagerConfigurationExtensions.cs`,
  `GoogleCloudDataProtectionExtensions.cs`, `GoogleCloudTelemetryExporterExtensions.cs`). The three Azure
  start-up messages name MMCA.Common.Azure.Startup, or MMCA.Common.Azure, which includes it
  (`HostIntegrationTripwire.cs`). Four keys are boolean gates, one per passwordless login call:
  `AzurePostgreSql:EntraAuthentication:Enabled`, `Rds:IamAuthentication:Enabled`,
  `CloudSql:IamAuthentication:Enabled` and `AzureRedis:EntraAuthentication:Enabled`. True without
  `AddAzurePostgreSqlEntraAuthentication(configuration)`, `AddAwsRdsIamAuthentication(configuration)`,
  `AddCloudSqlIamAuthentication(configuration)` or `AddAzureRedisEntraAuthentication(configuration)`
  respectively fails, and so does a value that is neither blank nor a boolean (names at
  `HostIntegrationNames.cs`, registered at `AzureServiceCollectionExtensions.cs`,
  `AwsServiceCollectionExtensions.cs`, `GcpServiceCollectionExtensions.cs` and
  `AzureServiceCollectionExtensions.cs`). It also fails a host that sets more than one of the three key-ring
  gates, since two rings split cookies across replicas (`HostIntegrationTripwire.cs`). A section holding only
  blank placeholders stays silent.
- **The boundary is gated twice, matched on package id.** The `EnforceCloudVendorBoundary` build target
  fails a core project whose `PackageReference` is an Azure, AWS or Google Cloud package (an
  `Azure.*`, `Microsoft.Azure.*`, `AWSSDK.*` or `Google.*` id, `FirebaseAdmin`, `Grpc.Auth`, or any id with
  an `.Azure` segment, such as `Microsoft.Data.SqlClient.Extensions.Azure`), a
  retired MassTransit vendor transport id (still refused), or whose `ProjectReference` names an
  adapter project, `MMCA.Common.Gcp` and `MMCA.Common.Azure.Startup` included
  (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`). `CloudVendorIsolationTestsBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs`)
  fails a core assembly that names a vendor type or references a vendor or adapter assembly, against the
  namespace roots `Azure`, `Microsoft.Azure`, `Amazon`, `Google`, `FirebaseAdmin` and `Grpc.Auth` plus the
  vendor transports and adapters
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Layering/ArchitectureRules.CloudVendors.cs`,
  the retired MassTransit vendor transports still listed) and the matching assembly-name prefixes. The
  `MMCA.Common.Azure` entries also cover MMCA.Common.Azure.Startup, whose types keep that namespace
  (`MMCA.Common.Azure.Startup.csproj`) and whose assembly name starts with that prefix. The roots carry no
  trailing dot because the rule engine matches whole namespace segments and an entry ending in a dot matches
  nothing (`ArchitectureRules.CloudVendors.cs`); each cloud adapter test project (Azure, Aws, Gcp) pins that
  with a `CloudVendorRulesTests` case naming its own SDK
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Azure.Tests/CloudVendorRulesTests.cs`,
  `MMCA.Common/Tests/Hosting/MMCA.Common.Aws.Tests/CloudVendorRulesTests.cs`,
  `MMCA.Common/Tests/Hosting/MMCA.Common.Gcp.Tests/CloudVendorRulesTests.cs`), and the test adapter's project
  pins its own adapter entry with a type naming `ServiceBusEmulatorFixtureBase`
  (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/CloudVendorRulesTests.cs`), since the assembly
  rule also catches any name ending in `.Azure` and could not detect that entry being dropped.
- **Exactly two references are exempt, both database engines rather than cloud services.**
  `Microsoft.EntityFrameworkCore.Cosmos` in MMCA.Common.Infrastructure, because Cosmos DB is one of the
  framework's data engines and brings `Microsoft.Azure.Cosmos` transitively, so that namespace is
  allowed in Infrastructure alone; and `Aspire.Hosting.Azure.CosmosDB` in MMCA.Common.Aspire.Hosting,
  the AppHost-side emulator resource that never reaches a service process
  (`MMCA.Common.LayerEnforcement.targets`, exemptions; `CloudVendorIsolationTestsBase.cs`). Neither the Google Cloud additions nor
  MMCA.Common.Azure.Startup added an exemption.
- **The composed service host takes vendor calls only as callbacks.** MMCA.Common.ServiceHost
  references API, Aspire and Grpc and takes no package reference of its own
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MMCA.Common.ServiceHost.csproj`);
  `EnforceCloudVendorBoundary` covers it like any core project (`MMCA.Common.LayerEnforcement.targets`).
  A host passes its vendor registrations into `AddMmcaServiceHost` through `MmcaServiceHostOptions`
  (`MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/MmcaServiceHostOptions.cs`):
  `ConfigureConfigurationSources` runs first, for Key Vault for example;
  `AfterServiceDefaults` runs right after `AddServiceDefaults()`, for an exporter such as Azure
  Monitor and the shared key ring; and `RegisterBrokerTransports` runs immediately before
  the application pipeline, for the Service Bus transport for example.
- **S3-compatible, not S3-only.** `AddS3FileStorage` targets Amazon S3, Cloudflare R2, MinIO and the
  GCS XML API from one `FileStorage` section (`MMCA.Common/CHANGELOG.md`; `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Storage/S3FileStorageSettings.cs`, `S3FileStorageService.cs`). Request checksum calculation and response checksum validation both
  default to `WHEN_REQUIRED` rather than the AWS SDK default
  (`S3FileStorageSettings.cs`; `AwsServiceCollectionExtensions.cs`), the posture
  that keeps the non-AWS stores working. The native Google adapter reads its own `Gcs`-prefixed keys
  of the same section, so the two never collide (`MMCA.Common/CHANGELOG.md`).
- **The SQS transport works within SQS limits.** `AmazonSqsTransport`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs`) registers under
  the provider name `AmazonSqs` and runs on the AWS SDK SQS and SNS clients alone. SQS caps a message delay at 900 seconds (`MaxDelaySeconds`), which the
  transport declares as its `MaxRedeliveryDelay`; the receive pipeline shortens every
  second-level redelivery interval to that cap (`BrokerTransportPolicies.cs`), so a
  configured interval over 900 seconds is shortened rather than refused. Every framework header
  travels packed into one SNS/SQS message attribute, `mmca-headers`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsMessageMapping.cs`; `AmazonSqsTransport.cs`), so a fully stamped message never meets the 10-attribute cap.
- **The adapters are exercised against real infrastructure.** The `aws-integration` CI job runs
  MMCA.Common.Aws against LocalStack through Testcontainers
  (`MMCA.Common/.github/workflows/ci.yml`), the `gcp-integration` job runs MMCA.Common.Gcp against
  fake-gcs-server and the Firestore emulator, and the `azure-integration` job runs the Service Bus
  emulator tier. Each job sets its floor with `--minimum-expected-tests`, counted over both target
  frameworks together, and states the per-area count beside it. None is itself a required check
  (`MMCA.Common/AGENTS.md`; the 13 required contexts are listed), but the required `coverage-risk` job
  needs all three ([ADR-147](147-test-gaps-risk-ratchets-and-traceability.md)).
  The PostgreSQL tier covers a periodic password provider and the `PostgreSql` broker
  (`MMCA.Common/CHANGELOG.md`).

## Rationale
- **A broker that needs a database, not a cloud service, belongs in the core.** The PostgreSQL
  transport runs on any PostgreSQL, managed or self-hosted (`PostgreSqlBrokerTransport.cs`), so putting it
  in MMCA.Common.Gcp would have hidden a cloud-neutral broker behind one vendor's package.
- **A consumer pays only for the cloud it runs on.** With the SDKs in adapters, a self-hosted or AWS
  deployment restores, audits and ships no Azure package, and an Azure deployment carries no AWS one.
- **The AI provider shape already worked.** Optional vendor code in its own package, selected by name
  and refused at boot when the name has no registration (`AiProviderValidator.cs`), is the model
  the cloud adapters follow, so a reader of one boundary already knows the other.
- **A string provider is open to extension without editing the core.** A closed enum forced every new
  transport into MMCA.Common.Infrastructure; `IBrokerTransport` lets an adapter add one, and
  because a transport only moves bytes, the framework receive pipeline and `BrokerTransportPolicies`
  keep retry, redelivery and dead-letter decisions identical across all of them, save the
  PostgreSQL receiver's delivery limit (`IBrokerTransport.cs`).
- **Unchanged configuration keeps the move to code.** A deployment's environment variables, Bicep and
  Key Vault names stay as they are; only the package reference and the registration calls change.
- **Silent degradation is the failure mode the tripwires remove.** Before the move, the core wired
  each integration itself. After it, a host that keeps its configuration but loses the call would
  otherwise start with the null storage, the null push sender, no telemetry export, no vault secrets
  or a per-replica key ring. Failing startup with the call named turns that into a deploy-time error.

## Trade-offs
- **Every Azure host gains calls it did not need before.** `AddAzureMonitorExporter()` after
  `AddServiceDefaults()` and `AddAzureServiceBusTransport()` before `AddBrokerMessaging` are new, and
  the Key Vault, DataProtection and push calls are renamed (`MMCA.Common/UPGRADING.md`).
- **Registration order matters in two places.** The exporter must follow `AddServiceDefaults()`
  (`AzureMonitorExporterExtensions.cs`), and an adapter transport must be registered before
  `AddBrokerMessaging` resolves it (`DependencyInjection.Messaging.cs`).
- **The Cosmos engine still brings an Azure assembly into Infrastructure.** `Microsoft.Azure.Cosmos`
  arrives transitively through `Microsoft.EntityFrameworkCore.Cosmos`, so the core is cloud-neutral in
  its cloud-service integrations, not free of every Azure assembly
  (`MMCA.Common.LayerEnforcement.targets`).
- **SQS redelivery is shorter than the framework default.** The framework default is
  `[60, 600, 3600]` (`MessageBusSettings.cs`); SQS cannot delay an hour, so the pipeline clamps
  that list to `[60, 600, 900]` (`AmazonSqsTransport.cs`; `BrokerTransportPolicies.cs`).
- **The cloud integration tiers are not required checks.** A regression in MMCA.Common.Aws,
  MMCA.Common.Gcp or the Service Bus transport shows as a red `aws-integration`, `gcp-integration`
  or `azure-integration` job, which does not block a merge by itself (`MMCA.Common/CHANGELOG.md`;
  `MMCA.Common/AGENTS.md`). It can block one indirectly: the required `coverage-risk` job merges the
  coverage reports of all three, and a red tier can leave its report incomplete or absent, which can turn
  that check red (`MMCA.Common/.github/workflows/ci.yml`;
  [ADR-147](147-test-gaps-risk-ratchets-and-traceability.md)).
- **Google Cloud metrics need a collector.** `AddGoogleCloudTelemetryExporter()` ships traces and
  logs; metrics reach Google only through the Google-built OpenTelemetry Collector
  (`GoogleCloudTelemetryExporterExtensions.cs`).
- **AWS metrics need a collector too.** `AddAwsTelemetryExporter()` ships traces and logs; metrics
  reach AWS only through an ADOT collector (`AwsTelemetryExporterExtensions.cs`).
- **Two capabilities have not run against the live cloud.** The AWS exporter is proven against the
  SDK signer and a loopback receiver only (`AwsTelemetryExporterExtensions.cs`), and the Azure
  PostgreSQL Entra login has not been tried on a live Azure Database for PostgreSQL server. Both are
  open items.
- **The Google push adapter takes FCM tokens only.** An APNs-platform registration fails validation,
  so an iOS client registers an FCM token (`MMCA.Common/CHANGELOG.md`).
- **Neither managed SQL Server offers IAM database authentication.** RDS for SQL Server keeps a password connection
  string loaded from Secrets Manager (`MMCA.Common/CHANGELOG.md`); Cloud SQL for SQL Server
  takes either a password connection string from Secret Manager or, on SQL Server 2022 and later, Entra
  ID through MMCA.Common.Azure (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`).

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
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/MMCA.Common.Azure.Startup.csproj`; `MMCA.Common.LayerEnforcement.targets`). The split is by host shape, not by capability:
  the rest of the Azure adapter stays one package, and so does every other cloud.

Weighed and rejected on 2026-10-25.
- **A Google Pub/Sub transport.** It would give Google Cloud a native broker. When it was weighed,
  no MassTransit v8 Pub/Sub transport existed (`MMCA.Common/CHANGELOG.md`); that reason no
  longer separates it from the others, since the framework now owns every transport over the vendor
  SDKs behind one receive pipeline (`IBrokerTransport.cs`; [ADR-118](118-message-transport-library-policy.md)). The rejection rests on the `PostgreSql`
  provider already giving Google Cloud a broker on Cloud SQL, so a Pub/Sub transport would be one
  more transport to own and keep at parity for a capability the provider already covers. Revisit
  when a Google Cloud host needs a broker that Cloud SQL cannot serve.
- **MassTransit v9 for a wider transport set.** v9 is commercial with a runtime licence key, which
  [ADR-118](118-message-transport-library-policy.md) rejects. The option is closed: MassTransit left
  the framework in v1.316.0 (`MMCA.Common/CHANGELOG.md`) and `DependencyVersionTests` fails the
  build on any `MassTransit*` pin (`MMCA.Common/Directory.Packages.props`).
- **Google's own DataProtection packages.** They are prerelease only, and a stable package cannot
  depend on a prerelease (NU5104), so the key-ring repository and the Cloud KMS encryptor are the
  framework's own (`MMCA.Common/CHANGELOG.md`; `MMCA.Common/Directory.Packages.props`).
  Revisit when Google publishes a stable release.
- **Exporting Google Cloud metrics without a collector.** The Telemetry API caps a metric request at
  200 data points and the OpenTelemetry .NET SDK offers no supported way to split one metric's points
  across requests, so a host with more than 200 time series would have whole batches rejected
  (`GoogleCloudTelemetryExporterExtensions.cs`). Revisit when the SDK can split a metric or the
  API cap rises.
- **The PostgreSQL transport inside MMCA.Common.Gcp.** It would keep the core free of one more
  package, but the transport needs only a database and works on any PostgreSQL
  (`PostgreSqlBrokerTransport.cs`), so an AWS, Azure or self-hosted consumer would have to
  reference the Google adapter to use it. Revisit if the transport ever needs a Google SDK.

## Consequences
- **The change is breaking.** The renames, moved types and new calls are mapped once in
  `MMCA.Common/UPGRADING.md` (the old-to-new table and the seven-step fix per host) rather than restated here; `Microsoft.Data.SqlClient.Extensions.Azure` now arrives only through
  MMCA.Common.Azure, so any process whose SQL connection string uses `Authentication=Active Directory
  ...` references that package (`MMCA.Common/CHANGELOG.md`).
- **A configured redelivery list now replaces the default.** Making the provider a string came with
  `RedeliveryIntervalsSeconds` becoming `null` when unconfigured
  (`MessageBusSettings.cs`), which fixes the binder appending a configured list to the old
  initializer, so `[0]` turns second-level redelivery off as documented
  (`BrokerTransportPolicies.cs`; `MMCA.Common/CHANGELOG.md`).
- **A new cloud is an adapter, not a core change.** A transport implements `IBrokerTransport`, storage
  implements `IFileStorageService`, and a tripwire message names the call, with the build and
  architecture gates holding the core free of the new SDK.
- **The residual Cosmos dependency stays.** The two engine exemptions are the only vendor references
  in the core; adding a third is a deliberate edit to both gates, not a drift either can miss.

## Revision (2026-10-26)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the three cloud adapters and the test adapter keep their calls and gates, and both boundary gates still hold.
What moved is the MassTransit pin version.

1. The MassTransit family moved from 8.5.11 to 8.5.12 in v1.260.0
   (`MMCA.Common/CHANGELOG.md`), so `MassTransit.AmazonSQS` reads 8.5.12
   (`MMCA.Common/Directory.Packages.props`) and `MassTransit.SqlTransport.PostgreSQL` reads 8.5.12
   (`MMCA.Common/Directory.Packages.props`); both stay on the same version as every other
   MassTransit pin (`MMCA.Common/Directory.Packages.props`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the adapters keep their calls and gates, both boundary gates still hold, and both CI tier floors are still 14
tests. What was added is one test pin the record had not named.

1. The type-level vendor rule has a fourth pin: MMCA.Common.Testing.Azure.Tests names
   `ServiceBusEmulatorFixtureBase` and asserts the type rule flags it
   (`MMCA.Common/Tests/Hosting/MMCA.Common.Testing.Azure.Tests/CloudVendorRulesTests.cs`), because the assembly rule also matches any name ending in `.Azure` and so cannot catch
   that adapter entry being dropped. Listed under Fixed in v1.258.0 (`MMCA.Common/CHANGELOG.md`).
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, both boundary gates still
hold, and every MassTransit pin still reads 8.5.12. What moved is the Azure adapter's scope (a Redis
login and managed-identity Service Bus sign-in, v1.313.0), the startup tripwires (three more boolean gates,
v1.310.0 and v1.313.0) and one CI floor.

1. MMCA.Common.Azure gains `AddAzureRedisEntraAuthentication(configuration)`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`), gated
   on `AzureRedis:EntraAuthentication:Enabled`, which puts every framework
   Redis connection on Entra token login through
   `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Redis/AzureRedisEntraAuthenticationConfigurator.cs`
   over Microsoft.Azure.StackExchangeRedis 3.3.1 (`MMCA.Common/Directory.Packages.props`, `MMCA.Common.Azure.csproj`; `MMCA.Common/CHANGELOG.md`).
2. The core gains a Redis sibling of the PostgreSQL hook: `IRedisConfigurationOptionsConfigurator`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Caching/IRedisConfigurationOptionsConfigurator.cs`),
   registered with `AddRedisConfigurationOptionsConfigurator`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Caching.cs`; `MMCA.Common/CHANGELOG.md`). The Decision bullet on passwordless connections now names both.
3. `AddAzureServiceBusTransport()` signs in with a `DefaultAzureCredential` Entra token when
   `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is set, optionally pinned by
   `MessageBus:AzureServiceBus:ManagedIdentityClientId`
   (`AzureServiceCollectionExtensions.cs`; `Messaging/AzureServiceBusTransport.cs`; `MMCA.Common/CHANGELOG.md`).
4. `HostIntegrationTripwire` checks four boolean gates, not one:
   `AzurePostgreSql:EntraAuthentication:Enabled`, `Rds:IamAuthentication:Enabled`,
   `CloudSql:IamAuthentication:Enabled` and `AzureRedis:EntraAuthentication:Enabled`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`; checks), with names at `HostIntegrationNames.cs` and receipts at `AzureServiceCollectionExtensions.cs`,
   `AwsServiceCollectionExtensions.cs`, `GcpServiceCollectionExtensions.cs` and
   `AzureServiceCollectionExtensions.cs`. The RDS and
   Cloud SQL gates landed in v1.310.0 (`MMCA.Common/CHANGELOG.md`).
5. `CloudAdapterTripwire` also fails `Passkeys:Enabled` without the passkey ceremony and
   `MachineClients:Enabled` without machine clients
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`), so the Decision no longer describes it as push-only.
6. The `aws-integration` floor is 13 tests, not 14: the broadcast-topic test went with
   `BroadcastAsync` on 2026-11-07 (`MMCA.Common/.github/workflows/ci.yml`). The
   `gcp-integration` floor stays 14.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-05)
MMCA.Common v1.335.0 tightens what each cloud adapter does under failure and load. The decision is
unchanged: the core references no cloud SDK and every adapter keeps its call and gate.

1. **SQS host queues keep messages 14 days**, the SQS maximum: the topology provisioner sets
   `MessageRetentionPeriod` to 1,209,600 seconds on the host queue and its error queue when it
   creates them (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTopologyProvisioner.cs`);
   a queue that already exists keeps the attributes it was created with.
2. **SNS native push sends with bounded parallelism.** `SnsNativePushSender` runs each user's registry
   lookup and publishes 16 users at a time
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Notifications/SnsNativePushSender.cs`, `Parallel.ForEachAsync`) instead of one after another.
3. **Credential and transport failures are failed Results.** The S3 store and the SNS registrar report
   an `AmazonClientException` (a credential chain that cannot resolve) as well as a service error
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsCallFailure.cs`; `SnsPushDeviceRegistrar.cs`);
   Blob storage reports `AuthenticationFailedException` (ADR-045); the FCM registrar catches the
   transport-failure set the SNS and Notification Hubs registrars use
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Notifications/FcmPushDeviceRegistrar.cs`); and the
   Notification Hubs REST client wraps an unreadable success body (`JsonException`,
   `FormatException`, `XmlException`) in `NotificationHubException` as its interface promises
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Notifications/NotificationHubWireFormat.cs`, `NotificationHubRestClient.cs`). The GCS client is the exception by design: it is
   built and validated at host start (ADR-045), so a missing credential fails the boot rather than
   hiding behind per-call failures.
4. **The first GCP telemetry token fetch is bounded.** `GoogleCloudTelemetryAccessToken.StartAsync`
   waits at most 10 seconds for the first token, then logs and lets the background refresh loop keep
   trying, so an unreachable metadata server no longer holds the host start
   (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/Telemetry/GoogleCloudTelemetryAccessToken.cs`).

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, and both boundary gates
still hold. What moved is the broker description, which still described MassTransit mechanics after
MassTransit left the framework in v1.316.0 (`MMCA.Common/CHANGELOG.md`; no messaging library is pinned,
`MMCA.Common/Directory.Packages.props`), one CI floor and a new CI tier.

1. `IBrokerTransport` is a `Name`, a `MaxRedeliveryDelay` and
   `Register(IServiceCollection, BrokerTransportContext)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`), and `AddBrokerMessaging` calls `Register`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). A
   transport only moves bytes; topology, wire format and the retry, redelivery and dead-letter
   decisions are the framework receive pipeline's, except the PostgreSQL receiver's delivery limit
   for a row claimed too often without a decision (`IBrokerTransport.cs`; `DependencyInjection.Messaging.cs`).
2. `BrokerTransportPolicies` holds the shared delay functions, `RetryDelay` and
   `BuildRedeliveryIntervals`, the latter clamped to a transport's delay cap
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`), plus the internal 30-second `SettleFailureBackoff`; transports read `PrefetchCount` and `ConcurrentMessageLimit` directly. The
   Decision and Rationale bullets are corrected.
3. The `PostgreSql` broker is framework code on Npgsql under `Transports/PostgreSql/`
   (`PostgreSqlBrokerTransport.cs`, `Name`, no delay cap), with
   `Schema`, `Role` and `MigrateOnStartup` at `PostgreSqlTransportSettings.cs` and a
   dead-letter cleanup service (`PostgreSqlBrokerTransport.cs`). With an
   `INpgsqlDataSourceConfigurator` registered it runs on the shared data source, the startup
   migration included, so the trade-off that an IAM-only broker database
   cannot migrate at startup is dropped, as is the trade-off that every consumer restores the SQL
   transport and Dapper.
4. `AmazonSqsTransport` declares the 900-second SQS cap as its `MaxRedeliveryDelay`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs`), and the
   pipeline shortens a longer interval to it instead of failing registration, so the
   effective SQS default is `[60, 600, 900]`, the framework default
   (`MessageBusSettings.cs`) clamped. Headers travel in one `mmca-headers` message attribute
   (`AmazonSqsMessageMapping.cs`).
5. The Google Pub/Sub rejection no longer rests on MassTransit lacking a Pub/Sub transport; it rests
   on the `PostgreSql` provider already serving Google Cloud on Cloud SQL. The MassTransit v9 entry
   is recorded as closed. The 2026-10-25 Status sentence keeps its original wording.
6. The `aws-integration` floor is 18 tests (`MMCA.Common/.github/workflows/ci.yml`, count), and a third cloud tier, `azure-integration`, runs the Service Bus emulator
   (floor 6); none of the three is a required check.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, both boundary gates still
hold, and the three cloud CI floors are still 18, 14 and 6 tests. What moved is one more infrastructure
tripwire check (v1.339.0) and the count of required contexts the framework guide lists.

1. `CloudAdapterTripwire` also fails `AuditTrail:Enabled` when `AddAuditTrail` was never called,
   since an enabled section without the call writes no change history and raises no error
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/CloudAdapterTripwire.cs`, the check; `MMCA.Common/CHANGELOG.md`; `MMCA.Common/UPGRADING.md`). The Decision's
   tripwire bullet names it beside passkeys and machine clients.
2. The framework guide lists 12 required contexts, not nine; the three cloud tiers are still not
   among them (`MMCA.Common/AGENTS.md`). The Decision's CI bullet is corrected.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK,
the four cloud adapters and the test adapter keep their calls and gates, both startup tripwires
check the same keys, both boundary gates still hold, and the three cloud CI floors are still 18, 14 and 6
tests. What moved is the count of required contexts the framework guide lists.

1. The framework guide lists 13 required contexts, not 12; the added one is `coverage-risk`, and the
   three cloud tiers are still not among them (`MMCA.Common/AGENTS.md`). The Decision's CI
   bullet is corrected.
2. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision is unchanged: the core references no cloud SDK and
both boundary gates still hold. What moved is the three cloud CI floors and the description of what a
red cloud tier can block; one omission in the build-target bullet is filled.

1. The `aws-integration`, `gcp-integration` and `azure-integration` floors are 48, 28 and 24 tests as of
   2027-01-01, each counting both target frameworks together (24, 14 and 12 per framework). The AWS and
   Azure tiers include the six shared broker conformance scenarios
   (`MMCA.Common/.github/workflows/ci.yml`, `--minimum-expected-tests`). The Decision's CI bullet names
   the setting instead of the numbers.
2. The three cloud tiers are still not required checks, but the required `coverage-risk` job lists all
   three in its `needs` and merges their reports, so a red tier can turn it red
   (`MMCA.Common/.github/workflows/ci.yml`;
   [ADR-147](147-test-gaps-risk-ratchets-and-traceability.md)). The Decision's CI bullet and the
   trade-off on the cloud tiers say so.
3. `EnforceCloudVendorBoundary` also refuses any package id with an `.Azure` segment
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`, `_ForbiddenCloudVendorRefs`). The
   rule is not new; the Decision bullet had not named it.
