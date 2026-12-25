# One Framework, Three Clouds: A Cloud-Neutral Core With Vendor Adapter Packages

> Series: MMCA.Common · Article #53 (deep-dive) · Pillar P3 · Group G29 · Rubric §7,§10,§32 · ADR-134 ·
> Status: grounded in `Website/docs-src/adr/134-cloud-neutral-core-vendor-adapters.md`,
> `Website/docs-src/onboarding/group-28-common-cloud-provider-adapters.md`,
> `MMCA.Common/Source/Hosting/MMCA.Common.Azure/*.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Azure.Startup/*Extensions.cs`,
> `MMCA.Common/Source/Hosting/MMCA.Common.Aws/*Extensions.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/*Extensions.cs`,
> `MMCA.Common/.../Infrastructure/Messaging/Transports/MessageBusProviders.cs`, `.../IBrokerTransport.cs`,
> `.../BrokerTransportPolicies.cs`, `.../Transports/PostgreSql/PostgreSqlBrokerTransport.cs`,
> `MMCA.Common/.../Infrastructure/DependencyInjection.Messaging.cs`,
> `MMCA.Common/.../Infrastructure/Configuration/CloudAdapterTripwire.cs`,
> `MMCA.Common/.../Aspire/Integrations/HostIntegrationTripwire.cs`,
> `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/ServiceHostBuilderExtensions.cs`,
> `MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets`,
> `MMCA.Common/.../Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs` and
> `.../Rules/Layering/ArchitectureRules.CloudVendors.cs`, the ADC and Store service `Program.cs` files,
> and the §7/§10/§32 rows of `Website/docs-src/governance/ArchitectureEvaluationCriteria.md`. No em dashes.

**Subtitle:** A framework that ships its first cloud's SDKs inside the core makes every consumer pay for
that cloud, whether it runs there or not. Here is the alternative: a core that references no cloud SDK (the
Cosmos DB database engine is the named exception) and ships inert defaults, adapter packages per cloud with one call per capability, a startup check
that names the call a host forgot, and two gates that keep the core honest.

---

Your framework runs on Azure. It always has, so the Key Vault configuration source, the Blob storage
service, the Service Bus transport and the Azure Monitor exporter all live in the core packages, wired
by the same `AddInfrastructure()` and `AddServiceDefaults()` every host already calls. It is convenient
right up to the first consumer that does not run on Azure.

That consumer restores the Azure SDKs anyway. Its vulnerability audit reads their advisories, its
container image ships their assemblies, and its test projects pull a Service Bus emulator stack it will
never start. When it asks for a broker its cloud actually offers, the answer is an edit to the core,
because the provider list is a closed enum somebody has to widen.

And the obvious fix, "add the second cloud next to the first", makes it worse: then every consumer
carries two clouds.

The move that works is the one the framework already made for language models (ADR-120): keep vendor
code in its own package, let the host opt in by name, and refuse to start when the name has no
registration. **ADR-134** applies that shape to the cloud.

## Why it matters

Three rubric categories read this from three directions.

§7 (Microservices Readiness) is a weight-3 category (`ArchitectureEvaluationCriteria.md`) that asks
for an Anti-Corruption Layer around "any legacy or third-party model at the boundary" and lists
"a legacy or vendor model leaking into the domain because no translation layer sits at the boundary" as
a red flag. A cloud SDK type in a core package is exactly that leak, one layer down.

§10 (Messaging and Integration Architecture) scores how work crosses process boundaries, and
the transport is where a cloud choice bites first: a broker list that only the core can extend is a
broker list frozen at whatever clouds the core's authors used.

§32 (Dependency and Supply-Chain Management) asks for "transitive dependencies reviewed" and names "unaudited transitive dependencies" as a red flag, at weight 3 for a
published framework. Every SDK a consumer restores and never calls is a transitive dependency
somebody has to audit for nothing.

MMCA.Common scores §7 at Maturity 4 / Implementation 9, §10 at Maturity 4 / Implementation 8 and §32 at
Maturity 4 / Implementation 9 (`common-ArchitectureScorecard.md`; evidence as of
2026-12-18 at v1.346.0). The cloud boundary is one of the reasons those rows hold.

## The MMCA answer: the core references no cloud SDK

The decision is one sentence: **the core packages reference no cloud SDK; each vendor integration ships
in an adapter package that references the core, and a host opts in with one registration call per
capability** (`ADR-134`). One named exception reaches a running service: the Infrastructure package references
`Microsoft.EntityFrameworkCore.Cosmos`, because Cosmos DB is one of the framework's database engines, and the
gates described below exempt it explicitly.

The core ships the abstractions and an inert or neutral default for each. Native push and file storage
default to `Null*` implementations that an adapter call replaces: the null storage service fails each
upload with `FileStorage.NotConfigured` rather than pretending to succeed (`CloudAdapterTripwire.cs`).
The message bus defaults to in-process dispatch (`MessageBusSettings.cs`). Telemetry export is OTLP,
switched on by `AddServiceDefaults()` only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set
(`Extensions.Telemetry.cs`), which is the one exporter no cloud owns.

Then four cloud adapter packages and one test adapter. Azure ships as two:
`MMCA.Common.Azure.Startup` holds the start-up calls (the Key Vault source, the key ring and the Azure
Monitor exporter), so a gateway that needs only start-up wiring takes them without EF Core, and `MMCA.Common.Azure` holds the service-level calls and references the Startup
package (`MMCA.Common.Azure.csproj`), so a host that references it gets both. AWS and Google Cloud
ship one package each.

Their calls stay inert until configuration or selection asks for them, though not all in the same way.
A service call such as `AddAzureBlobFileStorage` is a no-op while its section is incomplete
(`AzureServiceCollectionExtensions.cs`). A transport call always registers its transport, which
stays unused unless `MessageBus:Provider` selects it. And an exporter checks its order
first and its gate second: `AddAzureMonitorExporter()` throws when it runs before `AddServiceDefaults()`
regardless of configuration, then returns without registering anything, its receipt included, while
`APPLICATIONINSIGHTS_CONNECTION_STRING` is absent (`AzureMonitorExporterExtensions.cs`):

| Capability | `MMCA.Common.Azure` (+ `.Startup`) | `MMCA.Common.Aws` | `MMCA.Common.Gcp` |
|---|---|---|---|
| Secrets as configuration | `AddAzureKeyVaultConfiguration()` | `AddAwsSecretsManagerConfiguration()` | `AddGoogleSecretManagerConfiguration()` |
| DataProtection key ring | `AddAzureDataProtection()` | `AddAwsDataProtection()` | `AddGoogleCloudDataProtection()` |
| File storage | `AddAzureBlobFileStorage(configuration)` | `AddS3FileStorage(configuration)` | `AddGoogleCloudStorage(configuration)` |
| Native push | `AddAzureNotificationHubsPush(configuration)` | `AddAmazonSnsPush(configuration)` | `AddFirebaseCloudMessagingPush(configuration)` |
| Broker transport | `AddAzureServiceBusTransport()` | `AddAmazonSqsTransport()` | none (the built-in `PostgreSql` provider) |
| Passwordless PostgreSQL | `AddAzurePostgreSqlEntraAuthentication(configuration)` | `AddAwsRdsIamAuthentication(configuration)` | `AddCloudSqlIamAuthentication(configuration)` |
| Passwordless SQL Server | the Entra SQL provider, by package reference | none | none |
| Passwordless Redis | `AddAzureRedisEntraAuthentication(configuration)` | none | none |
| Telemetry exporter | `AddAzureMonitorExporter()` | `AddAwsTelemetryExporter()` | `AddGoogleCloudTelemetryExporter()` |

Every call in the table is a real method. Two shapes repeat: the host-level
calls (configuration source, key ring, telemetry exporter) extend the host builder (`TBuilder`, for
example `AzureKeyVaultConfigurationExtensions.cs`, `AzureDataProtectionExtensions.cs`,
`AwsDataProtectionExtensions.cs` and `GoogleCloudDataProtectionExtensions.cs`), and the
service-level calls extend `IServiceCollection` (for example `AzureServiceCollectionExtensions.cs`).
Each adapter binds the framework's standard configuration sections and keys, so a
deployment's environment variables and vault names are the same whichever adapter call reads them.

`MMCA.Common.Testing.Azure` is the test adapter: the Service Bus emulator fixture lives there, so a test
project that never touches Service Bus never restores its emulator stack.

## The broker is a string, and the core owns the cloud-neutral one

The transport selection is where a closed list hurts most, so it is the part that opened furthest.

`MessageBusSettings.Provider` is a `string` defaulting to `InProcess` (`MessageBusSettings.cs`).
The built-in values are three constants on `MessageBusProviders` (`MessageBusProviders.cs`):
`InProcess`, `RabbitMq` and `PostgreSql`, compared case-insensitively.
Any other value names a transport an adapter registered.

The extension point is `IBrokerTransport` (`IBrokerTransport.cs`), and it is deliberately small: a
`Name` the configuration selects it by, a `MaxRedeliveryDelay` for a broker that caps how far
ahead it can schedule, and one `Register(IServiceCollection, BrokerTransportContext)` that adds a
singleton `IBrokerPublisher` and a hosted receiver for the host's queue. Everything that is
the same on every broker stays in the framework: the topology, the wire format, the receive pipeline
(origin restore, inbox, retry, redelivery and dead-letter decisions), the outbox-only publish path and
the tracing. A transport only moves bytes, with one stated exception: the PostgreSQL receiver's
delivery limit, for a row claimed too often without a decision. An adapter registers one through
`AddBrokerTransport` (`DependencyInjection.Messaging.cs`), which adds it as an enumerable singleton,
idempotent per transport type. The whole Azure adapter call is that registration:

```csharp
// MMCA.Common.Azure/AzureServiceCollectionExtensions.cs (verbatim)
public IServiceCollection AddAzureServiceBusTransport() =>
    services.AddBrokerTransport(new AzureServiceBusTransport());

// MMCA.Common.Aws/AwsServiceCollectionExtensions.cs (verbatim)
public IServiceCollection AddAmazonSqsTransport() =>
    services.AddBrokerTransport(new AmazonSqsTransport());
```

`AddBrokerMessaging` returns early for `InProcess`,
otherwise resolves the transport by name before it registers anything, so an unknown name leaves no
half-registered broker behind, builds the receive pipeline with the transport's delay cap, and calls `transport.Register` last, so a missing namespace or connection string throws at
startup rather than at the first publish. Resolution checks the
two built-ins first and then the adapter registrations, the last one registered under the name winning
(`ResolveBrokerTransport`, `DependencyInjection.Messaging.cs`). A name that matches nothing
throws, and the message is actionable: for `AzureServiceBus` and `AmazonSqs` it names the package to
reference and the call to make before `AddBrokerMessaging`; for any other name it says to register an `IBrokerTransport`
under it or correct the spelling.

Why is `PostgreSql` in the core rather than in the Google adapter? Because it needs a database, not a
cloud. `PostgreSqlBrokerTransport` (`Transports/PostgreSql/PostgreSqlBrokerTransport.cs`) is written on Npgsql against the same `IBrokerTransport` contract an adapter implements, and keeps
topic-to-queue subscriptions, queued messages (a delayed redelivery is a row hidden until its
`visible_after`) and dead letters in three tables of one PostgreSQL database, so Cloud SQL, Amazon RDS,
Azure Database for PostgreSQL or a container is the broker. A publish inserts one row per
subscribed queue and wakes the receivers with `pg_notify`; a receiver claims rows with
`FOR UPDATE SKIP LOCKED` under a renewed lease and falls back to polling. Putting it in
`MMCA.Common.Gcp` would make an AWS or self-hosted consumer reference the Google adapter to use a broker
that has nothing to do with Google (`ADR-134`). It is also the broker a Google Cloud host
selects, since the Google adapter ships no transport.

Whichever transport runs, retry, redelivery and dead-letter decisions come from the same receive
pipeline, with the one exception the contract names: the PostgreSQL receiver's own delivery limit, for
a row claimed too often without a decision. A transport changes the inputs in one place, its delay cap: the
pipeline shortens every redelivery interval, default or configured, to `MaxRedeliveryDelay`
(`BrokerTransportPolicies.cs`, `MessageBusSettings.cs`). SQS declares 900 seconds
(`AmazonSqsTransport.cs`); PostgreSQL pushes a row's visibility out and declares no cap. Each transport schedules the delay its own way: RabbitMQ
through per-interval delay queues with no plugin, PostgreSQL through the row's visibility time, Azure
Service Bus and Amazon SQS through their native scheduling.

## Passwordless connections through core hooks

The adapters that put a database or cache on token login go through core extension points rather than
each inventing a connection path. For PostgreSQL that point is `INpgsqlDataSourceConfigurator`, with one
method, `Configure(NpgsqlDataSourceBuilder)` (`INpgsqlDataSourceConfigurator.cs`), registered
through `AddNpgsqlDataSourceConfigurator` as an enumerable (`DependencyInjection.Persistence.cs`), which builds one shared `NpgsqlDataSource` per connection string. With none
registered the contexts get the raw connection string and no data source is built.

Three configurators implement it, one per cloud. `AzurePostgreSqlEntraAuthenticationConfigurator`
refreshes its Entra token every four minutes (`AzurePostgreSqlEntraAuthenticationConfigurator.cs`), `RdsIamAuthenticationConfigurator` every 10 minutes (`RdsIamAuthenticationConfigurator.cs`) and `CloudSqlIamAuthenticationConfigurator` every minute
(`CloudSqlIamAuthenticationConfigurator.cs`). Because the token travels as the password, the
Azure call fails registration for a configured PostgreSQL connection string that does not require TLS
(`AzureServiceCollectionExtensions.cs`). And because the `PostgreSql` broker runs on
the same shared data source, a token configurator covers the broker's connections too, the startup
migration included (`PostgreSqlBrokerTransport.cs`).

Redis gets the same treatment on Azure: `AddAzureRedisEntraAuthentication` puts every framework Redis
connection (the client and distributed cache, the output-cache store, the SignalR backplane and the
health check) on Entra token login through the core `IRedisConfigurationOptionsConfigurator` extension
point. SQL Server takes Entra through the SqlClient
extension package `MMCA.Common.Azure` references, with no call at all (`MMCA.Common.Azure.csproj`).

## Silent degradation is the failure the tripwires remove

An opt-in adapter call has one failure mode of its own. A host that has the configuration but not the
adapter call would start cleanly with every vault secret missing, or with no telemetry
export, and look healthy while doing it (`HostIntegrationTripwire.cs`). The framework turns that
into a startup failure.

`HostIntegrationTripwire` is an `IValidateOptions` registered by
`AddServiceDefaults()` under `ValidateOnStart` (`Extensions.cs`), so it runs before any hosted
service starts. It holds one presence gate per host-level adapter call:

- Azure: `APPLICATIONINSIGHTS_CONNECTION_STRING`, `KeyVault:Uri` and
  `DataProtection:BlobStorageUri`.
- AWS: `SecretsManager:NamePrefix`, `DataProtection:S3ObjectUri` and
  `AwsTelemetry:Region`.
- Google Cloud: `GoogleSecretManager:NamePrefix`, `DataProtection:GcsObjectUri` and
  `GoogleCloudTelemetry:ProjectId`.

It also holds one boolean gate per token configurator: `AzurePostgreSql:EntraAuthentication:Enabled`,
`Rds:IamAuthentication:Enabled`, `CloudSql:IamAuthentication:Enabled` and
`AzureRedis:EntraAuthentication:Enabled`. A boolean gate fails when it reads
true with no configurator registered, and also when its value is neither blank nor a boolean, because
whoever wrote "yes" meant on.

Each adapter call leaves a receipt behind, a `HostIntegrationMarker` singleton
(`HostIntegrationMarker.cs`; for example `AzureMonitorExporterExtensions.cs`), and the tripwire
fails any presence gate that is set with no matching receipt. A key
holding only whitespace counts as unset. The message names the package and the call. A host
with a vault URI and no vault call fails with:

```text
KeyVault:Uri is set, but no Key Vault configuration source was added, so every secret the vault holds
is missing from configuration. Reference MMCA.Common.Azure.Startup (or MMCA.Common.Azure, which
includes it) and call builder.AddAzureKeyVaultConfiguration() early in Program.cs.
```

(The format is `"{key} is set, but {consequence}."`.) The same
validator refuses a host that sets more than one of the three key-ring gates, because two configured
rings are a split ring, not a stronger one: whichever registration runs last owns the repository, and
replicas that disagree mint cookies the others cannot decrypt.

The service-level twin is `CloudAdapterTripwire` (`CloudAdapterTripwire.cs`), registered by
`AddInfrastructure` (`DependencyInjection.cs`). It fails `NativePush:Enabled=true` when
`INativePushSender` is still the null default, naming the call
of each of the three push adapters, and applies the same rule to three opt-in framework features,
`Passkeys:Enabled`, `MachineClients:Enabled` and `AuditTrail:Enabled`. File storage deliberately has no check: a tripwire must fire on a key that declares intent,
and a `FileStorage` section is routinely shared across every service of a solution, including the ones
that never store files.

Order matters in two places, and both fail loudly. `AddAzureMonitorExporter()` throws when it runs
before `AddServiceDefaults()`, because the outbox-poll and probe filter processors must be registered
ahead of the exporter's batch processor, and
`AddGoogleCloudTelemetryExporter()` and `AddAwsTelemetryExporter()` carry the same guard
(`GoogleCloudTelemetryExporterExtensions.cs`, `AwsTelemetryExporterExtensions.cs`). An
adapter transport must be registered before `AddBrokerMessaging` resolves it
(`DependencyInjection.Messaging.cs`).

## The boundary is gated twice

A rule that lives in a guideline erodes the first time an SDK is one `dotnet add package` away. This
one is held by two gates that look at different evidence.

**At build time**, the `EnforceCloudVendorBoundary` target (`MMCA.Common.LayerEnforcement.targets`)
runs in every MMCA.Common source project except the five adapters: the targets file is imported only
for a project under `Source` whose name starts with `MMCA.Common` (`MMCA.Common/Directory.Build.props`),
and the target skips the adapters, so test and consumer projects are outside it. It fails a
`PackageReference` whose id starts with `Azure.`, `Microsoft.Azure.`, `AWSSDK.`, `Google.` or
`FirebaseAdmin`, equals `Grpc.Auth`, is one of the retired MassTransit vendor transports, or carries an
`.Azure` segment, and it fails a `ProjectReference` naming an adapter project,
each with its own error.

**At test time**, `CloudVendorIsolationTestsBase` (`CloudVendorIsolationTestsBase.cs`) judges the
compiled assemblies instead of the declared references, so a vendor type that arrives transitively is
caught too. A subclass names the assemblies that must stay neutral and any engine
allowance, and inherits two facts: no vendor type named and no vendor or adapter
assembly referenced. The rule bodies match the namespace roots `Azure`, `Microsoft.Azure`,
`Amazon`, `Google`, `FirebaseAdmin` and `Grpc.Auth` (where `Azure` and `Amazon` also cover the Service
Bus and SQS/SNS clients the native transports run on), the retired MassTransit vendor transports and the
adapter roots (`ArchitectureRules.CloudVendors.cs`), plus the matching assembly prefixes.

One detail in that list is worth copying for its own sake: the namespace roots carry **no trailing dot**,
because the rule engine matches whole namespace segments and an entry ending in a dot matches nothing, which
would make the type-level rule pass vacuously. A fitness test that cannot fail is worse than
no test, because it reads as coverage.

The build gate exempts exactly two references, and both are database engines rather than cloud
services: `Microsoft.EntityFrameworkCore.Cosmos` in Infrastructure, because Cosmos DB is one of the four
EF engines and brings `Microsoft.Azure.Cosmos` with it, and `Aspire.Hosting.Azure.CosmosDB` in
Aspire.Hosting, the AppHost-side emulator resource that never reaches a service process. The test gate in
MMCA.Common's own architecture tests carries one allowance, `Microsoft.Azure.Cosmos` in Infrastructure
(`Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/CloudVendorIsolationTests.cs`), and
Aspire.Hosting is not among the assemblies it holds, so the AppHost-side exemption belongs to
the build gate alone.

## How ADC and Store adopt it

Both consumers run on Azure, so the adoption is a set of Azure calls in each host. The services build
their hosts through `AddMmcaServiceHost`, which takes the adapter calls as callbacks and runs them in a
fixed order: configuration sources, then `AddServiceDefaults()`, then the after-service-defaults
callback (`ServiceHostBuilderExtensions.cs`), and later `AddInfrastructure`, the services
callback, the broker transports and the application pipeline. Both
order rules are therefore held by the host builder, not by each `Program.cs`. ADC's Identity service
shows every host-level call and its four service-level ones (condensed, comments shortened):

```csharp
// MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs (condensed)
var host = builder.AddMmcaServiceHost(new()
{
    // Runs first, so every eager bind can read vault values
    ConfigureConfigurationSources = b => b.AddAzureKeyVaultConfiguration(),

    AfterServiceDefaults = b =>
    {
        b.AddAzureMonitorExporter();   // no-op without the connection string
        b.AddAzureDataProtection();    // shared key ring; no-op without DataProtection:BlobStorageUri
    },

    ConfigureServices = b =>
    {
        var services = b.Services;
        var configuration = b.Configuration;
        services.AddAzureRedisEntraAuthentication(configuration);   // inert until its gate is set
        services.AddAzureBlobFileStorage(configuration);            // no-op unless FileStorage is complete
        services.AddAzureNotificationHubsPush(configuration);       // account erasure reaches the hub
    },

    // Registration only: production sets MessageBus:Provider=AzureServiceBus.
    RegisterBrokerTransports = services => services.AddAzureServiceBusTransport(),

    ConfigurePipeline = (pipeline, moduleHost) => pipeline
        .Register(moduleHost.RegisterModules)
        .Register(s => s.AddBrokerMessaging(builder.Configuration, IdentityBrokerConsumers.Register)),   // peer gRPC clients omitted
});
```

The provider string itself comes from the deployment, not the code: ADC's container apps carry
`MessageBus__Provider` = `AzureServiceBus` (`MMCA.ADC/infra/main.bicep`), and Store's do the same
(`MMCA.Store/infra/main.bicep`). The comment at the transport callback says what that buys: a
RabbitMQ or in-process run is unaffected by the registration (`Program.cs`).

The other ADC services follow the same lines: Conference (`MMCA.ADC.Conference.Service/Program.cs`;
vault, exporter, Redis, Blob storage, transport), Engagement (Redis, transport) and Notification (Redis, transport). The
Gateway makes the host-level calls directly, in the same order (`MMCA.ADC.Gateway/Program.cs`), and the web UI host passes them through the same callback names, with its key ring
(`MMCA.ADC.UI.Web/Program.cs`). Native push is a module call plus one host call: the
Notification module's `AddNotificationModule` calls `AddAzureNotificationHubsPush(configuration)`, safe
in every environment because it is a no-op until the `NativePush` section is enabled and complete
(`MMCA.ADC.Notification.API/DependencyInjection.cs`), and the Identity host makes the same
call so account erasure reaches the hub the devices are registered in
(`MMCA.ADC.Identity.Service/Program.cs`).

Store's shape is the same with fewer capabilities. Its three broker services build through
`AddMmcaServiceHost` with the vault source, the exporter, Redis Entra sign-in and the Service Bus
transport ahead of `AddBrokerMessaging` (for example `MMCA.Store.Sales.Service/Program.cs`), and Sales and
Identity add the key ring. The Gateway calls
`AddAzureKeyVaultConfiguration()`, `AddServiceDefaults()` and `AddAzureMonitorExporter()` in that order
(`MMCA.Store.Gateway/Program.cs`), and the web UI host adds the key ring through its
callbacks (`MMCA.Store.UI.Web/Program.cs`).

Neither consumer calls an AWS or Google method, and neither restores those packages. That is the point.

## Trade-offs, honestly

- **Every Azure host carries more calls.** The exporter, the transport, the key ring and the vault
  source are explicit calls in each host (`ADR-134`). The tripwire is what keeps a
  forgotten line from being a silent regression.
- **Registration order matters, twice.** Exporter after `AddServiceDefaults()`, transport before
  `AddBrokerMessaging`. `AddMmcaServiceHost` fixes both for a service, and both fail at startup with the
  fix in the message for a host wired by hand, which is the best an order dependency can do, but it is
  still an order dependency.
- **The core is cloud-neutral in its cloud services, not free of every Azure assembly.** The Cosmos
  engine brings `Microsoft.Azure.Cosmos` transitively, and both gates name that exemption explicitly
  (`MMCA.Common.LayerEnforcement.targets`, `CloudVendorIsolationTests.cs`). A third exemption is a deliberate edit to both gates.
- **Clouds are not interchangeable at the edges.** SQS caps a message delay at 900 seconds
  (`AmazonSqsTransport.cs`), and the pipeline shortens any longer redelivery interval to that cap
  rather than failing it (`AmazonSqsTransport.cs`, `BrokerTransportPolicies.cs`), so the
  framework default `[60, 600, 3600]` (`MessageBusSettings.cs`) runs as one minute, ten minutes and
  fifteen minutes on SQS. Metrics need a collector on both non-Azure clouds: the Google Telemetry API
  takes at most 200 data points per metric request and the .NET SDK cannot split one metric
  (`GoogleCloudTelemetryExporterExtensions.cs`), and the AWS call exports traces and logs only,
  because one request is capped at 1,000 data points, so metrics go through an ADOT collector
  (`AwsTelemetryExporterExtensions.cs`).
- **Emulators are not the clouds, and most live tiers are not merge gates.** The live-broker CI tiers
  cover all four transports (PostgreSQL, SQS/SNS against LocalStack, RabbitMQ and the Azure Service Bus
  emulator); only the RabbitMQ tier is a required check, and the PostgreSQL, LocalStack and Service Bus
  emulator tiers run outside the required contexts (`common-ArchitectureScorecard.md`,
  `MMCA.Common/AGENTS.md`). The cloud brokers are emulated, not live, and the AWS telemetry
  exporter has not been exercised against live X-Ray or CloudWatch Logs endpoints.

## Apply this even without MMCA

The pattern ports to any framework, internal platform or shared library that more than one deployment
consumes. Six steps:

1. **Draw the line at the package, not the namespace.** A vendor SDK in a core package is a dependency
   of every consumer, whatever namespace hides it. Adapter packages per vendor, referencing the core,
   never the reverse.
2. **Ship an inert or neutral default for every capability.** A null push sender, a storage service
   that fails each call with a named error, in-process messaging, OTLP telemetry. The core must run, and
   fail understandably, with no adapter at all.
3. **One call per capability, a no-op until configured.** A host that calls the method in every
   environment keeps one `Program.cs`; the configuration decides what is live. Keep the configuration
   keys stable across the move so deployments do not change.
4. **Make selection open, and keep the plug-in small.** A provider name as a string resolved against
   registered implementations, not an enum, and a transport contract that only moves bytes while the
   framework keeps the policy. Fail at registration when the name matches nothing, and put the package
   and the call in the message for the names you know.
5. **Fail startup on intent without implementation.** For each configuration key that declares "this
   host uses vendor X", have the adapter call leave a marker and check the pair at startup. Check only
   keys that declare intent; a shared section that every service sees is not one.
6. **Gate it twice, and test the gate.** A build check on declared package ids and an architecture test
   on compiled assemblies catch different leaks. Then pin each rule with a case that must fail, because a
   rule that matches nothing passes forever.

The rule of thumb: **a consumer should pay only for the cloud it runs on, and a host that forgot its
adapter should not start.**

---

**What we covered:** why cloud SDKs in a core package tax every consumer, how ADR-134 splits the
framework into a cloud-neutral core with inert defaults, four cloud adapter packages and a test adapter
with one call per capability, why the broker provider is an open string resolved against
`IBrokerTransport` registrations that only move bytes and why the database-only `PostgreSql` broker
belongs in the core, how passwordless PostgreSQL and Redis go through core configurator hooks, how
`HostIntegrationTripwire` and `CloudAdapterTripwire` turn a missing adapter call into a startup error
that names it, how `EnforceCloudVendorBoundary` and `CloudVendorIsolationTestsBase` hold the boundary
at build and test time, and how ADC and Store wire the Azure adapter through `AddMmcaServiceHost`
callbacks host by host.

*MMCA.Common is open source. Star the repo, read the 2-minute ADR-134 behind this pattern, or
`dotnet add package MMCA.Common.API` and build the monolith you can extract later.*
- Repo: `https://github.com/ivanball/MMCA.Common`
- This pattern's decision record: `Website/docs-src/adr/134-cloud-neutral-core-vendor-adapters.md`
- The full 34-category scorecard, §7, §10 and §32 included, lives in
  `Website/docs-src/governance/common-ArchitectureScorecard.md` in the docs site.

*Previous: Article 52, "Finishing identity: second factor, email confirmation and stored permission
grants." Next in the series: Article 54, ["Borrowed and Machine Identities: Read-Only View-As and OAuth Client
Credentials"](borrowed-and-machine-identities.md).*

*Tags: .NET, C Sharp, Cloud Computing, Microservices, Software Architecture*

*Notes: 2026-12-24: line numbers and repeated citations removed from the body; the Cosmos exception is stated beside the "no cloud SDK" rule (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:62`, `MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:144-160`); scorecard evidence is 2026-12-18 at v1.346.0 (`Website/docs-src/governance/common-ArchitectureScorecard.md:5`), scores unchanged.
verified type/behavior names with path:line (all read this run). Re-verified 2026-12-11 against
MMCA.Common v1.344.0 (`MMCA.Common/FACTS.md:14`; ADC and Store pin 1.344.0), 30 published packages
(`FACTS.md:20`), 218 fitness test methods across 87 abstract `*TestsBase` classes (`FACTS.md:98`).
First written 2026-10-29 to give ADR-134 and functional group G29 an article cell. Change history
(ledger only, not narrated in the body): the 2026-12-11 refresh re-anchored every moved citation,
dropped the retired-AWS-key-ring sentence (no retired-key check exists in
`HostIntegrationTripwire.cs` any more), added `AuditTrail:Enabled` as the third opt-in feature
`CloudAdapterTripwire` checks (`CloudAdapterTripwire.cs:53-59`, `:87`; ADR-134 revision 2026-12-08,
`ADR-134:60-62`), named the PostgreSQL receiver's delivery limit as the one exception to "a transport
only moves bytes" (`IBrokerTransport.cs:14-15`), corrected the PostgreSQL broker's three tables to
subscriptions, queued messages and dead letters (`PostgreSqlBrokerTransport.cs:12-14`,
`MessageBusProviders.cs:22-26`), and corrected the CI trade-off: the RabbitMQ live tier is a required
check (`common-ArchitectureScorecard.md:74`, `MMCA.Common/AGENTS.md:36`, `:39`). The 2026-11-25 refresh
was a structural rewrite. MassTransit left MMCA.Common in v1.316.0 (scorecard
`common-ArchitectureScorecard.md:74`), so the transport section describes the native contract
(`IBrokerTransport.Register(IServiceCollection, BrokerTransportContext)` and `MaxRedeliveryDelay`) in
place of the `IBusRegistrationConfigurator` one; the `PostgreSql` broker is described as framework code
on Npgsql; the "every consumer restores the SQL transport" and "an IAM-only broker database cannot
migrate at startup" trade-offs were dropped (no MassTransit PackageVersion exists; the only mention is
the ban comment at `MMCA.Common/Directory.Packages.props:174`; the migration runs on the shared data
source, `PostgreSqlBrokerTransport.cs:34-37`); the SQS-specific `[60, 300, 900]` default and the
over-cap-interval failure were replaced by the shared clamp; the RabbitMQ `EnableDelayedRedelivery`
sentence was replaced by the per-transport scheduling line; the adapter count went from three plus a
test adapter to four plus a test adapter (`MMCA.Common.Azure.Startup`); the table gained the Azure
PostgreSQL and Redis Entra calls and the AWS telemetry exporter; the tripwire section gained the four
boolean gates and the Passkeys/MachineClients checks; the adoption section was
rewritten around `AddMmcaServiceHost` callbacks; the CI trade-off was set to four live-broker tiers;
the footer points at Article 54. Code blocks: the two transport calls are verbatim
(`AzureServiceCollectionExtensions.cs:156-157`, `AwsServiceCollectionExtensions.cs:86-87`); the ADC block
is condensed from `MMCA.ADC.Identity.Service/Program.cs:76-293` (comments shortened to one line each,
`LogFilePath`, `ModuleAssemblies`, `Authentication` and every other registration in `ConfigureServices`
trimmed, the four export and invitation clients inside the pipeline trimmed); the tripwire message is
assembled from the format string `HostIntegrationTripwire.cs:175` and the consequence text `:99`,
line-wrapped for width. The SQS one/ten/fifteen-minute sequence is derived by applying the clamp at
`BrokerTransportPolicies.cs:80-85` to the default at `MessageBusSettings.cs:197` with the 900-second cap
at `AmazonSqsTransport.cs:46`.*
- *ADR-134 (`Website/docs-src/adr/134-cloud-neutral-core-vendor-adapters.md`), Status at `:3-62`
  (revised 2026-12-06 to describe the native transports, `:53-59`, and 2026-12-08, `:60-62`, so the
  2026-11-25 flag that the ADR still described the MassTransit-era transport is closed): the
  decision sentence (`:81-82`), four cloud adapters and one test adapter (`:85-88`), the Startup package
  rationale (`:89-94`), the Google adapter's missing transport (`:212-213`), the test adapter
  (`:214-216`), unchanged configuration keys (`:217-222`), the new-calls trade-off (`:441-443`) and the
  rejected PostgreSQL-in-Gcp alternative (`:519-522`).*
- *Adapter calls (paths rooted at `MMCA.Common/Source/Hosting/`): Azure Startup
  `MMCA.Common.Azure.Startup/AzureKeyVaultConfigurationExtensions.cs:80`, `AzureDataProtectionExtensions.cs:54`,
  `AzureMonitorExporterExtensions.cs:55` (order guard `:57-65`, gate and no-op `:67-72`, marker `:76`,
  `UseAzureMonitor` `:86`). Azure `MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:44`
  (`AddAzureBlobFileStorage`, no-op returns `:51-62`), `:97` (`AddAzureNotificationHubsPush`),
  `:156-157` (`AddAzureServiceBusTransport`, registration-only remark `:152-153`), `:183`
  (`AddAzurePostgreSqlEntraAuthentication`, TLS rule `:169-172`, `:195-197`), `:232`
  (`AddAzureRedisEntraAuthentication`, scope `:213-223`); `PostgreSql/AzurePostgreSqlEntraAuthenticationConfigurator.cs:23`
  (4-minute refresh `:26`); `MMCA.Common.Azure.csproj:31` (`Microsoft.Data.SqlClient.Extensions.Azure`),
  `:39` (references Startup). AWS `MMCA.Common.Aws/AwsSecretsManagerConfigurationExtensions.cs:82`,
  `AwsDataProtectionExtensions.cs:70`, `AwsServiceCollectionExtensions.cs:51` (`AddS3FileStorage`),
  `:86-87` (`AddAmazonSqsTransport`), `:108` (`AddAwsRdsIamAuthentication`), `:174` (`AddAmazonSnsPush`),
  `AwsTelemetryExporterExtensions.cs:89` (order guard `:91-99`, marker `:122`, 1,000-point metrics
  rationale `:66-69`, not-exercised-live remark `:72-74`); `Messaging/AmazonSqsTransport.cs`
  `MaxDelaySeconds` 900 `:46`, `MaxRedeliveryDelay` `:65`, clamp remark `:28-30`;
  `Rds/RdsIamAuthenticationConfigurator.cs:20` (10-minute refresh `:24`). Google Cloud
  `MMCA.Common.Gcp/GoogleSecretManagerConfigurationExtensions.cs:82`, `GoogleCloudDataProtectionExtensions.cs:77`,
  `GoogleCloudTelemetryExporterExtensions.cs:101` (metrics rationale `:78-86`, order guard `:103-111`),
  `GcpServiceCollectionExtensions.cs:49` (`AddGoogleCloudStorage`), `:91` (`AddCloudSqlIamAuthentication`),
  `:149` (`AddFirebaseCloudMessagingPush`); `CloudSql/CloudSqlIamAuthenticationConfigurator.cs:23`
  (1-minute refresh `:26`). No Redis call exists in either the AWS or the Google adapter (Grep for
  `Redis` over the `.cs` files of both trees: zero matches this run; the only hits in those trees are
  transitive entries in each adapter's `packages.lock.json`), the basis for the two "none" cells.*
- *Core messaging (paths rooted at `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/`):
  `Messaging/MessageBusSettings.cs:26` (`Provider`, default `InProcess`), `:197`
  (`DefaultRedeliveryIntervalsSeconds` `[60, 600, 3600]`), clamp remark `:206-208`, per-transport
  scheduling `:215-217`; `Messaging/Transports/MessageBusProviders.cs:10` (case-insensitive `:4-8`,
  `InProcess` `:16`, `RabbitMq` `:19`, `PostgreSql` `:28` with its three-table remark `:22-26`,
  `KnownAdapterTransports` `:35-40`);
  `Messaging/Transports/IBrokerTransport.cs:23` (boundary remark and PostgreSQL delivery-limit exception
  `:8-15`, `Name` `:29`, `MaxRedeliveryDelay` `:36`, `Register` `:38-53`, startup-throw remark `:47-48`);
  `Messaging/Transports/BrokerTransportPolicies.cs:66-86` (`BuildRedeliveryIntervals` overload, clamp
  `:80-85`);
  `Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:40` (three tables and any-PostgreSQL
  rationale `:11-17`, `pg_notify` and `SKIP LOCKED` `:19-21`, no delay cap `:21-23`, shared data source
  including the migration `:34-37`, `Name` `:59`, `MaxRedeliveryDelay` null `:62`, `CreateStore`
  `:118-120`);
  `DependencyInjection.Messaging.cs:66` (`AddBrokerMessaging`, in-process exit `:75-78`,
  resolve-before-register `:85-87`, pipeline with delay cap `:116-135`, `transport.Register` `:184-192`),
  `AddBrokerTransport` `:208` (order and idempotence remark `:197-205`, `TryAddEnumerable` `:217`),
  `ResolveBrokerTransport` `:233-266` (known-adapter remedy `:261`, other-name remedy `:262`, throw
  `:264-265`).*
- *Core persistence and tripwires: `Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs:23`
  (`Configure` `:27`, none-registered path `:12-13`); `DependencyInjection.Persistence.cs:24`
  (`AddNpgsqlDataSourceConfigurator`, enumerable `:28`, keyed data source `:32-34`);
  `Configuration/CloudAdapterTripwire.cs:34` (no file-storage check and `FileStorage.NotConfigured`
  `:26-30`, `NativePush:Enabled` `:37`, Passkeys, MachineClients and AuditTrail keys `:44`, `:51`, `:59`
  (docs `:39-59`) and checks `:74-85` plus `AddAuditTrailFailure` `:87`, null-sender check `:89-90`,
  message naming all three push calls `:93`), registered at `DependencyInjection.cs:289-291`.
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/`: `Integrations/HostIntegrationTripwire.cs:15`
  (rationale `:6-11`, presence gates `:20`, `:23`, `:26`, `:29`, `:32`, `:40`, `:43`, `:46`, `:49`,
  boolean gates `:56`, `:62`, `:68`, `:74`, key rings `:76-82`, `Validate` `:87`, vault consequence `:99`,
  multi-ring failure `:158-166`, `Check` `:171-177`, format `:175`, `CheckBooleanGate` `:179-193`,
  `IsSet` `:195`, `ReadBooleanGate` `:202-211`; no retired-key check exists in the file);
  `Integrations/HostIntegrationMarker.cs:10`; registered at `Extensions.cs:64-67`; OTLP gate
  `Extensions.Telemetry.cs:217-226` (`AddOpenTelemetryExporters`, doc `:206-216`).
  `MMCA.Common/Source/Hosting/MMCA.Common.ServiceHost/`: `ServiceHostBuilderExtensions.cs:65`
  (`AddMmcaServiceHost`; configuration sources `:79`, `AddServiceDefaults` `:85`, after-defaults `:86`,
  `AddInfrastructure` `:146`, services `:153`, broker transports `:156`, pipeline `:158`);
  `MmcaServiceHostOptions.cs:35`, `:66`, `:72`, `:78`, `:84`.*
- *Gates: `MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets` (package-id rule comment
  `:133-140`, retired MassTransit ids `:135-136`, exemption comment `:142-149` with the Cosmos-transitive
  note `:144-147`, five-adapter property `:153`, `EnforceCloudVendorBoundary` `:155`, exemptions
  `:159-160`, id patterns `:162-172`, adapter `ProjectReference` rule `:173-174`, errors `:176-177`,
  `:178-179`); imported at `MMCA.Common/Directory.Build.props:189-190`.
  `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/CloudVendorIsolationTestsBase.cs:16`
  (runtime-half remark `:10-13`, `CloudNeutralAssemblies` `:19`, `AllowedVendorPrefixes` `:25-26`, the two
  facts `:28-30`, `:32-34`); `Rules/Layering/ArchitectureRules.CloudVendors.cs:8-15` (scope remark),
  `:28-44` (`CloudVendorDependencies`, no-trailing-dot comment `:30-31`) and `:51-65`
  (`CloudVendorAssemblyPrefixes`); `MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Layering/CloudVendorIsolationTests.cs:21-29`
  (assemblies, Aspire.Hosting absent), `:34` (Cosmos allowance).*
- *MMCA.ADC adoption (paths rooted at `MMCA.ADC/Source/`): `Services/MMCA.ADC.Identity.Service/Program.cs`
  `:76` (`AddMmcaServiceHost`), `:88` (vault), `:95` (exporter), `:103` (key ring), `:125` (Redis),
  `:208` (Blob), `:210-213` (account-erasure comment), `:214` (push), `:239-242` (registration-only
  comment), `:243` (transport), `:286-292` (pipeline, `AddBrokerMessaging` `:292`);
  `Services/MMCA.ADC.Conference.Service/Program.cs:88`, `:103`, `:124`, `:226`, `:280`, `:316`, `:364`;
  `Services/MMCA.ADC.Engagement.Service/Program.cs:59`, `:71`, `:76`, `:86`, `:147`, `:231`;
  `Services/MMCA.ADC.Notification.Service/Program.cs:58`, `:70`, `:85`, `:91`, `:97`, `:121`;
  `Hosts/MMCA.ADC.Gateway/Program.cs:75`, `:77`, `:82`; `Hosts/UI/MMCA.ADC.UI.Web/Program.cs:40`, `:47`,
  `:48`; `Modules/Notification/MMCA.ADC.Notification.API/DependencyInjection.cs:30`
  (`AddNotificationModule`), no-op remark `:37`, call `:39`. Provider: `MMCA.ADC/infra/main.bicep:2801`
  (repeated `:3071`, `:3241`, `:3410`). The only adapter packages pinned are `MMCA.Common.Azure`,
  `MMCA.Common.Azure.Startup` and `MMCA.Common.Testing.Azure`, all 1.344.0
  (`MMCA.ADC/Directory.Packages.props:176`, `:180`, `:181`; Store `MMCA.Store/Directory.Packages.props:37`,
  `:41`, `:38`), which is the basis for "neither restores those packages".*
- *MMCA.Store adoption (paths rooted at `MMCA.Store/Source/`): `Services/MMCA.Store.Sales.Service/Program.cs:52`,
  `:64`, `:77`, `:83`, `:94`, `:125`, `:140`; `Services/MMCA.Store.Identity.Service/Program.cs:38`, `:49`,
  `:57`, `:63`, `:78`, `:120`, `:126`; `Services/MMCA.Store.Catalog.Service/Program.cs:33`, `:43`, `:47`,
  `:81`, `:103`, `:111`; `Hosts/MMCA.Store.Gateway/Program.cs:67`, `:69`, `:74`;
  `Hosts/UI/MMCA.Store.UI.Web/Program.cs:39`, `:45`, `:50`. Provider: `MMCA.Store/infra/main.bicep:2459`
  (repeated `:2673`, `:2822`).*
- *Verifier fixes (2026-11-25): Identity's service-level Azure calls counted as four, with the push call
  added to the condensed block (anchors now `MMCA.ADC.Identity.Service/Program.cs:125`, `:208`, `:214`,
  `:243`); native push described as the module call plus the Identity host call made for account erasure
  (`MMCA.ADC.Notification.API/DependencyInjection.cs:30`, `:39`; `MMCA.ADC.Identity.Service/Program.cs:210-214`);
  the `MMCA.Common/UPGRADING.md:988-996` gate table citation dropped from the trade-off and from this
  ledger, because it is a historical Azure-only table whose FileStorage row disagrees with the current
  tripwire (`CloudAdapterTripwire.cs:26-30`); the footer quotes Article 54's full title.*
- *Rubric and scorecard: §7 Microservices Readiness
  (`Website/docs-src/governance/ArchitectureEvaluationCriteria.md:251`, Anti-Corruption Layer criterion
  `:263`, vendor-model red flag `:270`, weight 3 `:272`); §10 Messaging and Integration Architecture
  (`:329`); §32 Dependency and Supply-Chain Management (`:843`, transitive-review criterion `:852`,
  unaudited-transitive red flag `:859`, weight 3 for a published framework `:861`). Scores:
  `Website/docs-src/governance/common-ArchitectureScorecard.md:71` (§7 weight 3, Maturity 4,
  Implementation 9), `:74` (§10 weight 3, Maturity 4, Implementation 8; four live-broker tiers, the
  RabbitMQ one required), `:96` (§32 weight 3, Maturity 4, Implementation 9), evidence as of 2026-12-08
  at v1.341.0 (`:5`). Group G29 Common Cloud Provider Adapters
  (AWS, Azure, GCP) (`Website/docs-src/onboarding/00-group-taxonomy.md:83`, chapter
  `group-28-common-cloud-provider-adapters.md`; not re-read this run).*

- Full series index: https://ivanball.github.io/writing.html
