# ADR-066: Broker Transport Selection and Dev/Prod Parity

## Status
Accepted (2026-08-07). Revised 2026-08-14 (source citations re-anchored; the ADC AppHost comment
that used to say no `WithBroker()` was wired has been corrected in code, so the trade-off recording
it is restated). Revised 2026-09-01 (the Service Bus emulator parity tier is authoritative and
deploy-gating in BOTH consumers, ADC since 2026-08-31 as TD-17 and Store immediately after, so the
"both jobs are continue-on-error" record and the "no gating check exercises the production
transport" trade-off are rewritten; the dedicated `app-clients` SAS sourcing is recorded for both
repos rather than Store alone; and the emulator fixture is now framework code, `ServiceBusEmulatorFixtureBase`
in `MMCA.Common.Testing` since v1.178.0, subclassed by both consumers instead of hand-copied into
each, so the bullet that described a per-repo fixture shape is restated around the shipped base).
The same 2026-09-01 revision records the local Service Bus emulator path, which the Decision did not
mention at all: a second `WithBroker` overload and `AddServiceBusEmulatorBroker` ship in
`MMCA.Common.Aspire.Hosting`, and ADC's AppHost now selects between the two brokers on
`ADC_BROKER=servicebus` rather than calling `WithBroker()` per service, so the local-development
bullet is split in two and the source citations are re-anchored. Revised 2026-09-03 (citations
re-anchored after file moves inside `MMCA.Common`: `MessageBusSettings.cs` now sits under
`Messaging/` and the shared test fixture bases under `MMCA.Common.Testing/Fixtures/`; the Azure
Service Bus emulator host build moved out of `ConfigureBrokerTransport` into the
`ServiceBusEmulatorSupport` helper, so the bullet describing that branch is restated).
Revised 2026-09-07 (the single shared client SAS is replaced by a rule per service in both
consumers, so broker rights and rotations are scoped to one service). Revised 2026-09-19 (no
`app-clients` rule is named anywhere in either template, so the tier-and-rights bullet, the `Manage`
trade-off and the 2026-09-07 revision are restated around the seven per-service rules that actually
exist and are named here; the claim that a namespace-level rule survives beside them is dropped,
because both templates record the opposite in a comment above the rules). Revised 2026-10-01
(Store's AppHost now carries the same `STORE_BROKER=servicebus` emulator opt-in as ADC, so both
consumers can run the production transport locally; see Revision below). Revised 2026-10-06: the
broker selector both AppHosts use is now the framework's `BrokerSelection` rather than a repo-local
helper, ADC's per-service broker secret is recorded alongside Store's, and anchors are re-verified.
Revised 2026-10-07: ADC's `cross-service-freshness` gate is now a step of one consolidated
`freshness` deploy job rather than a job of its own, so the gate citation is restated, and the ADC
anchors are refreshed after the v1.233.0 release.
Revised 2026-10-19: the Helpdesk broker registration is a `Register` step of
`AddMmcaApplicationPipeline`; anchor re-pointed (see Revision below).
Revised 2026-10-21: anchors refreshed after the Common Aspire hosting, both Bicep templates and both
deploy workflows grew; no change in what they show.
Revised 2026-10-24: `MessageBus:Provider` is a string resolved against registered `IBrokerTransport`s, Azure Service Bus and Amazon SQS are adapter transports, and a configured redelivery list now replaces the default ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)); the Decision's provider, emulator and retry bullets are corrected in place. See Revision (2026-10-24) at the end.
Revised 2026-10-25: `PostgreSql` is a third built-in provider, MassTransit v8's SQL transport on PostgreSQL and the broker option for Google Cloud, recorded as a new Decision bullet with a hand-written Pub/Sub transport as a rejected alternative; the Decision's `AddBrokerMessaging` anchors are re-verified. See Revision (2026-10-25) at the end.
Revised 2026-10-26: anchors refreshed after later Common, AppHost, Bicep and deploy workflow edits moved them; the `CHANGELOG.md` citations now name their release heading. See Revision (2026-10-26) at the end.
Revised 2026-10-28: anchors refreshed after later edits to both Bicep templates and `CHANGELOG.md` moved them; the Store per-app secret names are spelled out. See Revision (2026-10-28) at the end.
Revised 2026-11-23: the Azure Service Bus transport can sign in to a namespace with a managed identity, and both Bicep templates carry that path behind default-off `useEntraServiceBus` and `disableServiceBusLocalAuth` flags; services attach the broker through `WithMmcaServiceInfrastructure`; anchors refreshed. See Revision (2026-11-23) at the end.
Revised 2026-12-06: MassTransit is gone (v1.316.0), so the retry, PostgreSQL, emulator-fixture and Alternatives text now describes the framework's own transports and shared receive pipeline ([ADR-118](118-message-transport-library-policy.md) Amendment 2026-11-23); RabbitMQ redelivers through delay queues without a plugin; and both templates declare the Service Bus topology with `ProvisionTopology=false`, so the per-service rules carry `Send` + `Listen` without `Manage` and ADC grants Data Sender and Data Receiver. Which broker runs where is unchanged. See Revision (2026-12-06) at the end.
Revised 2026-12-08: the AppHost note the trade-offs cited as drifted now matches the helper, so the stale-comment examples are two ADC Bicep notes, Engagement's and Notification's, that still say the transport creates topology and the rule carries `Manage`; anchors refreshed after later ADC and Store template, workflow and AppHost edits. See Revision (2026-12-08) at the end.
Revised 2026-12-18: the emulator and cross-service jobs are required checks on ADC pull requests, so a Service Bus regression blocks the merge in ADC, while in Store it blocks a deploy only once the newest proof is past the 5-day window; the freshness gates accept any run that has both jobs green; `ProvisionTopology=false` and the origin-signing key are recorded among the settings that differ in production; and the emulator tier is scoped to the consumers beside Common's own non-required one. See Revision (2026-12-18) at the end.
Revised 2027-01-01: a broker host must configure `Application:Namespace`, the prefix of every topic, or registration fails, and every service of one application shares the value; Helpdesk's transport is described as a configuration choice, since its host also registers the Azure Service Bus adapter and the app template's deploy recipe selects it. See Revision (2027-01-01) at the end.
## Context
ADR-003 decides that integration events leave an aggregate through the outbox and are published by
`OutboxProcessor` via `IMessageBus`, and it settles the *dispatch* question ("in-process for the
monolith, a broker once a module is extracted").
[ADR-118](118-message-transport-library-policy.md) decides the transport library (since v1.316.0
none: the transports are framework code over the vendor SDKs). Neither decides **which broker actually runs**: local development and
production run different products (RabbitMQ in a container versus a managed Azure Service Bus
namespace), and that difference is exactly the kind of thing that leaks into code, into per-service
appsettings, or into a class of failure that only appears after a deploy.

Three questions were open and are answered here: which transport each environment gets and who
supplies it, what keeps the two transports behaving the same, and how the production-only transport
gets exercised before production sees it.

## Decision
Keep **one** `IMessageBus` abstraction with a **named transport selector** (three built-in values plus any registered adapter transport), choose the value at
the deployment edge (never in application code), configure both broker transports identically, and
carry a dedicated test tier for the transport that only production uses.

- **Named providers, one abstraction.** `MessageBusSettings.Provider` is a string: `InProcess`,
  `RabbitMq` and `PostgreSql` are built in
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs`), and `AzureServiceBus` and `AmazonSqs` name the adapter transports MMCA.Common.Azure
  and MMCA.Common.Aws register (see the Revision (2026-10-24) at the end). All of them are framework
  code over the vendor SDKs, with no messaging library referenced
  (`MMCA.Common/Directory.Packages.props`). The value is bound from the `MessageBus` section
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`) and
  defaults to `InProcess`. `AddBrokerMessaging`
  returns the container untouched for `InProcess`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`); for any
  broker value it replaces `IMessageBus` with `BrokerMessageBus` and `IEventBus` with
  `BrokerEventBus`, so the outbox becomes the only delivery channel. No application or
  domain code names a transport.
- **A broker host must name its application.** Every topic is prefixed with `Application:Namespace`
  (`BrokerTopology.TopicFor`,
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Broker/BrokerTopology.cs`), so two
  applications on one broker never publish onto each other's topics. For any provider but
  `InProcess`, `AddBrokerMessaging` throws at registration when the key is blank
  (`EnsureApplicationNamespaceConfigured`, `DependencyInjection.Messaging.cs`): the fallback is the
  host's own application name, which differs per service, so publishers and consumers would sit on
  different topics and lose events without an error. Every service of one application therefore sets
  the same value: `adc` in the `appsettings.json` of ADC's four services, `store` in that of
  Store's three, and `helpdesk` from Helpdesk's AppHost
  (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs`).
- **Local development defaults to RabbitMQ, wired by the AppHost.** `AddMessageBroker()` provisions
  the RabbitMQ container with the management plugin
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`), and the
  `WithBroker` overload taking a `RabbitMQServerResource` attaches it to a project resource with
  `WithReference` + `WaitFor` and sets `MessageBus__Provider=RabbitMq`. Every extracted
  service gets a broker: ADC's four
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`) and Store's three
  (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`), each by passing
  `withBroker` to `WithMmcaServiceInfrastructure`, which applies it through `WithSelectedBroker`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`).
  The RabbitMQ branch is framework code: `BrokerSelection.AddSelectedBroker`
  calls `AddMessageBroker().WithLifetime(ContainerLifetime.Persistent)`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs`). The developer
  sets nothing: the orchestrator owns the choice.
- **The same local stack can run the production transport, per developer and opt-in.** A second `WithBroker`
  overload takes a `ServiceBusEmulatorResource` and sets `MessageBus__Provider=AzureServiceBus` plus the
  emulator's AMQP connection string and `MessageBus__EmulatorAdminEndpoint` (the three variables in
  `Extensions.cs`, the setting it binds to in `MessageBusSettings.cs`). The resource is framework code too:
  `AddServiceBusEmulatorBroker` runs the pinned `azure-messaging/servicebus-emulator:2.0.1` container against
  the AppHost's existing SQL Server rather than a second engine (`Extensions.cs`, `WithImage`,
  `ServiceBusEmulatorImageTag`). The transport, written on the Azure.Messaging.ServiceBus SDK alone, picks its
  endpoint in a fixed order
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`, `ResolveEndpoint` and
  its doc). A configured `MessageBus:AzureServiceBus:FullyQualifiedNamespace` wins: the transport signs in
  with a Microsoft Entra token from `DefaultAzureCredential`, pinned to
  `MessageBus:AzureServiceBus:ManagedIdentityClientId` when that is set. With neither a namespace nor a
  connection string, registration fails naming both. Otherwise the emulator keys off one marker and nothing
  else: when the connection string carries `UseDevelopmentEmulator=true`
  (`ServiceBusEmulatorSupport.IsEmulatorConnectionString`), the management-plane connection string is derived
  from `MessageBus:EmulatorAdminEndpoint` through `BuildAdminConnectionString`; otherwise the one connection
  string serves both planes. The helper is
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs`
  (`IsEmulatorConnectionString`, `BuildAdminConnectionString`). Both consumers are wired for it, through one
  framework selector rather than per-repo code: `BrokerSelection` in `MMCA.Common.Aspire.Hosting` (shipped in
  v1.231.0) reads a named environment variable (`IsServiceBusSelected`,
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs`), provisions the emulator when it
  reads `servicebus` and RabbitMQ otherwise, and returns an attach delegate (`AddSelectedBroker`) that
  `WithSelectedBroker` applies to each service. The delegate exists because the two `WithBroker` overloads
  take different resource types, so the choice cannot be one variable handed to one call. ADC's AppHost makes
  that choice once on `ADC_BROKER` (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, rationale) and
  Store's on `STORE_BROKER` (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`, rationale). Unset is
  the default in both, so the everyday inner loop pays neither the extra container nor its warm-up.
- **Production is Azure Service Bus, injected by Bicep.** Each service container app receives
  `MessageBus__Provider=AzureServiceBus` plus a `MessageBus__ConnectionString` secret reference:
  ADC at `MMCA.ADC/infra/main.bicep` (identity, conference, engagement, notification); Store at
  `MMCA.Store/infra/main.bicep` (identity, catalog, sales). Every service in both repos reads its own per-service secret: Store
  names a distinct secret reference per app (`service-bus-connection-string-identity`, `-catalog`, `-sales`), while ADC keeps the plain name
  `service-bus-connection-string` and resolves it to the Key Vault secret belonging to that one
  service (`MMCA.ADC/infra/main.bicep`; each app's secret entry). Both templates also carry a `useEntraServiceBus` switch,
  default `false` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`): set, each app
  additionally receives `MessageBus__AzureServiceBus__FullyQualifiedNamespace` and
  `MessageBus__AzureServiceBus__ManagedIdentityClientId` (ADC; Store), the client id of the
  identity the app runs as: one shared apps identity by default, a per-app identity only under
  `usePerAppIdentities` (ADC; Store). The transport then
  signs in with that identity instead of the key, and ADC then sends an empty connection string in
  place of the secret reference. The service code is the same one the AppHost runs locally:
  the AppHost starts each project from source (`AddDotnetProject`, ADC `Program.cs`, Store
  `Program.cs`), while production runs images built from each service's Dockerfile
  (`MMCA.ADC/.github/workflows/deploy.yml`). The broker settings that differ are the
  provider, the connection string, `MessageBus__ProvisionTopology=false` (ADC; the topology
  bullet below), which neither AppHost sets, so a local run provisions its topology and production
  does not, and the origin-signing key. With the switch on the namespace pair is added. Bicep also
  sets `MessageBus__QueueName` (ADC), to the value each service's `appsettings.json` already
  carries. Both sides set the origin-signing variables, each under its own key and key id: `adc1` and
  `store1` in Bicep, `local` in both AppHosts (ADC
  `MMCA.ADC/infra/main.bicep`, `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`; Store
  `MMCA.Store/infra/main.bicep`, `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`; the local values come from the
  framework's `WithOriginSigning`, `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/OriginSigningExtensions.cs`).
- **PostgreSQL is a built-in broker for any host whose database can carry one.**
  `MessageBus:Provider=PostgreSql` selects `PostgreSqlBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`, name), returned by `ResolveBrokerTransport` without an adapter call
  (`DependencyInjection.Messaging.cs`). It is framework code on Npgsql: subscriptions, queued
  messages and dead letters are three tables of one PostgreSQL database, so any PostgreSQL is the
  broker (`PostgreSqlBrokerTransport.cs`); a publish wakes receivers with `pg_notify`, a
  receiver claims rows with `FOR UPDATE SKIP LOCKED`, and a delayed redelivery is a row hidden until
  its `visible_after`. It is the broker option for Google Cloud, for which MMCA.Common.Gcp
  registers no transport of its own (introduced under `[1.257.0]`, `MMCA.Common/CHANGELOG.md`, heading; rewritten on Npgsql under `[1.316.0]`, heading). It reads the shared
  broker connection string and fails at registration without one (`PostgreSqlBrokerTransport.cs`).
  When an `INpgsqlDataSourceConfigurator` is registered the transport runs on the SAME shared
  `NpgsqlDataSource` the PostgreSQL contexts use for that connection string, the startup migration
  included, otherwise on a data source of its own, so an IAM token provider
  reaches the broker and its schema migration alike
  ([ADR-113](113-postgresql-as-a-first-class-engine.md) decision 10). The optional
  `MessageBus:PostgreSql:Schema` and `Role` keys
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSettings.cs`) both default to `transport` (effective values), and
  `MessageBus:PostgreSql:MigrateOnStartup` (default `true`) creates them at startup; a host
  whose deployment creates the schema separately turns it off. The transport registers the migrator
  itself, ahead of its receiver, and hosted services start in registration order, so the tables exist
  before any receiver starts (`PostgreSqlBrokerTransport.cs`, receiver); a consuming host
  also runs a dead-letter cleanup service.
- **One resolution order for the connection string.** `ResolveBrokerConnectionString` prefers an
  explicit `MessageBus:ConnectionString`, then `ConnectionStrings:rabbitmq`, then
  `ConnectionStrings:messaging` (`DependencyInjection.Messaging.cs`, fallbacks). Aspire's `WithReference` and
  Bicep's `secretRef` therefore both land on a path the host already reads, and the transport
  selector stays separate from the credential. The one credential that does not travel this path is
  the Azure Service Bus namespace sign-in: a configured
  `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is read by the transport itself and wins over
  any resolved connection string (`AzureServiceBusTransport.cs`).
- **Retry and redelivery policy is identical on every transport.** One framework receive pipeline,
  `BrokerReceivePipeline`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`),
  owns origin restore, the inbox, in-process retry, second-level redelivery and the dead-letter
  decision for every transport (`MMCA.Common/CHANGELOG.md`, under `[1.316.0]`), and
  `AddBrokerMessaging` registers it once per host (`DependencyInjection.Messaging.cs`). The
  policies are pure functions of one settings object in `BrokerTransportPolicies`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs`):
  `RetryDelay` doubles `RetryMinIntervalSeconds` per retry up to `RetryMaxIntervalSeconds`,
  and `BuildRedeliveryIntervals` maps the redelivery list, clamped to the transport's delay cap; the backpressure knobs (`PrefetchCount`, `ConcurrentMessageLimit`) are read by each
  transport directly. The values: `RetryLimit` 5, `RetryMinIntervalSeconds` 1,
  `RetryMaxIntervalSeconds` 30 (`MessageBusSettings.cs`). A transport contributes
  only how it delays a message and how far, declared as `IBrokerTransport.MaxRedeliveryDelay` and
  handed to the pipeline (`DependencyInjection.Messaging.cs`). Azure Service Bus
  schedules a copy on the queue with no cap
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`);
  RabbitMQ parks it in one delay queue per interval whose message time to live returns it to the
  host queue, so it needs no plugin
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`); PostgreSQL pushes the row's `visible_after` out (`PostgreSqlBrokerTransport.cs`); Amazon SQS caps the delay at 15 minutes
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs`). Second-level
  redelivery therefore runs on every transport, the Aspire RabbitMQ container included.
- **Service Bus Standard tier is forced by the topology; the topology is declared in Bicep, so the rules carry
  only `Send` + `Listen`.** Both namespaces are `Standard`/`Standard` (`MMCA.ADC/infra/main.bicep`,
  `MMCA.Store/infra/main.bicep`) because the transport publishes each event on its own topic and binds each
  consuming host to it with a subscription that forwards into the host's queue, and Basic supports queues only
  (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). The transport can provision that topology
  itself: with `MessageBus:ProvisionTopology` on (the default, `MessageBusSettings.cs`) it registers
  `AzureServiceBusTopologyProvisioner` (`AzureServiceBusTransport.cs`) and creates the entities idempotently.
  Neither consumer uses that in production: both templates declare every queue, topic and subscription (ADC in
  `MMCA.ADC/infra/main.bicep`, Store in `MMCA.Store/infra/main.bicep`) and set
  `MessageBus__ProvisionTopology=false` on every service app. There is no shared client rule: each container
  app owns a namespace authorization rule of its own carrying `Send` + `Listen` and no `Manage`. ADC declares
  four (`identity-service`, `conference-service`, `engagement-service`, `notification-service` in
  `MMCA.ADC/infra/main.bicep`, where the rationale names `BrokerTopologyBicepTests` as the gate that fails if
  any of them regains `Manage`); Store declares three (`catalog-app`, `sales-app`, `identity-app` in
  `MMCA.Store/infra/main.bicep`). Neither repo sources a connection string from `RootManageSharedAccessKey`:
  each service reads its own `listKeys().primaryConnectionString` variable, four of them under a rationale
  comment in ADC (`MMCA.ADC/infra/main.bicep`, where the variables skip `listKeys` and read `'unused'` once
  local auth is off) and three in Store (`MMCA.Store/infra/main.bicep`). The move to managed identity ships
  behind flags in both templates: `useEntraServiceBus` signs the services in with their identity, then
  `disableServiceBusLocalAuth` switches SAS off on the namespace (in ADC the property is written only under
  `useEntraServiceBus`). ADC records that, with the topology declared, the operator grants Azure Service Bus
  Data Sender and Data Receiver per identity, the RBAC equivalent of `Send` and `Listen`, and that the SAS
  rules stay declared for rollback (`MMCA.ADC/infra/main.bicep`). Both flags default to `false`.
- **Tests use the transport the tier is testing.** A per-service integration host configures no
  provider, so `AddBrokerMessaging` short-circuits and the in-process bus stands
  (`DependencyInjection.Messaging.cs`). The cross-service round-trip tier runs the real broker: the
  shared fixture base sets `MessageBus__Provider=RabbitMq` plus
  `ConnectionStrings__rabbitmq` against a Testcontainers RabbitMQ for every host it boots
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/CrossServiceFixtureBase.cs`).
- **A dedicated emulator tier exists to prove the production binding, and it gates the deploy.** The fixture
  is framework code, not a per-repo copy: `ServiceBusEmulatorFixtureBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs`) ships in
  `MMCA.Common.Testing.Azure` (it was in `MMCA.Common.Testing` from v1.178.0 until v1.255.0), and both
  consumers subclass it, supplying only their `ReceiveQueueName`, their contracts through
  `ConfigureConsumers`, the `[CollectionDefinition]` class (per test assembly by construction) and the
  assertions. The base owns everything that was hand-copied on both sides before: the pinned image
  (`DefaultEmulatorImage`, `mcr.microsoft.com/azure-messaging/servicebus-emulator:2.0.1`, 2.x on purpose
  because the HTTP management plane the transport provisions its topology through shipped in 2.0.0); the
  admin-plane connection string built against the mapped port 5300 (`AdminPlanePort`;
  `ComposeAdminConnectionString` is pure and static so it is unit-testable without a container); and the
  framework's own Azure Service Bus transport, run in a generic host the fixture builds through
  `AddBrokerMessaging` (`TransportHost`, built and started), so the tier exercises the same transport,
  publisher and receiver production runs. It does not exercise production's entity path: the fixture leaves
  `MessageBus:ProvisionTopology` at its default (on, `MessageBusSettings.cs`), so its receiver provisions the
  topology in the background (`ServiceBusEmulatorFixtureBase.cs`) through
  `AzureServiceBusTopologyProvisioner`, while every production app runs with provisioning off against the
  Bicep-declared topology and a `Send` + `Listen` rule. The emulator's one-hour ceiling on entity time-to-live
  and auto-delete is handled by the transport, which keeps every entity it provisions there beneath it
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs`,
  `EmulatorEntityQuota`). Two shapes the base enforces rather than suggests: the transport host lives on the
  FIXTURE and starts once for the whole tier (a test class implementing `IAsyncLifetime` is re-instantiated
  per `[Fact]`, so a host created there re-provisions the entire topology through an admin plane that
  throttles at roughly one admin operation per second), and exactly ONE queue is provisioned
  (`ReceiveQueueName`), so an added contract costs a topic plus a subscription rather than another queue. Both
  startup phases are wall-clock bounded by overridable budgets (`ContainerStartTimeout` 4 minutes,
  `BusStartTimeout` 3 minutes, `BusStopTimeout` 1 minute) that throw a named PHASE 1 or PHASE 2
  `TimeoutException`: the point is not only failing sooner but keeping the evidence, since a step killed by
  the JOB timeout has its log discarded, which is what left ADC's 7-of-7 hang (2026-07-21 to 07-24)
  unlocalized for a week. Both jobs are **authoritative** in a workflow that runs on weeknights and, in ADC,
  on every pull request to `main` (`MMCA.ADC/.github/workflows/cross-service-tests.yml`): neither carries
  `continue-on-error` (ADC jobs in `MMCA.ADC/.github/workflows/cross-service-tests.yml`; Store's
  `servicebus-emulator-smoke` job in `MMCA.Store/.github/workflows/cross-service-tests.yml`), and each repo's
  `cross-service-freshness` deploy gate requires BOTH the `cross-service` job and the
  `servicebus-emulator-smoke` job to have concluded success in one and the same run, whatever triggered it:
  the gate lists completed runs with no event or branch filter
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`), so a nightly, a dispatched run or, in ADC, a pull
  request run can satisfy it (ADC `MMCA.ADC/.github/workflows/deploy.yml`, in same-run mode; Store
  `MMCA.Store/.github/workflows/deploy.yml`). In both repos the gate is a step of one consolidated `freshness`
  job, and the deploy asserts `needs.freshness.result == 'success'`, with `freshness` in `deploy.needs`. ADC
  promoted the tier on 2026-08-31 (TD-17) and Store followed immediately after, so the transport only
  production runs is a deploy precondition in both apps. Both gates count per-JOB conclusions rather than the
  run conclusion, so a still-advisory job elsewhere in the same workflow cannot drag a proven run down.

Adoption differs by repo. ADC and Store select a broker on every extracted service, local and
production alike. MMCA.Helpdesk selects one locally for its single monolith host: its AppHost picks the
broker on `HELPDESK_BROKER` and attaches it to that host
(`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.AppHost/Program.cs`). The host registers
the Azure Service Bus adapter (`AddAzureServiceBusTransport`) and calls `AddBrokerMessaging` as a step
of its application pipeline (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`). Started without
the AppHost it has no `MessageBus:Provider` and stays on `InProcess`, so the transport is a
configuration choice, not a code one. The deploy recipe the app template gives a generated app makes the
same choice in Bicep: with the broker option it sets `MessageBus__Provider=AzureServiceBus`, the
namespace and managed identity pair, and `Application__Namespace`
(`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep`).

## Rationale
- **The transport is a deployment fact, so it lives at the deployment edge.** The broker
  difference between a laptop and production is environment variables set by the AppHost or by Bicep:
  the provider, the connection string, the origin-signing key and its id, and
  `ProvisionTopology=false` in production, plus the namespace and managed identity pair when Bicep's
  `useEntraServiceBus` is on. No
  service has a per-environment appsettings branch for messaging, and nothing has to be rebuilt to
  change transport.
- **RabbitMQ locally is the cheap, offline, inspectable broker.** It is a container with a
  management UI, it starts with the rest of the stack, and it needs no cloud subscription or
  credential to run the real outbox to broker to consumer path on a developer machine.
- **Azure Service Bus in production is the managed one.** It removes broker operations (patching,
  clustering, storage) from a two-app footprint that has no platform team, and its topic and
  forwarding-subscription model is what the framework transport publishes on
  (`AzureServiceBusTransport.cs`).
- **Identical retry configuration is what makes the two brokers substitutable.** Retry semantics are
  the behavior most likely to differ between transports, so no transport implements them: every
  delivery goes through the same receive pipeline, configured from the same settings object, and a
  transport supplies only its delay mechanism; a difference would have to be introduced deliberately.
- **Tier and rights are recorded because they are not obvious and fail late.** A Basic namespace
  deploys cleanly and then fails at the first publish, in production, because there is no topic to
  publish on. The rights fail the other way round: `Send` + `Listen` is enough only because every
  entity is declared in Bicep and provisioning is off, so a revision started with
  `ProvisionTopology` on, or an event published without its topic in the template, fails at runtime
  rather than at deploy (`MMCA.ADC/infra/main.bicep`). Writing both
  constraints next to the resources is what keeps a cost-trimming pass from "downgrading" the
  namespace and a rights review from guessing.
- **The emulator tier is each consumer's only automated pre-production evidence for the production
  transport.** Every other ADC or Store tier that exercises messaging runs on RabbitMQ or in-process,
  so without it an app's own contracts would first cross Azure Service Bus in a deploy. MMCA.Common's
  CI runs the transport itself against the same emulator, through the same fixture base, in an
  `azure-integration` job on code changes, but that job is not a required check and covers no
  consumer's contracts (`MMCA.Common/.github/workflows/ci.yml`). The local `ADC_BROKER=servicebus` (or
  `STORE_BROKER=servicebus`) stack
  runs the same transport on a developer machine, which is what makes a Service-Bus-only bug
  reproducible in the inner loop, but it is a debugging tool: nothing runs it on a schedule and
  nothing gates on it.

## Trade-offs
- **Two brokers means two behaviors to keep aligned.** Configuration parity is enforced by one code
  path, but the products still differ (Service Bus schedules a redelivery on the broker and
  dead-letters to its native sub-queue, RabbitMQ parks a redelivery in a per-interval delay queue and
  dead-letters to `{queue}-error`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs`, `AzureServiceBusTransport.cs`), so a transport-specific behavior
  can still be adopted by accident. The local Service Bus emulator narrows that window but does not
  close it: it is opt-in and off by default, so the inner loop a developer actually runs is still the
  divergent one unless they set `ADC_BROKER=servicebus` or `STORE_BROKER=servicebus`.
- **The production transport gates the merge in ADC and only a recency check in Store.** Both
  emulator jobs
  are authoritative and both `cross-service-freshness` gates require them
  (`MMCA.ADC/.github/workflows/deploy.yml` and the Store equivalent). In ADC the workflow
  also runs on every pull request to `main`, with no path filter
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml`), and `cross-service` and
  `servicebus-emulator-smoke` are required checks (`MMCA.ADC/CONTRIBUTING.md`), so a
  Service-Bus-only regression blocks the merge that introduces it. Store's workflow has only the
  schedule and manual dispatch (`MMCA.Store/.github/workflows/cross-service-tests.yml`) and
  neither job is among its required checks (`MMCA.Store/CONTRIBUTING.md`), so there the same
  regression can merge, and the merge deploys itself (`MMCA.Store/.github/workflows/deploy.yml`)
  on a proof that predates it. A red nightly does not block the next Store deploy by itself: the gate
  passes over a run in which either job did not succeed and takes the newest run in which both did
  (`MMCA.Common/.github/actions/freshness-gate/action.yml`), and it fails only when that proof
  is more than 5 whole days old (`MMCA.Store/.github/workflows/deploy.yml`). The
  action's failure key, which would block on an open failure, is set only on the DR gate, so
  the residual in Store is that 5-day tolerance. The gate reads recency in both repos by design: a
  deploy never waits on a Testcontainers run
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml`, `MMCA.Store/.github/workflows/cross-service-tests.yml`), and the 5 days absorb the
  weekday-only cadence (`MMCA.ADC/.github/workflows/deploy.yml`). The sanctioned way past a
  red job is a fix or a green re-run, never re-adding `continue-on-error`. The deploy gate has one
  escape hatch, `deploy.yml`'s break-glass `skip_freshness_gates` input (ADC, Store),
  which forces a written justification into the run summary. It does not reach ADC's merge gate: the
  required checks bind administrators too (`enforce_admins`, `MMCA.ADC/CONTRIBUTING.md`).
- **The emulator is not Azure Service Bus.** It imposes its own quotas (the one-hour ceiling on
  entity time-to-live and auto-delete the transport keeps its entities beneath, `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs`, plus a throttled
  admin plane and a 10-connection namespace quota), so a green
  smoke proves the binding and the round-trip over the transport's naming, not production behavior
  at volume, and not the declared topology or the reduced rights production runs with (the tier
  provisions its own entities).
- **The rules are namespace-wide, and the declared topology must move with the code.** Dropping
  `Manage` means a compromised container can no longer rewrite the topology or the forwarding, but it
  can still publish on any topic and receive from any queue of the namespace, because entity-scoped
  rules on that many entities would multiply the secrets (`MMCA.ADC/infra/main.bicep`).
  Store's three rules are namespace-level too (`MMCA.Store/infra/main.bicep`, parent the
  namespace), so the same reach applies there. The managed identity path grants the same reach,
  Data Sender and Data Receiver per identity (`MMCA.ADC/infra/main.bicep`). The price of
  declaring the topology is that every published event needs its topic in the template, or the
  publish fails with nothing to create it, and every consumer its subscription, or
  the topic accepts the message and the consumer silently never receives it (the template declares
  one subscription per consuming host; the drop itself is stated only by the emulator
  fixture's note that a topic drops a message published before its subscription exists, `ServiceBusEmulatorFixtureBase.cs`); and a
  revision from before the declared topology can be rolled back onto these rules only with `Manage`
  restored on its rule (`MMCA.ADC/infra/main.bicep`).
- **Provider selection is per host and silent when missing.** A service that never receives
  `MessageBus__Provider` keeps the in-process bus and publishes nothing to the broker, without an
  error (`DependencyInjection.Messaging.cs`); correctness depends on auditing the AppHost and the Bicep
  env lists, the same inventory caveat ADR-021 carries for the inbox.
- **The choice lives in AppHost prose that has to be maintained alongside the calls.** The note above
  ADC's Notification registration describes the `WithMmcaServiceInfrastructure` chain every service
  shares, the selected broker included
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, the call it describes). It currently matches the helper: it says the chain marks no endpoint external, and the helper leaves service endpoints internal unless the host chains
  `WithExternalHttpEndpoints()` itself
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`), with nothing but review keeping it so. The `ADC_BROKER` opt-in adds a
  second block of the same kind, a rationale above the selection itself that ends in a pointer to
  the Common `BrokerSelection`, and Store's `STORE_BROKER` opt-in
  carries its own (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`). The Bicep carries
  the same kind of prose above each app's broker variables, for example what the Engagement app publishes
  and consumes (`MMCA.ADC/infra/main.bicep`) and that the Notification app consumes nothing. Keeping the
  transport decision in orchestration and template code puts the explanation in comments, which are
  not checked by anything.

## Alternatives rejected
- **A hand-written Google Cloud Pub/Sub transport** (weighed 2026-10-25). An `IBrokerTransport` in
  MMCA.Common.Gcp written directly against the Pub/Sub SDK; MMCA.Common.Gcp registers none. Rejected
  because the built-in PostgreSQL transport already gives a Google Cloud host a broker on a
  PostgreSQL database behind the shared receive pipeline
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`),
  so a Pub/Sub transport would be a fifth hand-written transport, beside RabbitMQ, PostgreSQL, Azure
  Service Bus and Amazon SQS (`MMCA.Common/CHANGELOG.md`, under `[1.316.0]`), maintained for one
  cloud. Since [ADR-118](118-message-transport-library-policy.md)'s Amendment (2026-11-23) its cost is
  the vendor-facing half only (publish, receive, delay, dead-letter, topology), because dispatch,
  retry and the redelivery decision live in the shared pipeline. Revisit if a Google Cloud deployment
  needs throughput or fan-out that a PostgreSQL broker cannot carry.

## Revision (2026-09-07)
The transport selection is unchanged. The credential topology under it is (SEC-ADC-26 /
SEC-Store-38).

Both repos previously sourced their Service Bus connection strings from one shared authorization
rule on the namespace. Each service now has its own, and the shared rule is gone rather than kept
alongside them: ADC declares `identity-service`, `conference-service`, `engagement-service` and
`notification-service` (`MMCA.ADC/infra/main.bicep`) and states the
absence in the template itself, "One rule per service (SEC-ADC-26): there is no namespace-wide
shared credential"; Store declares `catalog-app`, `sales-app` and `identity-app`
(`MMCA.Store/infra/main.bicep`) under the matching note, "One namespace
authorization rule per container app, and no namespace-wide shared credential". Store's
namespace keeps local auth enabled precisely because those three rules are SAS credentials
(`MMCA.Store/infra/main.bicep`).

The consequence for this record is operational rather than architectural: dev/prod parity is
unaffected (the emulator tier has no SAS at all), but a rotation is now a per-service action instead
of a synchronized restart of every service on the namespace, and a leaked connection string names
which service leaked it.

## Revision (2026-10-01)
The local Service Bus emulator path is no longer ADC-only. Store's AppHost selects its broker once
on `STORE_BROKER=servicebus`: set, it calls `AddServiceBusEmulatorBroker` over the existing SQL
Server; unset, it keeps `AddMessageBroker()`
(`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs`, rationale, which
states that it mirrors ADC's `ADC_BROKER` switch). All three Store services attach through the same
repo-local `WithSelectedBroker(withBroker)` helper ADC uses (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/BrokerSelection.cs`), so the record that
Store's AppHost wires RabbitMQ unconditionally is replaced, and the Rationale and Trade-offs now
name both opt-in variables. The transport decision itself is unchanged: RabbitMQ stays the local
default and nothing schedules or gates on the local emulator stack.

The broker registration, connection-string resolution and transport configuration now live in the partial file
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`. Store's Bicep now gives
each service its own `MessageBus__ConnectionString` secret reference (`MMCA.Store/infra/main.bicep`),
consistent with the per-service rules recorded in the 2026-09-07 revision. The ADC freshness gate now runs
through the shared `freshness-gate` composite action (`MMCA.ADC/.github/workflows/deploy.yml`) with the same
same-run, per-job requirement.

## Revision (2026-10-06)
- The broker selector is framework code now. `BrokerSelection` in `MMCA.Common.Aspire.Hosting` (v1.231.0) owns
  `IsServiceBusSelected`, `AddSelectedBroker` and `WithSelectedBroker`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs`), and neither AppHost keeps a
  repo-local `BrokerSelection.cs`. Each AppHost selects in one line (ADC `Program.cs`, Store `Program.cs`), so
  the local-development bullets are restated around the Common helper. The 2026-10-01 record of Store's
  "repo-local helper ADC uses" describes that date; today the code is in `Program.cs` and the Common file
  above.
- ADC, like Store, gives every service its own broker secret: each app's
  `service-bus-connection-string` resolves to a per-service Key Vault secret
  (`MMCA.ADC/infra/main.bicep`), so the production bullet no longer reads as Store-only.
- Both transport branches also apply the same `ApplyBackpressure(cfg, settings)` before
  `ConfigureEndpoints` (`DependencyInjection.Messaging.cs`), now named in the retry bullet.
- The code references in this ADR were re-checked against the source.
- Every live-section anchor was re-verified against current source and re-anchored where it drifted.

## Revision (2026-10-07)
Re-verified against current source. The transport decision, the three provider values, the per-service
Standard-tier rules with `Send` + `Listen` + `Manage`, the authoritative emulator tier and the same-run,
two-job deploy requirement are unchanged. What changed is the shape of both repos' deploy gate, with the
changes merged on 2026-10-07.

1. Neither repo's `cross-service-freshness` gate is a job of its own any more. Store made the same
   consolidation on the same day: the gate is a step (`MMCA.Store/.github/workflows/deploy.yml`)
   of one `freshness` job, requires both jobs in the same run, and the deploy
   asserts `needs.freshness.result == 'success'`. On ADC it is a step
   (`MMCA.ADC/.github/workflows/deploy.yml`) of one consolidated `freshness` job that
   runs four freshness steps and fails when any of them fails; `deploy.needs` names `freshness` and the deploy asserts `needs.freshness.result == 'success'`. The step still
   calls the shared composite action with a 5-day window and requires
   `cross-service` and `servicebus-emulator-smoke` in the same run, so the Decision
   bullet now cites each repo's step and parent job instead of a standalone gate job, and the
   Trade-offs bullet names both repos' `skip_freshness_gates` input.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-19)
Re-verified against current source. The transport decision is unchanged. The Helpdesk monolith host composes
its application pipeline through `AddMmcaApplicationPipeline`
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), and the same
`AddBrokerMessaging(builder.Configuration)` call is now its second `Register` step, after module discovery so
its `Replace` calls still win over the loader's. Helpdesk still configures no `MessageBus:Provider` and stays
on `InProcess`.

## Revision (2026-10-21)
Re-verified against current source. The transport decision, the three provider values, the RabbitMQ and
emulator `WithBroker` overloads, the pinned `servicebus-emulator:2.0.1` image, the Standard-tier namespaces,
the seven per-service rules with `Send` + `Listen` + `Manage`, the per-service `listKeys()` variables and the
same-run, two-job deploy gate are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) opens the transport selection to adapters. Which
broker runs where is unchanged: in-process for monoliths, RabbitMQ locally, Azure Service Bus in
production, injected by Bicep.

1. **A string provider and a transport extension point.** `MessageBusSettings.Provider` is a `string`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`); the
   `MessageBusProvider` enum is gone, values compare case-insensitively, blank means `InProcess` and a
   numeric value is rejected (`MMCA.Common/CHANGELOG.md`). `IBrokerTransport`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs`) is
   registered through `AddBrokerTransport`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`) and
   resolved by name in `AddBrokerMessaging` (`ResolveBrokerTransport`, RabbitMQ built
   in). A name with no registered transport throws, naming the package and the call
   (`MessageBusProviders.cs`; `DependencyInjection.Messaging.cs`).
2. **Azure Service Bus is an adapter transport.** A host whose provider can be `AzureServiceBus` calls
   `AddAzureServiceBusTransport()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`)
   before `AddBrokerMessaging`; it registers `AzureServiceBusTransport`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`, name), whose emulator and production host paths are the ones the Decision describes.
3. **Amazon SQS/SNS is a second adapter transport.** `AddAmazonSqsTransport()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`) registers
   `AmazonSqsTransport` under `AmazonSqs`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs`), configured
   under `MessageBus:AmazonSqs` (`AmazonSqsTransportSettings.cs`; `MMCA.Common/CHANGELOG.md`). Its
   unconfigured redelivery default is `[60, 300, 900]` (`AmazonSqsTransport.cs`) under the 900-second
   SQS delay cap, a longer configured interval fails `AddBrokerMessaging`, and the
   `MMCA-*` headers travel in the envelope body rather than as message attributes. No consumer selects it today.
4. **Redelivery binding fix.** `RedeliveryIntervalsSeconds` is now `IReadOnlyList<int>?` and `null`
   when unconfigured (`MessageBusSettings.cs`), with the framework default `[60, 600, 3600]` moved
   to `DefaultRedeliveryIntervalsSeconds` and the effective list built by
   `BrokerTransportPolicies.BuildRedeliveryIntervals` (`BrokerTransportPolicies.cs`). The
   configuration binder used to append a configured list to the property's initializer, so
   `[60, 300, 900]` bound as six values and `[0]` never turned redelivery off
   (`MMCA.Common/CHANGELOG.md`). A configured list now replaces the default, and `[0]` yields an
   empty list (`BrokerTransportPolicies.cs`), which skips delayed redelivery.
5. **Corrected in place:** the provider bullet, the emulator delegation (formerly inside
   `ConfigureBrokerTransport`, now in `AzureServiceBusTransport`), the retry bullet (formerly two branches of
   `ConfigureBrokerTransport`, now `BrokerTransportPolicies`), and the fixture path, now in
   `MMCA.Common.Testing.Azure`.

## Revision (2026-10-25)
Which broker runs where in ADC, Store and Helpdesk is unchanged.

1. **A third built-in provider.** `PostgreSql`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs`)
   joins `InProcess` and `RabbitMq` as a built-in transport: MassTransit v8's SQL
   transport for PostgreSQL with the shared receive policies and native delayed redelivery, on the
   shared `NpgsqlDataSource` when an `INpgsqlDataSourceConfigurator` is registered (else the connection
   string), and the broker option for Google Cloud (`MMCA.Common/CHANGELOG.md`).
   It is recorded as a new Decision bullet, and the retry bullet now names it among the transports
   that redeliver natively.
2. **Rejected alternative recorded:** a hand-written Pub/Sub transport (see Alternatives rejected).
3. **Corrected in place:** the opening sentence's "three-value" selector; the provider bullet's
   `MessageBusProviders.cs` references; the `AddBrokerMessaging` early return
   (`DependencyInjection.Messaging.cs`, in the Decision, the tests bullet and Trade-offs); the
   `BrokerMessageBus` and `BrokerEventBus` replacements; and `ResolveBrokerConnectionString`.

## Revision (2026-10-26)
Re-verified against current source. Which broker runs where, the five provider names, the shared receive
policies with `RetryLimit` 5, `RetryMinIntervalSeconds` 1 and `RetryMaxIntervalSeconds` 30
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs`),
`EnableDelayedRedelivery` defaulting to `false`, the Standard-tier namespaces, the seven per-service rules
with `Send` + `Listen` + `Manage` and the same-run, two-job deploy gate are unchanged.

1. The PostgreSQL broker and Pub/Sub absence bullet is in `MMCA.Common/CHANGELOG.md` under `[1.257.0]`; the
   Decision and Alternatives rejected cite it there with the release named. The content the earlier revisions'
   `CHANGELOG.md` citations name sits under `[1.255.0]`.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. Which broker runs where, the `MessageBus__Provider` plus
`MessageBus__ConnectionString` pair on every service container app, the per-service broker secrets in both
repos, the Standard-tier namespaces and the seven per-service rules with `Send` + `Listen` + `Manage` are
unchanged. The production bullet now names Store's three per-app secret references.

1. **Store per-app secret names spelled out.** Store's three apps reference
   `service-bus-connection-string-identity`, `-catalog` and `-sales`
   (`MMCA.Store/infra/main.bicep`); ADC's four apps keep the plain
   `service-bus-connection-string` and resolve it to `kvIdentityServiceBusConn`,
   `kvConferenceServiceBusConn`, `kvEngagementServiceBusConn` and `kvNotificationServiceBusConn`
   (`MMCA.ADC/infra/main.bicep`). The ADC Key Vault secret range is
   narrowed to the four broker secrets; the former range ran into the unrelated notification hub secret.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. Which broker runs where, the five provider names, the shared
receive policies, the RabbitMQ and emulator `WithBroker` overloads, the pinned
`servicebus-emulator:2.0.1` image, the Standard-tier namespaces, the seven per-service rules with
`Send` + `Listen` + `Manage`, the per-service broker secrets, the authoritative emulator tier and the
same-run, two-job deploy gate are unchanged. What moved is the Azure Service Bus credential: the
transport can sign in with a managed identity, and both templates carry that path behind flags.

1. **A namespace sign-in path in the transport.** `AzureServiceBusTransport` now chooses among three
   ordered paths: a configured `MessageBus:AzureServiceBus:FullyQualifiedNamespace` signs in with a
   Microsoft Entra token from `DefaultAzureCredential`, optionally pinned to
   `ManagedIdentityClientId`, and wins over a connection string
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs`); then the emulator branch; then `cfg.Host(connectionString)`.
   With neither a namespace nor a connection string it throws at registration. The
   emulator bullet is restated around the three paths, and the connection-string bullet now records
   that the namespace sign-in does not travel through `ResolveBrokerConnectionString`.
2. **Managed identity behind flags in both templates.** `useEntraServiceBus` (default `false`, `MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`) adds
   `MessageBus__AzureServiceBus__FullyQualifiedNamespace` and a `ManagedIdentityClientId` (the shared
   apps identity by default, per app only under `usePerAppIdentities`) to every service (ADC; Store); ADC then sends an empty `MessageBus__ConnectionString` instead of the
   secret reference (`MMCA.ADC/infra/main.bicep`), while Store keeps
   its secret reference (`MMCA.Store/infra/main.bicep`).
   `disableServiceBusLocalAuth` (default `false`, ADC, Store) then switches SAS off: ADC
   writes `disableLocalAuth` only under `useEntraServiceBus` (`MMCA.ADC/infra/main.bicep`) and skips `listKeys` once local auth is off; Store writes it
   unconditionally (`MMCA.Store/infra/main.bicep`). ADC records the Data
   Owner grant per identity and keeps the SAS rules for rollback (`MMCA.ADC/infra/main.bicep`).
   The production bullet, the tier-and-rights bullet, the Rationale's environment variable count and
   the `Manage` trade-off now state this; the former "a later move to managed identity can revoke
   these" is replaced, since the move ships behind flags. Whether the deploy variables switch the
   flags on in production is not recorded here.
3. **Services attach the broker through `WithMmcaServiceInfrastructure`.** Both AppHosts pass
   `withBroker` to that helper, which calls `WithSelectedBroker(attachBroker)` internally
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`).
   The local-development bullet names the helper, and the AppHost-prose trade-off is restated: the
   note above ADC's Notification registration describes the shared chain
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`), no longer records an earlier
   "not wired" wording, and names the external HTTP endpoints the note lists but the helper does not
   apply (`ServiceInfrastructureExtensions.cs`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: one `IMessageBus` behind a named
transport selector chosen at the deployment edge, in-process for monoliths, RabbitMQ locally (the
Service Bus emulator by opt-in), Azure Service Bus in production through Bicep, an authoritative
emulator tier gating the deploy, and Helpdesk on `InProcess`. The mechanism under it moved: MassTransit
is removed (`MMCA.Common/CHANGELOG.md`, under `[1.316.0]`, heading; [ADR-118](118-message-transport-library-policy.md) Amendment 2026-11-23), the transports are framework
code over the vendor SDKs (`MMCA.Common/Directory.Packages.props`), and both templates now
declare the Service Bus topology.

1. **Native transports.** The Context names ADR-118 instead of the MassTransit pin. The retry bullet
   is rewritten around `BrokerReceivePipeline`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs`)
   and the pure `BrokerTransportPolicies` functions (`RetryDelay`, `BuildRedeliveryIntervals`); `ApplyReceivePolicies`, `ApplyMessageRetry`, `ApplyBackpressure` and
   `UseMessageRetry` no longer exist, and a transport contributes only its `MaxRedeliveryDelay`
   (`DependencyInjection.Messaging.cs`). The emulator bullet describes `ResolveEndpoint`
   (`AzureServiceBusTransport.cs`) instead of `cfg.Host` and `ConfigureEmulatorHost`, which no
   longer exist.
2. **RabbitMQ redelivers without a plugin.** `EnableDelayedRedelivery` is gone: a redelivery waits in
   a per-interval delay queue whose time to live returns it to the host queue
   (`RabbitMq/RabbitMqBrokerTransport.cs`). The retry bullet and the two-brokers trade-off no
   longer say the Aspire RabbitMQ container cannot redeliver with a delay.
3. **PostgreSQL is Npgsql-native.** The transport is framework code over three tables
   (`PostgreSql/PostgreSqlBrokerTransport.cs`) and runs on the shared `NpgsqlDataSource`, the
   startup migration included, so the rationale that the schema migrator cannot take that
   data source is dropped. The migrator is registered inside the transport, not from
   `AddBrokerMessaging`.
4. **The Service Bus topology is declared in Bicep.** Every service app sets
   `MessageBus__ProvisionTopology=false` (ADC `MMCA.ADC/infra/main.bicep`, Store
   `MMCA.Store/infra/main.bicep`, and the other apps), and the seven per-service rules carry
   `Send` + `Listen` without `Manage` (`MMCA.ADC/infra/main.bicep`, `MMCA.Store/infra/main.bicep`). ADC's managed identity note grants Data Sender and Data
   Receiver, not Data Owner (`MMCA.ADC/infra/main.bicep`). The tier-and-rights bullet, the
   Rationale's tier-and-rights entry and the `Manage` trade-off are rewritten accordingly; the
   Standard tier still holds (Basic rationale).
5. **Emulator fixture.** `ServiceBusEmulatorFixtureBase` runs the framework transport in a host it
   builds through `AddBrokerMessaging` (`ServiceBusEmulatorFixtureBase.cs`); the
   subclass hook is `ConfigureConsumers`, and there is no static constructor and no
   `Bus.Factory`. The emulator's one-hour entity quota is handled in the transport
   (`ServiceBusEmulatorSupport.cs`), so the "own test process" remark and the dead
   trade-off citation are dropped.
6. **Pub/Sub alternative and Related.** The rejected Pub/Sub transport is restated without the
   MassTransit premise, and Related names ADR-118 in place of the ADR-016 pin.
7. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the named transport selector, the AppHost and
Bicep wiring, the declared topology with `Send` + `Listen` rules, the authoritative emulator tier and its
deploy gate all read as the 2026-12-06 revision records. One trade-off example is no longer true.

1. **The AppHost drift example is gone.** The note above ADC's Notification registration now says
   the shared chain marks no endpoint external
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`, block), which matches the
   helper (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs`).
   The AppHost-prose trade-off no longer calls it drifted, and names the Bicep note above the
   Engagement and Notification apps' broker variables as the current stale comments: Engagement's
   still says it creates its queue, topics and subscriptions at startup and its rule carries `Manage`
   (`MMCA.ADC/infra/main.bicep`), Notification's that a publish creates a missing topic and
   its rule carries `Manage`, against `ProvisionTopology=false` in the same blocks, the topology note and the `Send` + `Listen` rules.
2. **The silent-loss consequence of a missing subscription is sourced to the fixture.** The ADC
   topology note only declares one subscription per consuming host; the drop is stated
   by `ServiceBusEmulatorFixtureBase.cs`, and the trade-off now says so.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. Which broker runs where, the named transport selector, the shared
receive pipeline, the Standard-tier namespaces, the seven `Send` + `Listen` rules, the declared
topology, the Entra flags and Helpdesk on `InProcess` are unchanged. What moved is where the emulator
tier gates in ADC, and three statements are made more exact.

1. **ADC gates the merge, Store a recency check before the deploy.** ADC's cross-service
   workflow also triggers on every pull
   request to `main` (`MMCA.ADC/.github/workflows/cross-service-tests.yml`, rationale), and `cross-service` and `servicebus-emulator-smoke` are required checks since
   2026-12-08 (`MMCA.ADC/CONTRIBUTING.md`). Store's workflow keeps dispatch and schedule only
   (`MMCA.Store/.github/workflows/cross-service-tests.yml`), with neither job required
   (`MMCA.Store/CONTRIBUTING.md`), so a red Store nightly blocks a deploy only once the newest
   run with both jobs green is past the 5-day window
   (`MMCA.Common/.github/actions/freshness-gate/action.yml`). The "gated nightly,
   not per commit" trade-off is restated per repo, and the break-glass input is scoped to the deploy
   gate.
2. **The freshness gate takes any run, not only a nightly.** Both jobs must succeed in one and the same
   run, and the gate lists completed runs with no event or branch filter
   (`MMCA.Common/.github/actions/freshness-gate/action.yml`), so the emulator-tier bullet no
   longer says "nightly run".
3. **More than two variables differ in production.** Every service app also sets
   `MessageBus__ProvisionTopology=false`, which neither AppHost sets, and signs message origins under
   its own key and key id (`adc1`, `store1`, against `local` in the AppHosts). The production bullet
   and the Rationale now list both. The production bullet also names the queue name, and no longer says
   the AppHost runs the production images: it runs the same projects from source.
4. **The emulator-evidence claim is scoped to the consumers.** MMCA.Common's CI runs the transport
   against the emulator in its own `azure-integration` job, which is not a required check
   (`MMCA.Common/.github/workflows/ci.yml`; `MMCA.Common/CHANGELOG.md`, under
   `[1.316.0]`).
5. The code references in this ADR were re-checked against the source. The Engagement and Notification notes
   in ADC's Bicep (`MMCA.ADC/infra/main.bicep`) are stale.

## Revision (2027-01-01)
Re-verified against current source. Which broker runs where, the named transport selector, the shared
receive pipeline, the declared Service Bus topology with its `Send` + `Listen` rules, and the emulator
tier with its gates are unchanged. One registration requirement was missing from the Decision, and the
Helpdesk adoption text was incomplete.

1. **The application namespace is recorded.** Since `[1.316.0]` (`MMCA.Common/CHANGELOG.md`),
   `AddBrokerMessaging` throws for any broker provider when `Application:Namespace` is blank
   (`EnsureApplicationNamespaceConfigured`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`). A new
   Decision bullet states the rule, the reason and where ADC, Store and Helpdesk set the value.
2. **Helpdesk's transport is configuration, not an AppHost-only choice.** The host registers
   `AddAzureServiceBusTransport` (`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs`), and the app
   template's deploy recipe selects `AzureServiceBus` with a managed identity sign-in
   (`MMCA.Helpdesk/build/templates/overlay/mmca-app/infra/main.bicep`). That recipe belongs to generated
   apps. Started without the AppHost, the Helpdesk host still runs `InProcess`.
3. **Amazon SQS redelivery and header behavior.** This replaces only the redelivery and header statements
   in point 3 of the 2026-10-24 revision; its registration and adoption facts still hold. With nothing
   configured, the transport takes the shared default `[60, 600, 3600]` (`DefaultRedeliveryIntervalsSeconds`,
   `MessageBusSettings.cs`) shortened to the 900-second cap, which gives `[60, 600, 900]`. A longer
   configured interval is shortened too instead of failing registration (`BuildRedeliveryIntervals`,
   `BrokerTransportPolicies.cs`). Every header travels in one message attribute, `mmca-headers`
   (`HeadersAttribute`,
   `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsMessageMapping.cs`).
4. **The Engagement and Notification notes in ADC's Bicep are no longer stale.** The notes that the
   2026-12-08 and 2026-12-18 revisions call stale now say the topology is declared in the template and each rule
   needs only `Send` and `Listen` (`MMCA.ADC/infra/main.bicep`).

## Related
ADR-003 (the outbox that feeds `IMessageBus`; this ADR picks the transport underneath it),
[ADR-118](118-message-transport-library-policy.md) (the transport library policy: since its
Amendment (2026-11-23) the transports are framework code over the vendor SDKs, with no messaging
library), ADR-008 (module extraction, the reason a broker exists at all), ADR-021 (the
consumer-side inbox that deduplicates broker redeliveries), ADR-006 (database-per-service, the
sibling boundary the broker crosses).
