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
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs:16`,
  `:19`, `:28`), and `AzureServiceBus` and `AmazonSqs` name the adapter transports MMCA.Common.Azure
  and MMCA.Common.Aws register (see the Revision (2026-10-24) at the end). All of them are framework
  code over the vendor SDKs, with no messaging library referenced
  (`MMCA.Common/Directory.Packages.props:172-175`). The value is bound from the `MessageBus` section
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:17`) and
  defaults to `InProcess` (`:26`). `AddBrokerMessaging`
  returns the container untouched for `InProcess`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:75-78`); for any
  broker value it replaces `IMessageBus` with `BrokerMessageBus` (`:139`) and `IEventBus` with
  `BrokerEventBus` (`:153`), so the outbox becomes the only delivery channel. No application or
  domain code names a transport.
- **Local development defaults to RabbitMQ, wired by the AppHost.** `AddMessageBroker()` provisions
  the RabbitMQ container with the management plugin
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:219-224`), and the
  `WithBroker` overload taking a `RabbitMQServerResource` attaches it to a project resource with
  `WithReference` + `WaitFor` and sets `MessageBus__Provider=RabbitMq` (`:311-321`). Every extracted
  service gets a broker: ADC's four
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:137-138,160,197,222`) and Store's three
  (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:162,187,245-246`), each by passing
  `withBroker` to `WithMmcaServiceInfrastructure`, which applies it through `WithSelectedBroker`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs:76`).
  The RabbitMQ branch is framework code: `BrokerSelection.AddSelectedBroker`
  calls `AddMessageBroker().WithLifetime(ContainerLifetime.Persistent)`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs:71-72`). The developer
  sets nothing: the orchestrator owns the choice.
- **The same local stack can run the production transport, per developer and opt-in.** A second
  `WithBroker` overload takes a `ServiceBusEmulatorResource` and sets
  `MessageBus__Provider=AzureServiceBus` plus the emulator's AMQP connection string and
  `MessageBus__EmulatorAdminEndpoint` (the three variables at `Extensions.cs:350-352`,
  the setting it binds to at `MessageBusSettings.cs:55`). The resource is framework code too:
  `AddServiceBusEmulatorBroker` runs the pinned `azure-messaging/servicebus-emulator:2.0.1` container
  against the AppHost's existing SQL Server rather than a second engine (`Extensions.cs:261`,
  `WithImage` at `:274`, `ServiceBusEmulatorImageTag` at `:150`). The transport, written on the
  Azure.Messaging.ServiceBus SDK alone, picks its endpoint in a fixed order
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:37`,
  `ResolveEndpoint` at `:115-161`, doc at `:27-34`). A configured
  `MessageBus:AzureServiceBus:FullyQualifiedNamespace` wins: the transport signs in with a Microsoft
  Entra token from `DefaultAzureCredential`, pinned to
  `MessageBus:AzureServiceBus:ManagedIdentityClientId` when that is set (`:122-131`). With neither a
  namespace nor a connection string, registration fails naming both (`:133-140`). Otherwise the
  emulator keys off one marker and nothing else: when the connection string carries
  `UseDevelopmentEmulator=true` (`ServiceBusEmulatorSupport.IsEmulatorConnectionString`), the
  management-plane connection string is derived from `MessageBus:EmulatorAdminEndpoint` through
  `BuildAdminConnectionString` (`:145-153`); otherwise the one connection string serves both planes
  (`:155-160`). The helper is
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs:26`
  (`IsEmulatorConnectionString` at `:44`, `BuildAdminConnectionString` at `:59`). Both
  consumers are wired for it, through one framework selector rather than per-repo code:
  `BrokerSelection` in `MMCA.Common.Aspire.Hosting` (shipped in v1.231.0) reads a named environment
  variable (`IsServiceBusSelected`,
  `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs:36`), provisions the
  emulator when it reads `servicebus` and RabbitMQ otherwise, and returns an attach delegate
  (`AddSelectedBroker`, `:58`) that `WithSelectedBroker` applies to each service (`:82`). The
  delegate exists because the two `WithBroker` overloads take different resource types, so the choice
  cannot be one variable handed to one call (`:13-19`). ADC's AppHost makes that choice once on
  `ADC_BROKER` (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:98`, rationale at `:69-97`) and
  Store's on `STORE_BROKER` (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:74`, rationale at
  `:45-73`). Unset is the default in both, so the everyday inner loop pays neither the extra container
  nor its warm-up.
- **Production is Azure Service Bus, injected by Bicep.** Each service container app receives
  `MessageBus__Provider=AzureServiceBus` plus a `MessageBus__ConnectionString` secret reference:
  ADC at `MMCA.ADC/infra/main.bicep:2808-2809` (identity, `:2665`), `:3078-3079` (conference,
  `:2974`), `:3248-3249` (engagement, `:3141`), `:3417-3418` (notification, `:3307`); Store at
  `MMCA.Store/infra/main.bicep:2459-2460` (identity, `:2354`), `:2673-2674` (catalog, `:2586`),
  `:2822-2823` (sales, `:2723`). Every service in both repos reads its own per-service secret: Store
  names a distinct secret reference per app (`service-bus-connection-string-identity`, `-catalog`,
  `-sales`, at `:2386`, `:2617`, `:2767`), while ADC keeps the plain name
  `service-bus-connection-string` and resolves it to the Key Vault secret belonging to that one
  service (`MMCA.ADC/infra/main.bicep:2528-2547`, rationale at `:2525-2527`; each app's secret entry
  at `:2693`, `:3002`, `:3168`, `:3345`). Both templates also carry a `useEntraServiceBus` switch,
  default `false` (`MMCA.ADC/infra/main.bicep:51`, `MMCA.Store/infra/main.bicep:41`): set, each app
  additionally receives `MessageBus__AzureServiceBus__FullyQualifiedNamespace` and
  `MessageBus__AzureServiceBus__ManagedIdentityClientId` (ADC `:2316-2318`, `:2326-2328`,
  `:2336-2338`, `:2346-2348`; Store `:1827-1829`, `:1837-1839`, `:1847-1849`), the client id of the
  identity the app runs as: one shared apps identity by default, a per-app identity only under
  `usePerAppIdentities` (ADC `:39`, `:2285-2296`; Store `:29`, `:1907-1914`). The transport then
  signs in with that identity instead of the key, and ADC then sends an empty connection string in
  place of the secret reference (`:2809`). The service code is the same one the AppHost runs locally:
  the AppHost starts each project from source (`AddDotnetProject`, ADC `Program.cs:126`, Store
  `Program.cs:158`), while production runs images built from each service's Dockerfile
  (`MMCA.ADC/.github/workflows/deploy.yml:1540-1555`). The broker settings that differ are the
  provider, the connection string, `MessageBus__ProvisionTopology=false` (ADC `:2813`; the topology
  bullet below), which neither AppHost sets, so a local run provisions its topology and production
  does not, and the origin-signing key. With the switch on the namespace pair is added. Bicep also
  sets `MessageBus__QueueName` (ADC `:2810`), to the value each service's `appsettings.json` already
  carries. Both sides set the origin-signing variables, each under its own key and key id: `adc1` and
  `store1` in Bicep, `local` in both AppHosts (ADC `:2613-2618`,
  `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/BackgroundHopSettings.cs:48-51`; Store
  `MMCA.Store/infra/main.bicep:2181-2186`,
  `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/BackgroundHopSettings.cs:47-50`).
- **PostgreSQL is a built-in broker for any host whose database can carry one.**
  `MessageBus:Provider=PostgreSql` selects `PostgreSqlBrokerTransport`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:40`,
  name at `:59`), returned by `ResolveBrokerTransport` without an adapter call
  (`DependencyInjection.Messaging.cs:240-243`). It is framework code on Npgsql: subscriptions, queued
  messages and dead letters are three tables of one PostgreSQL database, so any PostgreSQL is the
  broker (`PostgreSqlBrokerTransport.cs:11-17`); a publish wakes receivers with `pg_notify`, a
  receiver claims rows with `FOR UPDATE SKIP LOCKED`, and a delayed redelivery is a row hidden until
  its `visible_after` (`:19-23`). It is the broker option for Google Cloud, for which MMCA.Common.Gcp
  registers no transport of its own (introduced under `[1.257.0]`, `MMCA.Common/CHANGELOG.md:1855`,
  heading `:1838`; rewritten on Npgsql under `[1.316.0]`, `:756`, heading `:754`). It reads the shared
  broker connection string and fails at registration without one (`PostgreSqlBrokerTransport.cs:126-132`).
  When an `INpgsqlDataSourceConfigurator` is registered the transport runs on the SAME shared
  `NpgsqlDataSource` the PostgreSQL contexts use for that connection string, the startup migration
  included, otherwise on a data source of its own (`:35-37`, `:118-124`), so an IAM token provider
  reaches the broker and its schema migration alike
  ([ADR-113](113-postgresql-as-a-first-class-engine.md) decision 10). The optional
  `MessageBus:PostgreSql:Schema` and `Role` keys
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlTransportSettings.cs:21`,
  `:28`) both default to `transport` (`:14`, effective values `:50`, `:53`), and
  `MessageBus:PostgreSql:MigrateOnStartup` (default `true`, `:36`) creates them at startup; a host
  whose deployment creates the schema separately turns it off. The transport registers the migrator
  itself, ahead of its receiver, and hosted services start in registration order, so the tables exist
  before any receiver starts (`PostgreSqlBrokerTransport.cs:79-83`, receiver `:92`); a consuming host
  also runs a dead-letter cleanup service (`:102`).
- **One resolution order for the connection string.** `ResolveBrokerConnectionString` prefers an
  explicit `MessageBus:ConnectionString`, then `ConnectionStrings:rabbitmq`, then
  `ConnectionStrings:messaging` (`DependencyInjection.Messaging.cs:327`, fallbacks `:334-335`). Aspire's `WithReference` and
  Bicep's `secretRef` therefore both land on a path the host already reads, and the transport
  selector stays separate from the credential. The one credential that does not travel this path is
  the Azure Service Bus namespace sign-in: a configured
  `MessageBus:AzureServiceBus:FullyQualifiedNamespace` is read by the transport itself and wins over
  any resolved connection string (`AzureServiceBusTransport.cs:122-131`).
- **Retry and redelivery policy is identical on every transport.** One framework receive pipeline,
  `BrokerReceivePipeline`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:29`),
  owns origin restore, the inbox, in-process retry, second-level redelivery and the dead-letter
  decision for every transport (`MMCA.Common/CHANGELOG.md:756`, under `[1.316.0]`), and
  `AddBrokerMessaging` registers it once per host (`DependencyInjection.Messaging.cs:125-135`). The
  policies are pure functions of one settings object in `BrokerTransportPolicies`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/BrokerTransportPolicies.cs:18`):
  `RetryDelay` doubles `RetryMinIntervalSeconds` per retry up to `RetryMaxIntervalSeconds` (`:38`),
  and `BuildRedeliveryIntervals` maps the redelivery list, clamped to the transport's delay cap
  (`:63`, `:76`); the backpressure knobs (`PrefetchCount`, `ConcurrentMessageLimit`) are read by each
  transport directly (`:7-9`). The values: `RetryLimit` 5, `RetryMinIntervalSeconds` 1,
  `RetryMaxIntervalSeconds` 30 (`MessageBusSettings.cs:95`, `:102`, `:108`). A transport contributes
  only how it delays a message and how far, declared as `IBrokerTransport.MaxRedeliveryDelay` and
  handed to the pipeline (`DependencyInjection.Messaging.cs:116`, `:129`). Azure Service Bus
  schedules a copy on the queue with no cap
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:22-24`, `:62`);
  RabbitMQ parks it in one delay queue per interval whose message time to live returns it to the
  host queue, so it needs no plugin
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs:13-16`,
  `:31`); PostgreSQL pushes the row's `visible_after` out (`PostgreSqlBrokerTransport.cs:21-23`,
  `:62`); Amazon SQS caps the delay at 15 minutes
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:65`). Second-level
  redelivery therefore runs on every transport, the Aspire RabbitMQ container included.
- **Service Bus Standard tier is forced by the topology; the topology is declared in Bicep, so the
  rules carry only `Send` + `Listen`.** Both namespaces are `Standard`/`Standard`
  (`MMCA.ADC/infra/main.bicep:1710-1713`, `MMCA.Store/infra/main.bicep:1542-1545`) because the
  transport publishes each event on its own topic and binds each consuming host to it with a
  subscription that forwards into the host's queue, and Basic supports queues only
  (`MMCA.ADC/infra/main.bicep:1700-1702`, `MMCA.Store/infra/main.bicep:1533-1535`). The transport
  can provision that topology itself: with `MessageBus:ProvisionTopology` on (the default,
  `MessageBusSettings.cs:85`) it registers `AzureServiceBusTopologyProvisioner`
  (`AzureServiceBusTransport.cs:83-89`) and creates the entities idempotently (`:17-21`). Neither
  consumer uses that in production: both templates declare every queue, topic and subscription (ADC
  from `MMCA.ADC/infra/main.bicep:1737`, Store from `MMCA.Store/infra/main.bicep:1569`) and set
  `MessageBus__ProvisionTopology=false` on every service app (ADC `:2813`, `:3083`, `:3253`, `:3422`;
  Store `:2464`, `:2677`, `:2826`). There is no shared client rule: each container app owns a
  namespace authorization rule of its own carrying `Send` + `Listen` and no `Manage`. ADC declares
  four (`identity-service`, `conference-service`, `engagement-service`, `notification-service` at
  `MMCA.ADC/infra/main.bicep:1890`, `:1901`, `:1912`, `:1923`, rationale `:1869-1874`, which names
  `BrokerTopologyBicepTests` as the gate that fails if any of them regains `Manage`); Store declares
  three (`catalog-app`, `sales-app`, `identity-app` at `MMCA.Store/infra/main.bicep:1713`, `:1724`,
  `:1735`, rationale `:1707-1710`). Neither repo sources a connection string from
  `RootManageSharedAccessKey`: each service reads its own `listKeys().primaryConnectionString`
  variable, four of them under a rationale comment in ADC (`MMCA.ADC/infra/main.bicep:286-291`,
  variables at `:293-296`, which skip `listKeys` and read `'unused'`
  once local auth is off, the switch at `:292`)
  and three in Store (`MMCA.Store/infra/main.bicep:215-219`, variables at `:220-222`). The move to
  managed identity ships behind flags in both templates: `useEntraServiceBus` signs the services in
  with their identity, then `disableServiceBusLocalAuth` switches SAS off on the namespace (ADC
  params `:51`, `:54`, the property written only under `useEntraServiceBus` at `:1723`, comment
  `:1714-1718`; Store params `:41`, `:44`, property `:1551`). ADC records that, with the topology
  declared, the operator grants Azure Service Bus Data Sender and Data Receiver per identity, the
  RBAC equivalent of `Send` and `Listen`, and that the SAS rules stay declared for rollback
  (`MMCA.ADC/infra/main.bicep:1882-1887`). Both flags default to `false`.
- **Tests use the transport the tier is testing.** A per-service integration host configures no
  provider, so `AddBrokerMessaging` short-circuits and the in-process bus stands
  (`DependencyInjection.Messaging.cs:75-78`). The cross-service round-trip tier runs the real broker: the
  shared fixture base sets `MessageBus__Provider=RabbitMq` plus
  `ConnectionStrings__rabbitmq` against a Testcontainers RabbitMQ for every host it boots
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing/Fixtures/CrossServiceFixtureBase.cs:258-259`).
- **A dedicated emulator tier exists to prove the production binding, and it gates the deploy.** The
  fixture is framework code, not a per-repo copy: `ServiceBusEmulatorFixtureBase`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:57`) ships in
  `MMCA.Common.Testing.Azure` (it was in `MMCA.Common.Testing` from v1.178.0 until v1.255.0), and both consumers subclass it, supplying only their
  `ReceiveQueueName` (`:144`), their contracts through `ConfigureConsumers` (`:304`, doc at `:51-54`), the
  `[CollectionDefinition]` class (per test assembly by construction) and the assertions. The base owns
  everything that was hand-copied on both sides before: the pinned image (`DefaultEmulatorImage`,
  `mcr.microsoft.com/azure-messaging/servicebus-emulator:2.0.1`, `:64`, 2.x on purpose because the HTTP
  management plane the transport provisions its topology through shipped in 2.0.0, `:60-62`); the
  admin-plane connection string built against the mapped port 5300 (`AdminPlanePort` `:67`,
  `ComposeAdminConnectionString` `:158`, pure and static so it is unit-testable without a container);
  and the framework's own Azure Service Bus transport, run in a generic host the fixture builds
  through `AddBrokerMessaging` (`TransportHost` `:72`, built and started at `:350-353`), so the tier
  exercises the same transport, publisher and receiver production runs. It does not exercise
  production's entity path: the fixture leaves `MessageBus:ProvisionTopology` at its default (on,
  `MessageBusSettings.cs:85`), so its receiver provisions the topology in the background
  (`ServiceBusEmulatorFixtureBase.cs:335-337`) through `AzureServiceBusTopologyProvisioner`, while
  every production app runs with provisioning off against the Bicep-declared topology and a
  `Send` + `Listen` rule. The emulator's one-hour ceiling on entity time-to-live and
  auto-delete is handled by the transport, which keeps every entity it provisions there beneath it
  (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs:21-23`,
  `EmulatorEntityQuota` at `:36`). Two shapes the base enforces rather than suggests: the transport
  host lives on the FIXTURE and starts once for the whole tier (a test class implementing `IAsyncLifetime`
  is re-instantiated per `[Fact]`, so a host created there re-provisions the entire topology through an
  admin plane that throttles at roughly one admin operation per second), and exactly ONE queue is
  provisioned (`ReceiveQueueName`), so an added contract costs a topic plus a subscription
  rather than another queue. Both startup phases are wall-clock bounded by overridable budgets
  (`ContainerStartTimeout` 4 minutes, `BusStartTimeout` 3 minutes, `BusStopTimeout` 1 minute, `:127`,
  `:133`, `:136`) that
  throw a named PHASE 1 or PHASE 2 `TimeoutException`: the point is not only failing sooner but
  keeping the evidence, since a step killed by the JOB timeout has its log discarded, which is what
  left ADC's 7-of-7 hang (2026-07-21 to 07-24) unlocalized for a week. Both jobs are **authoritative**
  in a workflow that runs on weeknights and, in ADC, on every pull request to `main`
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml:34-35`): neither carries `continue-on-error` (ADC jobs
  `MMCA.ADC/.github/workflows/cross-service-tests.yml:98` and `:169`, rationale `:143-153`, cron `:41`;
  Store's `servicebus-emulator-smoke` job in
  `MMCA.Store/.github/workflows/cross-service-tests.yml:168`), and each repo's `cross-service-freshness`
  deploy gate requires BOTH the `cross-service` job and the `servicebus-emulator-smoke` job to have
  concluded success in one and the same run, whatever triggered it: the gate lists completed runs
  with no event or branch filter (`MMCA.Common/.github/actions/freshness-gate/action.yml:170-186`),
  so a nightly, a dispatched run or, in ADC, a pull request run can satisfy it (ADC `MMCA.ADC/.github/workflows/deploy.yml:1406-1408`,
  same-run mode `:1409`; Store `MMCA.Store/.github/workflows/deploy.yml:1173-1175`, `:1176`). In both
  repos the gate is a step (ADC `:1391`, Store `:1158`) of one consolidated `freshness` job (ADC
  `:1334`, Store `:1102`), and the deploy asserts `needs.freshness.result == 'success'` (ADC `:1764`,
  with `freshness` in `deploy.needs` at `:1729`; Store `:1514`, `deploy.needs` at `:1483`). ADC
  promoted the tier on 2026-08-31 (TD-17)
  and Store followed immediately after, so the transport only production runs is a deploy
  precondition in both apps. Both gates count per-JOB conclusions rather than the run conclusion, so a
  still-advisory job elsewhere in the same workflow cannot drag a proven run down.

Adoption differs by repo. ADC and Store select a broker on every extracted service, local and
production alike. MMCA.Helpdesk stays on `InProcess`: its monolith host calls the same
`AddBrokerMessaging(builder.Configuration)` with no `MessageBus:Provider` configured, as a
`.Register(s => s.AddBrokerMessaging(builder.Configuration))` step of its application pipeline
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:149`), and its AppHost provisions no
broker, so extraction later is an AppHost change rather than a code change.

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
  (`AzureServiceBusTransport.cs:17-21`).
- **Identical retry configuration is what makes the two brokers substitutable.** Retry semantics are
  the behavior most likely to differ between transports, so no transport implements them: every
  delivery goes through the same receive pipeline, configured from the same settings object, and a
  transport supplies only its delay mechanism; a difference would have to be introduced deliberately.
- **Tier and rights are recorded because they are not obvious and fail late.** A Basic namespace
  deploys cleanly and then fails at the first publish, in production, because there is no topic to
  publish on. The rights fail the other way round: `Send` + `Listen` is enough only because every
  entity is declared in Bicep and provisioning is off, so a revision started with
  `ProvisionTopology` on, or an event published without its topic in the template, fails at runtime
  rather than at deploy (`MMCA.ADC/infra/main.bicep:1742-1743`, `:1876-1880`). Writing both
  constraints next to the resources is what keeps a cost-trimming pass from "downgrading" the
  namespace and a rights review from guessing.
- **The emulator tier is each consumer's only automated pre-production evidence for the production
  transport.** Every other ADC or Store tier that exercises messaging runs on RabbitMQ or in-process,
  so without it an app's own contracts would first cross Azure Service Bus in a deploy. MMCA.Common's
  CI runs the transport itself against the same emulator, through the same fixture base, in an
  `azure-integration` job on code changes, but that job is not a required check and covers no
  consumer's contracts (`MMCA.Common/.github/workflows/ci.yml:1434-1449`). The local `ADC_BROKER=servicebus` (or
  `STORE_BROKER=servicebus`) stack
  runs the same transport on a developer machine, which is what makes a Service-Bus-only bug
  reproducible in the inner loop, but it is a debugging tool: nothing runs it on a schedule and
  nothing gates on it.

## Trade-offs
- **Two brokers means two behaviors to keep aligned.** Configuration parity is enforced by one code
  path, but the products still differ (Service Bus schedules a redelivery on the broker and
  dead-letters to its native sub-queue, RabbitMQ parks a redelivery in a per-interval delay queue and
  dead-letters to `{queue}-error`,
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/RabbitMq/RabbitMqBrokerTransport.cs:13-16`,
  `AzureServiceBusTransport.cs:22-24`), so a transport-specific behavior
  can still be adopted by accident. The local Service Bus emulator narrows that window but does not
  close it: it is opt-in and off by default, so the inner loop a developer actually runs is still the
  divergent one unless they set `ADC_BROKER=servicebus` or `STORE_BROKER=servicebus`.
- **The production transport gates the merge in ADC and only a recency check in Store.** Both
  emulator jobs
  are authoritative and both `cross-service-freshness` gates require them
  (`MMCA.ADC/.github/workflows/deploy.yml:1406-1408` and the Store equivalent). In ADC the workflow
  also runs on every pull request to `main`, with no path filter
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml:25-30`, `:34-35`), and `cross-service` and
  `servicebus-emulator-smoke` are required checks (`MMCA.ADC/CONTRIBUTING.md:89-90`), so a
  Service-Bus-only regression blocks the merge that introduces it. Store's workflow has only the
  schedule and manual dispatch (`MMCA.Store/.github/workflows/cross-service-tests.yml:29-35`) and
  neither job is among its required checks (`MMCA.Store/CONTRIBUTING.md:89-91`), so there the same
  regression can merge, and the merge deploys itself (`MMCA.Store/.github/workflows/deploy.yml:26-27`)
  on a proof that predates it. A red nightly does not block the next Store deploy by itself: the gate
  passes over a run in which either job did not succeed and takes the newest run in which both did
  (`MMCA.Common/.github/actions/freshness-gate/action.yml:207-225`), and it fails only when that proof
  is more than 5 whole days old (`:159-168`, `MMCA.Store/.github/workflows/deploy.yml:1171`). The
  action's failure key, which would block on an open failure, is set only on the DR gate (`:1130`), so
  the residual in Store is that 5-day tolerance. The gate reads recency in both repos by design: a
  deploy never waits on a Testcontainers run
  (`MMCA.ADC/.github/workflows/cross-service-tests.yml:18-23`,
  `MMCA.Store/.github/workflows/cross-service-tests.yml:18-22`), and the 5 days absorb the
  weekday-only cadence (`MMCA.ADC/.github/workflows/deploy.yml:1402-1404`). The sanctioned way past a
  red job is a fix or a green re-run, never re-adding `continue-on-error`. The deploy gate has one
  escape hatch, `deploy.yml`'s break-glass `skip_freshness_gates` input (ADC `:13`, Store `:35`),
  which forces a written justification into the run summary. It does not reach ADC's merge gate: the
  required checks bind administrators too (`enforce_admins`, `MMCA.ADC/CONTRIBUTING.md:92-94`).
- **The emulator is not Azure Service Bus.** It imposes its own quotas (the one-hour ceiling on
  entity time-to-live and auto-delete the transport keeps its entities beneath,
  `MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/ServiceBusEmulatorSupport.cs:21-23`, `:36`, plus a throttled
  admin plane and a 10-connection namespace quota), so a green
  smoke proves the binding and the round-trip over the transport's naming, not production behavior
  at volume, and not the declared topology or the reduced rights production runs with (the tier
  provisions its own entities).
- **The rules are namespace-wide, and the declared topology must move with the code.** Dropping
  `Manage` means a compromised container can no longer rewrite the topology or the forwarding, but it
  can still publish on any topic and receive from any queue of the namespace, because entity-scoped
  rules on that many entities would multiply the secrets (`MMCA.ADC/infra/main.bicep:1869-1874`).
  Store's three rules are namespace-level too (`MMCA.Store/infra/main.bicep:1711-1713`, parent the
  namespace), so the same reach applies there. The managed identity path grants the same reach,
  Data Sender and Data Receiver per identity (`MMCA.ADC/infra/main.bicep:1882-1887`). The price of
  declaring the topology is that every published event needs its topic in the template, or the
  publish fails with nothing to create it (`:1742-1743`), and every consumer its subscription, or
  the topic accepts the message and the consumer silently never receives it (the template declares
  one subscription per consuming host, `:1745-1746`; the drop itself is stated only by the emulator
  fixture's note that a topic drops a message published before its subscription exists,
  `ServiceBusEmulatorFixtureBase.cs:336-337`); and a
  revision from before the declared topology can be rolled back onto these rules only with `Manage`
  restored on its rule (`:1876-1880`).
- **Provider selection is per host and silent when missing.** A service that never receives
  `MessageBus__Provider` keeps the in-process bus and publishes nothing to the broker, without an
  error (`DependencyInjection.Messaging.cs:75-78`); correctness depends on auditing the AppHost and the Bicep
  env lists, the same inventory caveat ADR-021 carries for the inbox.
- **The choice lives in AppHost prose that has to be maintained alongside the calls.** The note above
  ADC's Notification registration describes the `WithMmcaServiceInfrastructure` chain every service
  shares, the selected broker included
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:118-122`, the call it describes at
  `:137-138`). It currently matches the helper: it says the chain marks no endpoint external
  (`:121`), and the helper leaves service endpoints internal unless the host chains
  `WithExternalHttpEndpoints()` itself
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs:28-31`,
  chain at `:73-84`), with nothing but review keeping it so. The `ADC_BROKER` opt-in adds a
  second block of the same kind, a rationale above the selection itself that ends in a pointer to
  the Common `BrokerSelection` (`:69-97`, the pointer at `:94-97`), and Store's `STORE_BROKER` opt-in
  carries its own (`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:45-73`). The Bicep carries
  the same kind of prose, and two blocks have drifted: the note above the Engagement app's broker
  variables still says it creates its queue, topics and subscriptions at startup and that its rule
  carries `Manage` (`MMCA.ADC/infra/main.bicep:3246-3247`), and the note above the Notification
  app's says a publish creates a missing topic and that its rule carries `Manage` (`:3414-3415`).
  The same blocks set `ProvisionTopology` to `false` (`:3253`, `:3422`), the topology note says a
  publish to a missing topic fails (`:1742-1743`), and both rules carry `Send` + `Listen` only
  (`:1910-1919`, `:1921-1930`). Keeping the
  transport decision in orchestration and template code puts the explanation in comments, which are
  not checked by anything.

## Alternatives rejected
- **A hand-written Google Cloud Pub/Sub transport** (weighed 2026-10-25). An `IBrokerTransport` in
  MMCA.Common.Gcp written directly against the Pub/Sub SDK; MMCA.Common.Gcp registers none. Rejected
  because the built-in PostgreSQL transport already gives a Google Cloud host a broker on a
  PostgreSQL database behind the shared receive pipeline
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:11-17`),
  so a Pub/Sub transport would be a fifth hand-written transport, beside RabbitMQ, PostgreSQL, Azure
  Service Bus and Amazon SQS (`MMCA.Common/CHANGELOG.md:756`, under `[1.316.0]`), maintained for one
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
`notification-service` (`MMCA.ADC/infra/main.bicep:980`, `:992`, `:1004`, `:1016`) and states the
absence in the template itself, "One rule per service (SEC-ADC-26): there is no namespace-wide
shared credential" (`:200`); Store declares `catalog-app`, `sales-app` and `identity-app`
(`MMCA.Store/infra/main.bicep:1005`, `:1017`, `:1029`) under the matching note, "One namespace
authorization rule per container app, and no namespace-wide shared credential" (`:981`). Store's
namespace keeps local auth enabled precisely because those three rules are SAS credentials
(`MMCA.Store/infra/main.bicep:984-985`).

The consequence for this record is operational rather than architectural: dev/prod parity is
unaffected (the emulator tier has no SAS at all), but a rotation is now a per-service action instead
of a synchronized restart of every service on the namespace, and a leaked connection string names
which service leaked it.

## Revision (2026-10-01)
The local Service Bus emulator path is no longer ADC-only. Store's AppHost selects its broker once
on `STORE_BROKER=servicebus`: set, it calls `AddServiceBusEmulatorBroker` over the existing SQL
Server; unset, it keeps `AddMessageBroker()`
(`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:74-86`, rationale at `:51-73`, which
states that it mirrors ADC's `ADC_BROKER` switch). All three Store services attach through the same
repo-local `WithSelectedBroker(withBroker)` helper ADC uses (`:167`, `:193`, `:239`;
`MMCA.Store/Source/Hosting/MMCA.Store.AppHost/BrokerSelection.cs:21-26`), so the record that
Store's AppHost wires RabbitMQ unconditionally is replaced, and the Rationale and Trade-offs now
name both opt-in variables. The transport decision itself is unchanged: RabbitMQ stays the local
default and nothing schedules or gates on the local emulator stack.

The same pass re-anchors citations that drifted with file growth. The broker registration,
connection-string resolution and transport configuration now live in the partial file
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`, so every
former `DependencyInjection.cs` anchor points there; the `MessageBusSettings.cs`, both
`main.bicep` templates, the ADC AppHost and workflow files, and the Helpdesk host anchors are
refreshed in place with no change in what they show. Store's Bicep now gives each service its own
`MessageBus__ConnectionString` secret reference (`MMCA.Store/infra/main.bicep:1513`, `:1679`,
`:1811`), consistent with the per-service rules recorded in the 2026-09-07 revision. The ADC
freshness gate now runs through the shared `freshness-gate` composite action
(`MMCA.ADC/.github/workflows/deploy.yml:915`) with the same same-run, per-job requirement
(`:923-926`).

## Revision (2026-10-06)
- The broker selector is framework code now. `BrokerSelection` in `MMCA.Common.Aspire.Hosting`
  (v1.231.0) owns `IsServiceBusSelected`, `AddSelectedBroker` and `WithSelectedBroker`
  (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/BrokerSelection.cs:35`, `:57`, `:81`), and
  neither AppHost keeps a repo-local `BrokerSelection.cs`. Each AppHost selects in one line (ADC
  `Program.cs:94`, Store `Program.cs:78`), so the local-development bullets are restated around the
  Common helper. The 2026-10-01 record of Store's "repo-local helper ADC uses" and its anchors
  (`Program.cs:74-86`, `:51-73`, `:167`, `:193`, `:239`, `BrokerSelection.cs:21-26`) describe that
  date; today they are `Program.cs:78`, `:50-77`, `:162`, `:188`, `:234` and the Common file above.
- ADC, like Store, gives every service its own broker secret: each app's
  `service-bus-connection-string` resolves to a per-service Key Vault secret
  (`MMCA.ADC/infra/main.bicep:1562-1584`), so the production bullet no longer reads as Store-only.
- Both transport branches also apply the same `ApplyBackpressure(cfg, settings)` before
  `ConfigureEndpoints` (`DependencyInjection.Messaging.cs:297`, `:337`), now named in the retry bullet.
- The 2026-09-07 anchors moved: ADC rules are `MMCA.ADC/infra/main.bicep:1109`, `:1121`, `:1133`,
  `:1145` with the "One rule per service" line at `:229`; Store rules are
  `MMCA.Store/infra/main.bicep:1035`, `:1047`, `:1059`, the note at `:1011` and the local-auth
  remark at `:1014-1015`. The 2026-10-01 Store sales secret reference is now `:1814`, and the ADC
  composite action and required jobs are `deploy.yml:962` and `:970-973`.
- Every live-section anchor was re-verified against current source and re-anchored where it drifted.

## Revision (2026-10-07)
Re-verified against current source. The transport decision, the three provider values, the
per-service Standard-tier rules with `Send` + `Listen` + `Manage`, the authoritative emulator tier and
the same-run, two-job deploy requirement are unchanged. What moved is the shape of both repos' deploy
gate and every ADC anchor, shifted by the changes merged on 2026-10-07.

1. Neither repo's `cross-service-freshness` gate is a job of its own any more. Store made the same
   consolidation on the same day: the gate is a step (`MMCA.Store/.github/workflows/deploy.yml:825`)
   of one `freshness` job (`:774`), requires both jobs in the same run (`:840-843`), and the deploy
   asserts `needs.freshness.result == 'success'` (`:1113`). On ADC it is a step
   (`MMCA.ADC/.github/workflows/deploy.yml:870`) of one consolidated `freshness` job (`:817`) that
   runs four freshness steps and fails when any of them fails; `deploy.needs` names `freshness`
   (`:1145`) and the deploy asserts `needs.freshness.result == 'success'` (`:1179`). The step still
   calls the shared composite action (`:877`) with a 5-day window (`:883`) and requires
   `cross-service` and `servicebus-emulator-smoke` in the same run (`:885-888`), so the Decision
   bullet now cites each repo's step and parent job instead of a standalone gate job, and the
   Trade-offs bullet names both repos' `skip_freshness_gates` input.
2. Anchors re-verified against current source: ADC AppHost services
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:128`, `:157`, `:200`, `:228`, selection
   `:97`, rationale `:69-96` (Common pointer `:93-96`), Notification note `:117-119`; ADC Bicep
   container apps `MMCA.ADC/infra/main.bicep:1675`, `:1922`, `:2075`, `:2210`, broker env pairs
   `:1791-1792`, `:2016-2017`, `:2160-2161`, `:2313-2314`, per-service Key Vault secrets
   `:1586-1608`, Standard sku `:1089-1092`, Basic rationale `:1080-1081`, rules `:1129`, `:1141`,
   `:1153`, `:1165` (declarations `:1129-1175`, rights `:1133-1137`), `Manage` rationale
   `:1102-1114`, residual risk `:1116-1128`, `listKeys` rationale `:227-230` (the "One rule per
   service" line is `:230`) and variables `:231-234`; ADC cross-service workflow jobs
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:79` and `:142`, authoritative rationale
   `:116-126`, cron `:32`; ADC `deploy.yml` window `:883` and break-glass `skip_freshness_gates`
   input `:13`. The 2026-10-06 revision's anchors and its re-verification note were accurate on
   that date and stay as written.

## Revision (2026-10-19)
Re-verified against current source. The transport decision is unchanged. The Helpdesk monolith host
composes its application pipeline through `AddMmcaApplicationPipeline`
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:121`), and the same
`AddBrokerMessaging(builder.Configuration)` call is now its second `Register` step (`:139`), after
module discovery (`:125-133`) so its `Replace` calls still win over the loader's. Helpdesk still
configures no `MessageBus:Provider` and stays on `InProcess`; the Adoption paragraph's dead `:130`
anchor is re-pointed to `:139`.

## Revision (2026-10-21)
Re-verified against current source. The transport decision, the three provider values, the
RabbitMQ and emulator `WithBroker` overloads, the pinned `servicebus-emulator:2.0.1` image, the
Standard-tier namespaces, the seven per-service rules with `Send` + `Listen` + `Manage`, the
per-service `listKeys()` variables and the same-run, two-job deploy gate are unchanged. Only line
anchors moved.

1. Anchors re-verified against current source: `AddMessageBroker`
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:172-177`, the RabbitMQ
   `WithBroker` overload `:264-274`, the emulator overload `:292-304`, `AddServiceBusEmulatorBroker`
   `:213-250` with `ServiceBusEmulatorImageTag` at `:119`; Store AppHost service attachments
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:162`, `:189`, `:250` (selection still
   `:78`); ADC Bicep container apps `MMCA.ADC/infra/main.bicep:1825`, `:2078`, `:2231`, `:2366`,
   broker env pairs `:1947-1948`, `:2172-2173`, `:2316-2317`, `:2469-2470`, per-service Key Vault
   secrets `:1736-1758`, Standard sku `:1239-1242`, Basic rationale `:1230-1231`, rules `:1279`,
   `:1291`, `:1303`, `:1315` (declarations `:1279-1325`, rights `:1283-1287`), `Manage` rationale
   `:1252-1264`, residual risk `:1266-1278` (the `listKeys` comment `:227-230` and variables
   `:231-234` did not move); Store Bicep container apps `MMCA.Store/infra/main.bicep:1508`, `:1690`,
   `:1814`, broker env pairs `:1601-1602`, `:1769-1770`, `:1905-1906`, Standard sku `:1078-1081`,
   Basic rationale `:1070-1072`, rules `:1114`, `:1126`, `:1138` (declarations `:1114-1148`, rights
   `:1118-1122`), `Manage` rationale and residual `:1104-1113`, `listKeys` comment `:158-162` and
   variables `:163-165`; ADC `MMCA.ADC/.github/workflows/deploy.yml` `freshness` job `:832`,
   `cross-service-freshness` step `:885`, 5-day window `:898`, required jobs `:900-903`,
   `deploy.needs` `:1160`, assert `:1194` (break-glass input still `:13`); Store
   `MMCA.Store/.github/workflows/deploy.yml` `freshness` job `:776`, step `:827`, required jobs
   `:842-845`, `deploy.needs` `:1098`, assert `:1128` (break-glass input still `:26`). The earlier
   revisions' anchors were accurate on their dates and stay as written.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) opens the transport selection to adapters. Which
broker runs where is unchanged: in-process for monoliths, RabbitMQ locally, Azure Service Bus in
production, injected by Bicep.

1. **A string provider and a transport extension point.** `MessageBusSettings.Provider` is a `string`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:25`); the
   `MessageBusProvider` enum is gone, values compare case-insensitively, blank means `InProcess` and a
   numeric value is rejected (`MMCA.Common/CHANGELOG.md:26`). `IBrokerTransport`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/IBrokerTransport.cs:24`) is
   registered through `AddBrokerTransport`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:148`) and
   resolved by name in `AddBrokerMessaging` (`:66`, `ResolveBrokerTransport` at `:177`, RabbitMQ built
   in at `:179`-`:181`). A name with no registered transport throws, naming the package and the call
   (`MessageBusProviders.cs:25`-`:29`; `DependencyInjection.Messaging.cs:199`-`:203`).
2. **Azure Service Bus is an adapter transport.** A host whose provider can be `AzureServiceBus` calls
   `AddAzureServiceBusTransport()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:117`-`:118`)
   before `AddBrokerMessaging`; it registers `AzureServiceBusTransport`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:16`, name at
   `:19`), whose emulator and production host paths are the ones the Decision describes (`:41`-`:48`).
3. **Amazon SQS/SNS is a second adapter transport.** `AddAmazonSqsTransport()`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:79`) registers
   `AmazonSqsTransport` under `AmazonSqs`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:37`, `:40`), configured
   under `MessageBus:AmazonSqs` (`AmazonSqsTransportSettings.cs:8`; `MMCA.Common/CHANGELOG.md:12`). Its
   unconfigured redelivery default is `[60, 300, 900]` (`AmazonSqsTransport.cs:55`) under the 900-second
   SQS delay cap (`:43`), a longer configured interval fails `AddBrokerMessaging` (`:159`-`:161`), and the
   `MMCA-*` headers travel in the envelope body rather than as message attributes (`:30`-`:33`,
   `:134`-`:135`). No consumer selects it today.
4. **Redelivery binding fix.** `RedeliveryIntervalsSeconds` is now `IReadOnlyList<int>?` and `null`
   when unconfigured (`MessageBusSettings.cs:234`), with the framework default `[60, 600, 3600]` moved
   to `DefaultRedeliveryIntervalsSeconds` (`:212`) and the effective list built by
   `BrokerTransportPolicies.BuildRedeliveryIntervals` (`BrokerTransportPolicies.cs:131`, `:144`). The
   configuration binder used to append a configured list to the property's initializer, so
   `[60, 300, 900]` bound as six values and `[0]` never turned redelivery off
   (`MMCA.Common/CHANGELOG.md:21`). A configured list now replaces the default, and `[0]` yields an
   empty list (`BrokerTransportPolicies.cs:124`-`:125`), which skips delayed redelivery (`:62`-`:66`).
5. **Corrected in place:** the provider bullet (the enum and its `MessageBusSettings.cs:236-252`
   anchor), the emulator delegation (formerly inside `ConfigureBrokerTransport`, now in
   `AzureServiceBusTransport`), the connection-string resolution anchor, the retry bullet (formerly two
   branches of `ConfigureBrokerTransport`, now `BrokerTransportPolicies`), the `AddBrokerMessaging`
   early-return anchor, a Trade-offs anchor, and the fixture path, now in `MMCA.Common.Testing.Azure`.
   The anchors inside earlier revisions are left as recorded.

## Revision (2026-10-25)
Which broker runs where in ADC, Store and Helpdesk is unchanged.

1. **A third built-in provider.** `PostgreSql`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/MessageBusProviders.cs:27`)
   joins `InProcess` and `RabbitMq` (`:16`, `:19`) as a built-in transport: MassTransit v8's SQL
   transport for PostgreSQL with the shared receive policies and native delayed redelivery, on the
   shared `NpgsqlDataSource` when an `INpgsqlDataSourceConfigurator` is registered (else the connection
   string), and the broker option for Google Cloud (`MMCA.Common/CHANGELOG.md:24`).
   It is recorded as a new Decision bullet, and the retry bullet now names it among the transports
   that redeliver natively.
2. **Rejected alternative recorded:** a hand-written Pub/Sub transport (see Alternatives rejected).
3. **Corrected in place:** the opening sentence's "three-value" selector; the provider bullet's
   `MessageBusProviders.cs` anchors (`:15`, `:18`, now `:16`, `:19`); the `AddBrokerMessaging`
   early return (`DependencyInjection.Messaging.cs:54`, now `:57-59`, in the Decision, the tests
   bullet and Trade-offs); the `BrokerMessageBus` and `BrokerEventBus` replacements (`:95`, `:101`,
   now `:114`, `:120`); and `ResolveBrokerConnectionString` (`:248`, now `:264`, its doc-comment
   anchor dropped). The other Decision anchors and those inside earlier revisions are left as recorded.

## Revision (2026-10-26)
Re-verified against current source. Which broker runs where, the five provider names, the shared
receive policies with `RetryLimit` 5, `RetryMinIntervalSeconds` 1 and `RetryMaxIntervalSeconds` 30
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:99`, `:106`,
`:112`), `EnableDelayedRedelivery` defaulting to `false`, the Standard-tier namespaces, the seven
per-service rules with `Send` + `Listen` + `Manage` and the same-run, two-job deploy gate are
unchanged. Only line anchors moved, plus the `CHANGELOG.md` citations, which had pointed at lines
that later releases pushed down to unrelated bullets.

1. **`CHANGELOG.md` citations re-pointed.** The PostgreSQL broker and Pub/Sub absence bullet is now
   `MMCA.Common/CHANGELOG.md:86` under `[1.257.0]` (heading `:69`); the Decision and Alternatives
   rejected cite it there with the release named, since a changelog line moves with every release.
   The earlier revisions' `CHANGELOG.md` anchors (`:12`, `:21`, `:24`, `:26`) are left as recorded;
   the content they name sits under `[1.255.0]` (heading `:111`).
2. Anchors re-verified against current source: `EmulatorAdminEndpoint` `MessageBusSettings.cs:56`,
   `EnableDelayedRedelivery` `:206`; the emulator `WithBroker` overload
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:293-305`; the fixture's
   static constructor
   `MMCA.Common/Source/Hosting/MMCA.Common.Testing.Azure/Fixtures/ServiceBusEmulatorFixtureBase.cs:70`
   (class at `:54`); ADC AppHost service attachments
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:129`, `:158`, `:201`, `:229`, selection `:98`,
   rationale `:69-97` with the `BrokerSelection` pointer `:94-97`, Notification note `:118-120`;
   Store AppHost attachments `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:163`, `:190`,
   `:251`, selection `:79`, rationale `:50-78`; ADC Bicep container apps
   `MMCA.ADC/infra/main.bicep:1861`, `:2114`, `:2267`, `:2402`, broker env pairs `:1983-1984`,
   `:2208-2209`, `:2352-2353`, `:2505-2506`, per-service Key Vault secrets `:1772-1794`, Standard sku
   `:1273-1276`, Basic rationale `:1264-1265`, rules `:1313`, `:1325`, `:1337`, `:1349`
   (declarations `:1313-1359`, rights `:1317-1321`), `Manage` rationale `:1286-1298`, residual risk
   `:1300-1312` (the `listKeys` comment `:227-230` and variables `:231-234` did not move); Store
   Bicep container apps `MMCA.Store/infra/main.bicep:1514`, `:1696`, `:1820`, broker env pairs
   `:1607-1608`, `:1775-1776`, `:1911-1912`, Standard sku `:1082-1085`, Basic rationale
   `:1074-1076`, rules `:1118`, `:1130`, `:1142` (declarations `:1118-1152`, rights `:1122-1126`),
   `Manage` rationale and residual `:1108-1117` (the `listKeys` comment `:158-162` and variables
   `:163-165` did not move); ADC `MMCA.ADC/.github/workflows/deploy.yml` `freshness` job `:833`,
   `cross-service-freshness` step `:886`, 5-day window `:899`, required jobs `:901-903` with
   `required-jobs-mode: same-run` at `:904`, `deploy.needs` `:1161`, assert `:1195` (break-glass
   input still `:13`); Store `MMCA.Store/.github/workflows/deploy.yml` `freshness` job `:777`, step
   `:828`, 5-day window `:841`, required jobs `:843-845` with same-run mode at `:846`,
   `deploy.needs` `:1099`, assert `:1129` (break-glass input still `:26`). The anchors inside earlier
   revisions are left as recorded.

## Revision (2026-10-28)
Re-verified against current source. Which broker runs where, the `MessageBus__Provider` plus
`MessageBus__ConnectionString` pair on every service container app, the per-service broker secrets
in both repos, the Standard-tier namespaces and the seven per-service rules with `Send` + `Listen` +
`Manage` are unchanged. Only line anchors moved, and the production bullet now names Store's three
per-app secret references.

1. **Store per-app secret names spelled out.** Store's three apps reference
   `service-bus-connection-string-identity`, `-catalog` and `-sales`
   (`MMCA.Store/infra/main.bicep:1609`, `:1777`, `:1913`); ADC's four apps keep the plain
   `service-bus-connection-string` and resolve it to `kvIdentityServiceBusConn`,
   `kvConferenceServiceBusConn`, `kvEngagementServiceBusConn` and `kvNotificationServiceBusConn`
   (`MMCA.ADC/infra/main.bicep:1885`, `:2138`, `:2290`, `:2436`). The ADC Key Vault secret range is
   narrowed to the four broker secrets (`:1772-1791`, rationale `:1769-1771`); the former
   `:1772-1794` ran into the unrelated notification hub secret at `:1792`.
2. Anchors re-verified against current source: ADC Bicep container apps
   `MMCA.ADC/infra/main.bicep:1858`, `:2111`, `:2264`, `:2399`, broker env pairs `:1980-1981`,
   `:2205-2206`, `:2349-2350`, `:2502-2503` (Standard sku `:1273-1276`, Basic rationale
   `:1264-1265`, rules `:1313`, `:1325`, `:1337`, `:1349`, rights `:1317-1321`, `Manage` rationale
   `:1286-1298` and residual risk `:1300-1312` did not move); Store Bicep container apps
   `MMCA.Store/infra/main.bicep:1515`, `:1697`, `:1821`, broker env pairs `:1608-1609`,
   `:1776-1777`, `:1912-1913`, Standard sku `:1083-1086`, Basic rationale `:1075-1077`, rules
   `:1119`, `:1131`, `:1143` (declarations `:1119-1153`, rights `:1123-1127`), `Manage` rationale and
   residual `:1109-1118` (the `listKeys` comment `:158-162` and variables `:163-165` did not move);
   the PostgreSQL broker and Pub/Sub absence bullet `MMCA.Common/CHANGELOG.md:129` under `[1.257.0]`
   (heading `:112`). The 2026-10-24 revision's `AddBrokerTransport`, `ResolveBrokerTransport` and
   `AddAmazonSqsTransport` anchors now read
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:159`, `:188`
   and `MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:85`; they and the
   other anchors inside earlier revisions are left as recorded.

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
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:81-84`, doc
   `:12-17`); then the emulator branch (`:85-92`); then `cfg.Host(connectionString)` (`:94-97`).
   With neither a namespace nor a connection string it throws at registration (`:68-75`). The
   emulator bullet is restated around the three paths, and the connection-string bullet now records
   that the namespace sign-in does not travel through `ResolveBrokerConnectionString`.
2. **Managed identity behind flags in both templates.** `useEntraServiceBus` (default `false`,
   `MMCA.ADC/infra/main.bicep:51`, `MMCA.Store/infra/main.bicep:41`) adds
   `MessageBus__AzureServiceBus__FullyQualifiedNamespace` and a `ManagedIdentityClientId` (the shared
   apps identity by default, per app only under `usePerAppIdentities`) to every service (ADC `:1917-1919`, `:1927-1929`, `:1937-1939`, `:1947-1949`; Store `:1440-1442`,
   `:1450-1452`, `:1460-1462`); ADC then sends an empty `MessageBus__ConnectionString` instead of the
   secret reference (`MMCA.ADC/infra/main.bicep:2258`, `:2498`, `:2654`, `:2810`), while Store keeps
   its secret reference (`MMCA.Store/infra/main.bicep:1923`, `:2108`, `:2244`).
   `disableServiceBusLocalAuth` (default `false`, ADC `:54`, Store `:44`) then switches SAS off: ADC
   writes `disableLocalAuth` only under `useEntraServiceBus` (`MMCA.ADC/infra/main.bicep:1445`,
   comment `:1436-1440`) and skips `listKeys` once local auth is off (`:259-263`); Store writes it
   unconditionally (`MMCA.Store/infra/main.bicep:1298`, comment `:1295-1297`). ADC records the Data
   Owner grant per identity and keeps the SAS rules for rollback (`MMCA.ADC/infra/main.bicep:1480-1486`).
   The production bullet, the tier-and-rights bullet, the Rationale's environment variable count and
   the `Manage` trade-off now state this; the former "a later move to managed identity can revoke
   these" is replaced, since the move ships behind flags. Whether the deploy variables switch the
   flags on in production is not recorded here.
3. **Services attach the broker through `WithMmcaServiceInfrastructure`.** Both AppHosts pass
   `withBroker` to that helper, which calls `WithSelectedBroker(attachBroker)` internally
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs:76`).
   The local-development bullet names the helper, and the AppHost-prose trade-off is restated: the
   note above ADC's Notification registration describes the shared chain
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:118-121`), no longer records an earlier
   "not wired" wording, and names the external HTTP endpoints the note lists but the helper does not
   apply (`ServiceInfrastructureExtensions.cs:28-31`, `:73-84`).
4. Anchors re-verified against current source: `AddMessageBroker`
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:219-224`,
   `AddServiceBusEmulatorBroker` `:260-297` (`WithImage` `:273`), RabbitMQ `WithBroker` `:311-321`,
   emulator `WithBroker` `:340-352`, `ServiceBusEmulatorImageTag` `:149`; `BrokerSelection.cs`
   `IsServiceBusSelected` `:36`, `AddSelectedBroker` `:58`, `WithSelectedBroker` `:82`, RabbitMQ
   branch `:71-72`, overload rationale `:13-19`; `AzureServiceBusTransport.cs` class `:26`, name
   `:48`, `ApplyReceivePolicies(..., applyDelayedRedelivery: true)` `:99`; ADC AppHost service calls
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:136-137`, `:158`, `:196`, `:221` (selection
   `:98`, rationale `:69-97`, pointer `:94-97` did not move); Store AppHost selection
   `MMCA.Store/Source/Hosting/MMCA.Store.AppHost/Program.cs:74`, rationale `:45-73`, service calls
   `:162`, `:187`, `:245-246`; ADC Bicep container apps `MMCA.ADC/infra/main.bicep:2131`, `:2402`,
   `:2556`, `:2704`, broker env pairs `:2257-2258`, `:2497-2498`, `:2653-2654`, `:2809-2810`,
   per-service Key Vault secrets `:2035-2054` (rationale `:2032-2034`), per-app secret entries
   `:2158`, `:2429`, `:2582`, `:2741`, Standard sku `:1432-1435`, Basic rationale `:1423-1424`, rules
   `:1487`, `:1499`, `:1511`, `:1523` (declarations `:1487-1533`, rights `:1491-1495`), `Manage`
   rationale `:1453-1465`, residual risk `:1467-1479`, `listKeys` comment `:253-258` and variables
   `:260-263`; Store Bicep container apps `MMCA.Store/infra/main.bicep:1829`, `:2028`, `:2152`,
   broker env pairs `:1922-1923`, `:2107-2108`, `:2243-2244`, secret names `:1856`, `:2054`, `:2191`,
   Standard sku `:1289-1292`, Basic rationale `:1281-1283`, rules `:1333`, `:1345`, `:1357`
   (declarations `:1333-1367`, rights `:1337-1341`), `Manage` rationale and residual `:1323-1332`,
   `listKeys` comment `:201-205` and variables `:206-208`; the PostgreSQL broker and Pub/Sub absence
   bullet `MMCA.Common/CHANGELOG.md:1066` under `[1.257.0]` (heading `:1049`); ADC
   `MMCA.ADC/.github/workflows/cross-service-tests.yml` jobs `:83` and `:146`, authoritative
   rationale `:120-130` (cron `:32` did not move); ADC `MMCA.ADC/.github/workflows/deploy.yml`
   `freshness` job `:1229`, `cross-service-freshness` step `:1282`, 5-day window `:1295`, required
   jobs `:1297-1299` with same-run mode at `:1300`, `deploy.needs` `:1571`, assert `:1605`
   (break-glass input still `:13`); Store `MMCA.Store/.github/workflows/deploy.yml` `freshness` job
   `:991`, step `:1042`, 5-day window `:1055`, required jobs `:1057-1059` with same-run mode at
   `:1060`, `deploy.needs` `:1318`, assert `:1348`, break-glass input `:32`; Helpdesk
   `AddBrokerMessaging` step `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:156` (pipeline
   `:138`). The anchors inside earlier revisions are left as recorded.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: one `IMessageBus` behind a named
transport selector chosen at the deployment edge, in-process for monoliths, RabbitMQ locally (the
Service Bus emulator by opt-in), Azure Service Bus in production through Bicep, an authoritative
emulator tier gating the deploy, and Helpdesk on `InProcess`. The mechanism under it moved: MassTransit
is removed (`MMCA.Common/CHANGELOG.md:579`, under `[1.316.0]`, heading `:577`;
[ADR-118](118-message-transport-library-policy.md) Amendment 2026-11-23), the transports are framework
code over the vendor SDKs (`MMCA.Common/Directory.Packages.props:164-167`), and both templates now
declare the Service Bus topology.

1. **Native transports.** The Context names ADR-118 instead of the MassTransit pin. The retry bullet
   is rewritten around `BrokerReceivePipeline`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:27`)
   and the pure `BrokerTransportPolicies` functions (`RetryDelay` `:38`, `BuildRedeliveryIntervals`
   `:63`, `:76`); `ApplyReceivePolicies`, `ApplyMessageRetry`, `ApplyBackpressure` and
   `UseMessageRetry` no longer exist, and a transport contributes only its `MaxRedeliveryDelay`
   (`DependencyInjection.Messaging.cs:108`). The emulator bullet describes `ResolveEndpoint`
   (`AzureServiceBusTransport.cs:115-161`) instead of `cfg.Host` and `ConfigureEmulatorHost`, which no
   longer exist.
2. **RabbitMQ redelivers without a plugin.** `EnableDelayedRedelivery` is gone: a redelivery waits in
   a per-interval delay queue whose time to live returns it to the host queue
   (`RabbitMq/RabbitMqBrokerTransport.cs:13-16`). The retry bullet and the two-brokers trade-off no
   longer say the Aspire RabbitMQ container cannot redeliver with a delay.
3. **PostgreSQL is Npgsql-native.** The transport is framework code over three tables
   (`PostgreSql/PostgreSqlBrokerTransport.cs:11-17`) and runs on the shared `NpgsqlDataSource`, the
   startup migration included (`:35-37`), so the rationale that the schema migrator cannot take that
   data source is dropped. The migrator is registered inside the transport (`:82`), not from
   `AddBrokerMessaging`.
4. **The Service Bus topology is declared in Bicep.** Every service app sets
   `MessageBus__ProvisionTopology=false` (ADC `MMCA.ADC/infra/main.bicep:2729`, Store
   `MMCA.Store/infra/main.bicep:2424`, and the other apps), and the seven per-service rules carry
   `Send` + `Listen` without `Manage` (`MMCA.ADC/infra/main.bicep:1842-1847`,
   `MMCA.Store/infra/main.bicep:1706-1709`). ADC's managed identity note grants Data Sender and Data
   Receiver, not Data Owner (`MMCA.ADC/infra/main.bicep:1855-1860`). The tier-and-rights bullet, the
   Rationale's tier-and-rights entry and the `Manage` trade-off are rewritten accordingly; the
   Standard tier still holds (`:1683-1686`, Basic rationale `:1673-1675`).
5. **Emulator fixture.** `ServiceBusEmulatorFixtureBase` runs the framework transport in a host it
   builds through `AddBrokerMessaging` (`ServiceBusEmulatorFixtureBase.cs:72`, `:350-353`); the
   subclass hook is `ConfigureConsumers` (`:304`), and there is no static constructor and no
   `Bus.Factory`. The emulator's one-hour entity quota is handled in the transport
   (`ServiceBusEmulatorSupport.cs:36`), so the "own test process" remark and the dead `:70`
   trade-off citation are dropped.
6. **Pub/Sub alternative and Related.** The rejected Pub/Sub transport is restated without the
   MassTransit premise, and Related names ADR-118 in place of the ADR-016 pin.
7. Anchors re-verified against current source: `MessageBusProviders.cs` `:16`, `:19`, `:28`;
   `MessageBusSettings.cs` `SectionName` `:17`, `Provider` `:26`, `EmulatorAdminEndpoint` `:55`,
   `ProvisionTopology` `:85`, retry defaults `:95`, `:102`, `:108`; `DependencyInjection.Messaging.cs`
   early return `:72-75`, `IMessageBus` `:128`, `IEventBus` `:134`, `AddBrokerTransport` `:189`,
   `ResolveBrokerTransport` `:214` (PostgreSQL branch `:221-223`), `ResolveBrokerConnectionString`
   `:308`; `AzureServiceBusTransport.cs` class `:37`, `Name` `:59`, `MaxRedeliveryDelay` `:62`,
   provisioner `:83-89`; `ServiceBusEmulatorSupport.cs` class `:26`; `PostgreSqlBrokerTransport.cs`
   class `:40`, `Name` `:59`, connection-string throw `:126-132`; `PostgreSqlTransportSettings.cs`
   `:14`, `:21`, `:28`, `:36`; `Extensions.cs` `AddServiceBusEmulatorBroker` `:261`, `WithImage`
   `:274`, `ServiceBusEmulatorImageTag` `:150`, emulator variables `:350-352`;
   `CrossServiceFixtureBase.cs:258-259`; fixture class `:57`, image `:64`, `AdminPlanePort` `:67`,
   budgets `:127`, `:133`, `:136`, `ReceiveQueueName` `:144`, `ComposeAdminConnectionString` `:158`;
   ADC Bicep rules `:1863`, `:1874`, `:1885`, `:1896`, `listKeys` comment `:273-278` and variables
   `:280-283`, `disableLocalAuth` `:1696`; Store Bicep Standard sku `:1541-1544`, Basic rationale
   `:1532-1534`, rules `:1712`, `:1723`, `:1734`, `listKeys` comment `:215-219` and variables
   `:220-222`, `disableLocalAuth` `:1550`; the `[1.257.0]` PostgreSQL bullet
   `MMCA.Common/CHANGELOG.md:1678` (heading `:1661`); Helpdesk `AddBrokerMessaging` step
   `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:146` (pipeline `:138`). The anchors
   inside earlier revisions are left as recorded.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: the named transport selector, the
AppHost and Bicep wiring, the declared topology with `Send` + `Listen` rules, the authoritative
emulator tier and its deploy gate all read as the 2026-12-06 revision records. Later ADC and Store
edits moved most anchors, and one trade-off example is no longer true.

1. **The AppHost drift example is gone.** The note above ADC's Notification registration now says
   the shared chain marks no endpoint external
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs:121`, block `:118-122`), which matches the
   helper (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/ServiceInfrastructureExtensions.cs:28-31`).
   The AppHost-prose trade-off no longer calls it drifted, and names the Bicep note above the
   Engagement and Notification apps' broker variables as the current stale comments: Engagement's
   still says it creates its queue, topics and subscriptions at startup and its rule carries `Manage`
   (`MMCA.ADC/infra/main.bicep:3173-3174`), Notification's that a publish creates a missing topic and
   its rule carries `Manage` (`:3337-3338`), against `ProvisionTopology=false` in the same blocks
   (`:3180`, `:3345`), the topology note (`:1722-1723`) and the `Send` + `Listen` rules
   (`:1890-1899`, `:1901-1910`).
2. **The silent-loss consequence of a missing subscription is sourced to the fixture.** The ADC
   topology note only declares one subscription per consuming host (`:1725-1726`); the drop is stated
   by `ServiceBusEmulatorFixtureBase.cs:336-337`, and the trade-off now says so.
3. Anchors re-verified against current source: ADC AppHost calls
   `Program.cs:137-138`, `:160`, `:197`, `:222` (selection `:98`, rationale `:69-97`, pointer
   `:94-97`); Store AppHost `:74`, `:45-73`, `:162`, `:187`, `:245-246`; ADC Bicep provider pairs
   `:2743-2744`, `:3009-3010`, `:3175-3176`, `:3340-3341` (empty string `:2744`), apps `:2609`,
   `:2909`, `:3072`, `:3234`, secret entries `:2636`, `:2936`, `:3098`, `:3271`, Key Vault secrets
   `:2504-2523` (rationale `:2501-2503`), `ProvisionTopology` `:2748`, `:3014`, `:3180`, `:3345`,
   rules `:1870`, `:1881`, `:1892`, `:1903` (rationale `:1849-1854`), rollback `:1856-1860`, Data
   Sender and Data Receiver `:1862-1867`, `disableLocalAuth` `:1703` (comment `:1694-1698`), sku
   `:1690-1693`, Basic rationale `:1680-1682`, topology from `:1717`, entra pairs `:2292-2294`,
   `:2302-2304`, `:2312-2314`, `:2322-2324`, per-app identities `:2261-2272`, `listKeys` comment
   `:280-285` (the `'unused'` placeholder described at `:285`),
   local-auth-off switch `:286`, variables `:287-290`; Store Bicep provider pairs `:2419-2420`,
   `:2628-2629`, `:2774-2775`, secret entries `:2347`, `:2573`, `:2720`, apps `:2315`, `:2542`,
   `:2676`, entra pairs `:1826-1828`, `:1836-1838`, `:1846-1848`, per-app identities `:1906-1913`;
   ADC `deploy.yml` `freshness` job `:1334`, gate step `:1391`, window `:1404`, required jobs
   `:1406-1408`, same-run `:1409`, assert `:1764`, `deploy.needs` `:1729`; Store `deploy.yml`
   `:1102`, `:1158`, `:1171`, `:1173-1175`, `:1176`, `:1514`, `:1483`, `skip_freshness_gates` `:35`;
   ADC `cross-service-tests.yml` jobs `:98` and `:169`, rationale `:143-153`, cron `:41`, Store
   smoke job `:168`; `MMCA.Common/CHANGELOG.md` `[1.316.0]` bullet `:648` (heading `:646`),
   `[1.257.0]` PostgreSQL bullet `:1747` (heading `:1730`). The anchors inside earlier revisions are
   left as recorded.

## Revision (2026-12-18)
Re-verified against current source. Which broker runs where, the named transport selector, the shared
receive pipeline, the Standard-tier namespaces, the seven `Send` + `Listen` rules, the declared
topology, the Entra flags and Helpdesk on `InProcess` are unchanged. What moved is where the emulator
tier gates in ADC, and three statements are made more exact.

1. **ADC gates the merge, Store a recency check before the deploy.** ADC's cross-service
   workflow also triggers on every pull
   request to `main` (`MMCA.ADC/.github/workflows/cross-service-tests.yml:34-35`, rationale
   `:25-30`), and `cross-service` and `servicebus-emulator-smoke` are required checks since
   2026-12-08 (`MMCA.ADC/CONTRIBUTING.md:89-90`). Store's workflow keeps dispatch and schedule only
   (`MMCA.Store/.github/workflows/cross-service-tests.yml:29-35`), with neither job required
   (`MMCA.Store/CONTRIBUTING.md:89-91`), so a red Store nightly blocks a deploy only once the newest
   run with both jobs green is past the 5-day window
   (`MMCA.Common/.github/actions/freshness-gate/action.yml:159-168`, `:207-225`). The "gated nightly,
   not per commit" trade-off is restated per repo, and the break-glass input is scoped to the deploy
   gate.
2. **The freshness gate takes any run, not only a nightly.** Both jobs must succeed in one and the same
   run, and the gate lists completed runs with no event or branch filter
   (`MMCA.Common/.github/actions/freshness-gate/action.yml:170-186`), so the emulator-tier bullet no
   longer says "nightly run".
3. **More than two variables differ in production.** Every service app also sets
   `MessageBus__ProvisionTopology=false`, which neither AppHost sets, and signs message origins under
   its own key and key id (`adc1`, `store1`, against `local` in the AppHosts). The production bullet
   and the Rationale now list both. The production bullet also names the queue name, and no longer says
   the AppHost runs the production images: it runs the same projects from source.
4. **The emulator-evidence claim is scoped to the consumers.** MMCA.Common's CI runs the transport
   against the emulator in its own `azure-integration` job, which is not a required check
   (`MMCA.Common/.github/workflows/ci.yml:1434-1449`; `MMCA.Common/CHANGELOG.md:784`, under
   `[1.316.0]`).
5. Anchors re-verified against current source: `DependencyInjection.Messaging.cs` early return
   `:75-78`, `IMessageBus` `:139`, `IEventBus` `:153`, pipeline registration `:125-135`, delay cap
   `:116` and `:129`, PostgreSQL branch `:240-243`, `ResolveBrokerConnectionString` `:327` (fallbacks
   `:334-335`); `BrokerReceivePipeline.cs:29`; `MMCA.Common/Directory.Packages.props:172-175`;
   `MMCA.Common/CHANGELOG.md` `[1.316.0]` bullet `:756` (heading `:754`), `[1.257.0]` PostgreSQL
   bullet `:1855` (heading `:1838`); ADC Bicep (`MMCA.ADC/infra/main.bicep`) provider pairs
   `:2808-2809`, `:3078-3079`, `:3248-3249`, `:3417-3418` (empty string `:2809`), apps `:2665`,
   `:2974`, `:3141`, `:3307`, secret entries `:2693`, `:3002`, `:3168`, `:3345`, Key Vault secrets
   `:2528-2547` (rationale `:2525-2527`), entra pairs `:2316-2318`, `:2326-2328`, `:2336-2338`,
   `:2346-2348`, per-app identities `:2285-2296`, `ProvisionTopology` `:2813`, `:3083`, `:3253`,
   `:3422`, sku `:1710-1713`, Basic rationale `:1700-1702`, topology from `:1737` (missing topic
   `:1742-1743`, subscriptions `:1745-1746`), `disableLocalAuth` `:1723` (comment `:1714-1718`),
   rules `:1890`, `:1901`, `:1912`, `:1923` (rationale `:1869-1874`, rollback `:1876-1880`, managed
   identity `:1882-1887`), `listKeys` comment `:286-291`, switch `:292`, variables `:293-296`, stale
   Engagement and Notification notes `:3246-3247` and `:3414-3415`; Store Bicep
   (`MMCA.Store/infra/main.bicep`) provider pairs `:2459-2460`, `:2673-2674`, `:2822-2823`, apps
   `:2354`, `:2586`, `:2723`, secret entries `:2386`, `:2617`, `:2767`, entra pairs `:1827-1829`,
   `:1837-1839`, `:1847-1849`, per-app identities `:1907-1914`, `ProvisionTopology` `:2464`, `:2677`,
   `:2826`, sku `:1542-1545`, Basic rationale `:1533-1535`, topology from `:1569`, `disableLocalAuth`
   `:1551`, rules `:1713`, `:1724`, `:1735` (rationale `:1707-1710`); Helpdesk `AddBrokerMessaging`
   step `MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:149` (pipeline `:141`). The anchors
   inside earlier revisions are left as recorded.

## Related
ADR-003 (the outbox that feeds `IMessageBus`; this ADR picks the transport underneath it),
[ADR-118](118-message-transport-library-policy.md) (the transport library policy: since its
Amendment (2026-11-23) the transports are framework code over the vendor SDKs, with no messaging
library), ADR-008 (module extraction, the reason a broker exists at all), ADR-021 (the
consumer-side inbox that deduplicates broker redeliveries), ADR-006 (database-per-service, the
sibling boundary the broker crosses).
