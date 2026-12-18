# ADR-118: Message Transport Library Policy (Native Transports After the MassTransit Exit)

## Status
Accepted (2026-09-11). Promotes the MassTransit clause inside
[ADR-016](016-lockstep-versioning-masstransit-pin.md) into a decision of its own: ADR-016 owns the
release policy that the pin is enforced under, this record owns the choice of transport library, the
conditions that end it, and the ordered list of what replaces it.
Amended (2026-09-19): the pinned-entry count is restated workspace-wide (five entries, three in
MMCA.Common plus one each in MMCA.ADC and MMCA.Store) and the build gate's reach is scoped to
MMCA.Common; the `using MassTransit` surface is recounted from source as nine files; ADC's nightly
Service Bus emulator smoke is restated as authoritative rather than advisory; the external v9 and
support-horizon dates gain the hedge ADR-016 already carries; and the unreconciled overlap with
ADR-016's still-live **Transport exit options** section is recorded under **Related**. The pin, the
decision and the replacement order are unchanged. Revised 2026-10-07: anchors refreshed after the
v1.233.0 release. Revised 2026-10-21: the circuit-breaker description now matches source (it wraps
the `IMessageBus` publish, which is the broker hop only in broker mode), and anchors are refreshed.
Revised 2026-10-24: `MassTransit.AmazonSQS` 8.5.11 joins the pinned set for the SQS adapter transport, the pin and its gate unchanged ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)); the trial point and the surface inventory are corrected in place. See Revision (2026-10-24) at the end.
Revised 2026-10-25: `MassTransit.SqlTransport.PostgreSQL` 8.5.11 (Apache-2.0) joins the pinned set for the built-in PostgreSQL transport and reaches every consumer of MMCA.Common.Infrastructure with Dapper; Decision 1 now records that the build gate covers three of MMCA.Common's five MassTransit entries. See Revision (2026-10-25) at the end.
Revised 2026-10-26: every MassTransit entry is at the 8.5.12 v8 patch, the build gate now covers all five MMCA.Common entries, MMCA.Common's `using MassTransit` surface is recounted as fifteen files and the swap surface is restated to include the consumer service hosts' MassTransit-typed consumer registration, and the `Azure.Messaging.ServiceBus` pin is restated as also serving the Azure transport; anchors refreshed.
Revised 2026-10-28: anchors refreshed after later MMCA.Common releases moved the CHANGELOG entries and an ADC Engagement host edit moved its consumer registration.
Revised 2026-11-23: the consumer-registration surface is restated (four hosts now pass a per-host `{Module}BrokerConsumers.Register` method group, each file naming MassTransit, and only ADC Identity keeps an inline lambda), the .NET 11 exit trigger records that ADC already runs `net11.0` on the v8 pin, and anchors are refreshed.
Amended (2026-11-23, exit executed): the third exit trigger (the close of the v8 maintenance window at the
end of 2026) is acted on, and the replacement order in Decision 4 is reversed: the framework replaces
MassTransit with its own transports over the broker SDKs rather than adopting Wolverine. All four
transports are kept and the cutover is a single release. Decisions 1, 4 and 6 are superseded; Decisions
2, 3 and 5 stand. See **Amendment (2026-11-23): native transports** at the end.
Revised 2026-12-06: the title, Context, Decision, Rationale, Trade-offs and Related now describe the native transports that replaced MassTransit in MMCA.Common 1.316.0 (no MassTransit entry in any repo, a build-gated ban that all four repos run, and `IBrokerConsumerBuilder` registration in every consumer host), Decisions 1, 4 and 6 are marked superseded in place, Decision 2 now bars any messaging library's outbox or inbox feature rather than MassTransit's outbox alone, Decision 3 records the acted-on trigger, and anchors are refreshed.
Revised 2026-12-08: anchors refreshed after later MMCA.Common releases (the props, CHANGELOG and ADC workflow lines moved and the `OutboxProcessor` delivery code moved into `OutboxProcessor.Dispatch.cs`).
Revised 2026-12-18: Decision 6 states the Service Bus emulator deploy gate as a recency gate, with a pull-request run of both broker jobs ahead of it; `RabbitMQ.Client` is at 7.3.1, Context names the publisher-only hosts and points at [ADR-150](150-authenticated-origin-on-background-hops.md) for origin authentication on the transport-neutral path, Related records ADR-016's exit-options section as closed, and anchors are refreshed.

## Context
The publish and consume leg is framework code: MMCA.Common references no message-broker library,
and its broker transports are written over the vendor SDKs. The props file says so and names the
gate (`MMCA.Common/Directory.Packages.props:172-175`). The SDKs it pins are `RabbitMQ.Client` 7.3.1
for the built-in RabbitMQ transport (`:437`), `Npgsql` for the built-in PostgreSQL transport
(`:435`; the two share the comment at `:428-434`), `Azure.Messaging.ServiceBus` 7.21.0 for the
`MMCA.Common.Azure` Service Bus transport and its emulator test tier (`:181`, the comment at
`:176-180`), and `AWSSDK.SQS` (the receive half, `:215`, the comment at `:212-214`) with
`AWSSDK.SimpleNotificationService` (the publish half, `:211`, the comment at `:208-210`) for the
`MMCA.Common.Aws` SQS/SNS transport. Neither consumer pins a MassTransit package, and each
props file says so (`MMCA.ADC/Directory.Packages.props:111-114`,
`MMCA.Store/Directory.Packages.props:113-115`).

The record began as a pin on MassTransit v8. v9 was announced in April 2025 and shipped in January
2026 as a commercial, source-available product with a runtime licence key (those two dates are the
vendor's own public record, not something this repository can assert). A v9 bus fails its startup
licence check and every broker-enabled service host crashes, which a compile does not show because
only a started bus runs the check, and a blanket package update once bumped the version to 9.1.2 and
reintroduced the crash. The **Amendment (2026-11-23): native transports** below ended the pin by
removing the library, in MMCA.Common 1.316.0 (`MMCA.Common/CHANGELOG.md:754`; the dependency entry
at `:774`). The build gate is now a ban rather than a ceiling: `MassTransit_MustNotBeReferenced`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs:13`)
calls `ArchitectureRules.NoPackageVersionWithPrefix("MassTransit")` (`:14-18`) over the repo's
`Directory.Packages.props`, and the base's doc comment invites consumers to subclass it as-is
(`:8`). All four repos do: MMCA.Common
(`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DependencyVersionTests.cs:10`,
which adds tests of its own), MMCA.ADC
(`MMCA.ADC/Tests/Architecture/MMCA.ADC.Architecture.Tests/Layering/DependencyVersionTests.cs:10`),
MMCA.Store
(`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Layering/DependencyVersionTests.cs:10`)
and MMCA.Helpdesk
(`MMCA.Helpdesk/Tests/Architecture/MMCA.Helpdesk.Architecture.Tests/Governance/DependencyVersionTests.cs:9`).
Dependabot does not move NuGet pins in either consumer: each `dependabot.yml` comment says NuGet is
deliberately not managed there (`MMCA.ADC/.github/dependabot.yml:1-4`,
`MMCA.Store/.github/dependabot.yml:6-8`).

What made leaving cheap is that the durable parts of the messaging design were never the library's,
so the question this record answers is narrower than the usual framework-lock-in story:

- **The outbox is ours.** `OutboxMessage`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`) is a
  plain EF entity holding the serialized `Payload` (`:51`) keyed by `EventType` (`:48`), with the
  claim lease (`LockedUntil` `:68`, `LockToken` `:75`), the retry counter (`:60`), the propagated
  `TraceId` / `SpanId` (`:104`, `:107`) and the optional `OrderingKey` (`:128`). None of those
  columns is a broker concept ([ADR-003](003-outbox-dual-dispatch.md)).
- **The inbox is ours.** `IInboxStore` (`.../Persistence/Inbox/IInboxStore.cs:18`, keyed per handler
  as its doc comment says at `:4-6`), `InboxMessage` (one row per `MessageId` and `Consumer`,
  `.../Persistence/Inbox/InboxMessage.cs:20`, `:35`) and `EfInboxStore`
  (`.../Persistence/Inbox/EfInboxStore.cs:33`, reading the `(MessageId, Consumer)` index, `:48`)
  dedup redeliveries in the consumer's own database:
  one `GetProcessedConsumersAsync` read per message (`IInboxStore.cs:28`), then a per-handler
  `RecordAsync` (`:41`), and a handler built on `ScopedIntegrationEventHandlerBase` usually commits
  its own row with its own writes (the contract at `:10-15`)
  ([ADR-021](021-consumer-inbox-idempotency.md)). A broker supplies the redelivery; nothing else here
  is the broker's.
- **The publish and consume leg is the only part a transport owns.** `OutboxProcessor` resolves
  `IMessageBus` from the per-row scope in `DeliverAsync`
  (`.../Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs:189`, `:193`) and publishes every
  integration event through it (`PublishAsync` at `:202`), and only that `IMessageBus` publish is
  wrapped in the circuit breaker (`:200-204`, the comment saying so at `:195-199`; the domain-event
  branch at `:206-210` is not). In broker mode that publish is the broker hop; on a monolith the
  default `InProcessMessageBus` runs the integration-event handlers inside the same breaker (the
  field doc in `OutboxProcessor.cs` at `:111-125`, that sentence at `:113-115`, the field at `:126`)
  ([ADR-087](087-broker-poison-message-handling.md)).

The abstractions between application code and the transports are this workspace's own types:
`IMessageBus` (`MMCA.Common/Source/Core/MMCA.Common.Application/Messaging/IMessageBus.cs:30`) and
`IEventBus` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs:13`).
`BrokerMessageBus` implements the first over a framework `IBrokerPublisher` and `BrokerTopology`
(its primary constructor at `.../Infrastructure/Messaging/BrokerMessageBus.cs:46-51`,
`: IMessageBus` at `:51`), opening its publish span on `BrokerWire.ActivitySource` (`:76`), the
`MMCA.Common.Messaging` source (`.../Messaging/BrokerWire.cs:19`, `:25`). `BrokerEventBus`
implements the second (`.../Infrastructure/Messaging/BrokerEventBus.cs:31`, `: IEventBus` at `:35`):
in broker mode its whole job is to write the outbox row and signal the processor (the doc comment at
`:14-18`). Each broker is one `IBrokerTransport`
(`.../Infrastructure/Messaging/Transports/IBrokerTransport.cs:23`): RabbitMQ and PostgreSQL are built
in (`Messaging/Transports/RabbitMq/`, `Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:40`),
Azure Service Bus and Amazon SQS are adapter transports
(`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:37`,
`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:40`;
[ADR-134](134-cloud-neutral-core-vendor-adapters.md)). Transports move bytes only: every delivery
goes through the one `BrokerReceivePipeline`
(`.../Infrastructure/Messaging/Consumers/BrokerReceivePipeline.cs:29`), which owns trace restore,
in-process retry, second-level redelivery and the dead-letter decision (its doc comment at `:14-28`).
Authenticating a message's origin sits on that same transport-neutral path, in the bus
(`BrokerMessageBus.cs:93-96`) and the pipeline (`BrokerReceivePipeline.cs:125-131`), so no transport
implements it and a new one inherits it
([ADR-150](150-authenticated-origin-on-background-hops.md) owns that design).
No file under `MMCA.Common/Source` carries `using MassTransit`; the name survives only in the ban
rules and their comments (the build targets, `DependencyVersionTestsBase`,
`MicroserviceExtractionTestsBase`, the cloud-vendor and transport architecture rules, and one
`PublicAPI.Shipped.txt` line for the ban test).

Consumer registration is a framework type too. `AddBrokerMessaging` takes an
`Action<IBrokerConsumerBuilder>?`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:66-68`), and
`IBrokerConsumerBuilder` (`.../Infrastructure/Messaging/Broker/IBrokerConsumerBuilder.cs:16`) offers
`RegisterIntegrationEventConsumer<TEvent>` (`:26`) and `RegisterUpcastedIntegrationEventConsumer<TEvent>`
(`:40`). Every service host that consumes events passes a method group to a per-host
`{Module}BrokerConsumers.Register(IBrokerConsumerBuilder)`: Store Sales
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:154`, `SalesBrokerConsumers.cs:20`),
Store Catalog (`MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:112`,
`CatalogBrokerConsumers.cs:21`), ADC Engagement
(`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:231`,
`EngagementBrokerConsumers.cs:24`), ADC Conference
(`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:368`,
`ConferenceBrokerConsumers.cs:20`) and ADC Identity
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:292`,
`IdentityBrokerConsumers.cs:20`). The publisher-only hosts call `AddBrokerMessaging` with no callback:
ADC Notification (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs:121`) and Store
Identity (`MMCA.Store/Source/Services/MMCA.Store.Identity.Service/Program.cs:126`). Helpdesk's web host
(`MMCA.Helpdesk/Source/Hosts/MMCA.Helpdesk.Web/Program.cs:149`) passes none either: that in-process
monolith handles its own event, and the call registers nothing until a provider is configured
(`DependencyInjection.Messaging.cs:75-78`). None of those files, and neither consumer emulator fixture
(`MMCA.ADC/Tests/Integration/MMCA.ADC.ServiceBusEmulator.IntegrationTests/Infrastructure/ServiceBusEmulatorFixture.cs`,
`MMCA.Store/Tests/Integration/MMCA.Store.ServiceBusEmulator.IntegrationTests/Infrastructure/ServiceBusEmulatorFixture.cs`),
names MassTransit. Domain, Application and Shared hold the interfaces alone, and that is
build-gated: `MicroserviceExtractionTestsBase`
(`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Layering/MicroserviceExtractionTestsBase.cs:9`)
bans the broker SDKs, MassTransit, gRPC and Protobuf from those three layers
(`.../Rules/Layering/ArchitectureRules.Transport.cs:14-23`, the layers at `:28`); other layers are
not checked, and Infrastructure, the vendor adapters, `*.Service` and `*.Contracts` are the edges a
transport is meant to live at (`:8-9`).

The comparison landscape is also public rather than internal: the August 2025 Visual Studio Magazine
article "Messaging Made Simple: Choosing the Right Framework for .NET" surveys the same shift, and
the two candidates Decision 4 weighed are the ones that survived this workspace's constraints. That
article, the v9 release dates above and the v8 support horizon below are all external statements
cited as published: none of them is verifiable from this repository, which is the same hedge
[ADR-016](016-lockstep-versioning-masstransit-pin.md) applies to the support horizon.

## Decision
**Run the publish and consume leg as framework code over the vendor SDKs behind `IMessageBus`, and
keep the outbox and inbox custom, because that is what made leaving MassTransit a transport change
rather than a rewrite. The v8 pin this record began with is ended (Amendment (2026-11-23)); the
numbered decisions below record which parts still govern.**

1. **Superseded: the v8 pin is now a ban.** The pin on MassTransit v8 and its major-version ceiling
   ended with the library (Amendment (2026-11-23)). What replaces them is a ban: no repo may declare
   a `MassTransit*` PackageVersion
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Governance/DependencyVersionTestsBase.cs:13-18`),
   and all four repos subclass the base (see Context). Patch and minor updates of the vendor SDKs
   the transports run on are ordinary dependency work in MMCA.Common, shipped in a framework
   release that the consumers take through
   [ADR-016](016-lockstep-versioning-masstransit-pin.md)'s lockstep sweep.

2. **No durable messaging mechanism may move into a library.** The outbox, the inbox, the claim
   lease, the retry and dead-letter policy, the ordering key and the trace propagation columns stay
   framework code on framework tables. No messaging library's transactional-outbox or inbox feature
   is adopted, and adopting one later would be a reversal of this clause, not a refactor.

3. **The exit triggers were named, and the third was acted on.** Any one of these was to open the
   replacement work, and none of them was a version number on its own:
   - a security advisory against MassTransit v8 with no patched v8 release;
   - a .NET major version (11 and onward) that v8 does not support;
   - the close of the v8 maintenance window (community support for the v8 line is stated to end at
     the end of 2026).

   The third opened the work and the Amendment (2026-11-23) executed it. With the library gone, the
   triggers gate nothing; they stand as the record of why the exit was dated rather than reactive.

4. **Superseded: the replacement order.** The order recorded here put Wolverine (Apache 2.0) first
   and a raw-SDK adapter second. The Amendment reversed it: the transports are framework code over
   `RabbitMQ.Client`, `Npgsql`, `Azure.Messaging.ServiceBus`, `AWSSDK.SQS` and
   `AWSSDK.SimpleNotificationService` (see Context), and
   Wolverine is not adopted. Neither the handlers, the modules nor the contracts changed; the consumer
   hosts' registration moved to `IBrokerConsumerBuilder`.

5. **Two options are rejected outright, and recorded so they are not re-proposed.**
   - **MassTransit v9.** Commercial with a runtime licence key. Buying it retires the gate rather
     than answering it, at a recurring cost, and leaves the transport decision where it is today.
   - **MediatR.** Not used anywhere in this workspace (the CQRS pipeline is the framework's own
     `ICommandHandler` / `IQueryHandler` chain, [ADR-014](014-cqrs-decorator-pipeline.md)), and
     commercial since 2025 for the same reason. It is named here only because it is the library most
     often suggested in the same breath, and it would be a new dependency rather than a replacement.

6. **Superseded: a trial beside the incumbent.** The cutover was a single release, not a trial run
   beside MassTransit. The extension point and the proving ground remain. A transport is one more
   `IBrokerTransport` registered by name through `AddBrokerTransport`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:208`) and
   resolved by `ResolveBrokerTransport` (`:233`, the built-in RabbitMQ and PostgreSQL arms at
   `:235-243`), so a new transport is exercised by configuration without removing anything. ADC's
   nightly Service Bus emulator smoke is authoritative rather than advisory: it has carried no
   `continue-on-error` since 2026-08-31 (TD-17)
   (`MMCA.ADC/.github/workflows/cross-service-tests.yml:169`, the gating rationale at `:143-153`). Two
   checks use it. The workflow runs on every pull request to `main` (`:33-35`), and its header records
   `cross-service` and `servicebus-emulator-smoke` as required checks (`:25-30`), so a change in ADC
   that regresses Service Bus topology or the AMQP round-trip is stopped at merge. The
   `cross-service-freshness` gate in `deploy.yml` is a recency gate: it passes on the newest completed
   run in which both jobs succeeded (`MMCA.ADC/.github/workflows/deploy.yml:1391`, `:1406-1409`). It
   fails when that run is six or more whole days old (`window-days: '5'` at `:1404`, the floored age in
   `MMCA.Common/.github/actions/freshness-gate/action.yml:158-168`), or when none of the newest 25
   completed runs proves both jobs (`max-runs` at `:1410`; `action.yml:228-236`).

## Rationale
- **The ban is enforceable, so it is honest.** A comment beside a version number is a hope; a
  fitness function that parses `Directory.Packages.props` is a gate. The pin was build-gated for
  that reason after a blanket update reintroduced the v9 crash once, and the ban keeps the same
  posture now that the library is gone, as the layer rules do
  ([ADR-015](015-architecture-fitness-functions.md)).
- **Custom durable machinery is what made the transport replaceable.** A library that owned the
  outbox would own the lease semantics, the ordering guarantee, the dead-letter retention window and
  the replay API, and every one of those would have had to be re-earned against a new library's
  model. Owning them meant the exit was a publish-and-consume change inside MMCA.Common plus a
  registration-signature change in each consumer service host, shipped in one release.
- **Raw SDKs over Wolverine** is the Amendment's reasoning: Wolverine re-buys the same
  single-maintainer risk, most of its value would be switched off by decision 2, and the brokers now
  do delayed redelivery and dead-lettering natively.
- **Rejecting v9 is a licence decision, not a quality one.** The v9 line is a reasonable product; a
  per-deployment runtime key across seven service hosts plus every test tier is the cost that does
  not fit.

## Trade-offs
- **The framework owns the transport code it used to borrow.** Topology provisioning, dispatch,
  retry, second-level redelivery and fault reporting are MMCA.Common code across four transports
  (`BrokerReceivePipeline`, the `Messaging/Transports/` folders and the two adapter packages), so a
  broker behavior change or an SDK defect is the framework's to track rather than a library's.
- **A vendor SDK advisory is answered here.** There is no library layer above the SDKs to wait on,
  so an advisory against `RabbitMQ.Client`, `Npgsql`, `Azure.Messaging.ServiceBus`, `AWSSDK.SQS` or
  `AWSSDK.SimpleNotificationService` is a framework release under ADR-016's lockstep sweep.
- **A transport change is mostly a Common change.** No consumer handler, module or contract
  changes, because the transport sits behind `IMessageBus` and the ban in
  `MicroserviceExtractionTestsBase` keeps the broker SDKs out of consumer Domain, Application and
  Shared layers. The consumer hosts register through `IBrokerConsumerBuilder`, a framework type, so
  they change only when that registration signature does, swept under
  [ADR-016](016-lockstep-versioning-masstransit-pin.md)'s lockstep policy.
- **The PostgreSQL transport is core, so it ships to every consumer.** `PostgreSqlBrokerTransport`
  ships in MMCA.Common.Infrastructure because any PostgreSQL is the broker
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:16`,
  `:40`), and it is written on Npgsql; Dapper, which arrived with the MassTransit SQL transport, left
  with it (`MMCA.Common/CHANGELOG.md:774`).
- **The emulator test tier is coupled to the Service Bus SDK.** `ServiceBusEmulatorFixtureBase`
  shares the `Azure.Messaging.ServiceBus` 7.21.0 pin with the `MMCA.Common.Azure` Service Bus
  transport (`MMCA.Common/Directory.Packages.props:176-181`), so a bump of that SDK re-checks both.

## Revision (2026-10-01)
No decision, trigger, replacement order or rationale changed. Facts restated from source: all five
pinned MassTransit entries are at the v8 patch 8.5.11 (`MMCA.Common/Directory.Packages.props:128-130`,
`MMCA.ADC/Directory.Packages.props:65`, `MMCA.Store/Directory.Packages.props:93`), an ordinary v8
patch update under decision 1, and `Azure.Messaging.ServiceBus` is at 7.21.0
(`MMCA.Common/Directory.Packages.props:135`). Both consumer `dependabot.yml` files also manage a
docker ecosystem (`MMCA.ADC/.github/dependabot.yml:28`, `MMCA.Store/.github/dependabot.yml:32`);
NuGet is still excluded. The transport fitness rule checks Domain, Application and Shared only
(`ArchitectureRules.Transport.cs:21`), not every layer outside API and Infrastructure. ADR-016's
**Related** section now links back to this record without ceding the exit-options list. The broker
transport configuration moved to `DependencyInjection.Messaging.cs` (`:258`), which is also the ninth
`using MassTransit` file in place of `DependencyInjection.cs`; the count of nine is unchanged. The
`OutboxProcessor`, `BrokerMessageBus` and ADC workflow citations are re-anchored.

## Revision (2026-10-06)
No decision, trigger, replacement order or rationale changed, and no fact changed: every corrected
item is a moved line. The 2026-10-01 anchors above now sit at: the three Common MassTransit entries
`MMCA.Common/Directory.Packages.props:124-126` (still 8.5.11), `Azure.Messaging.ServiceBus` 7.21.0 at
`:131`, and `ConfigureBrokerTransport` at `DependencyInjection.Messaging.cs:264`. Anchors in Context
and Decision were re-verified against current source (the `OutboxMessage` columns, the
`OutboxProcessor` publish leg and breaker, the transport switch arms, and ADC `deploy.yml`'s
`required-jobs`).

## Revision (2026-10-07)
Re-verified against current source. No decision, trigger, replacement order or rationale changed,
and no fact changed: all five MassTransit entries are still at 8.5.11 and the Service Bus emulator
smoke is still authoritative and deploy-gated. Four groups of anchors in Context and Decision moved
after the 2026-10-06 revision and are re-pointed in place.

1. Anchors re-verified against current source: the Store `MassTransit.Azure.ServiceBus.Core` entry
   `MMCA.Store/Directory.Packages.props:89` (still 8.5.11; the ADC entry stays at
   `MMCA.ADC/Directory.Packages.props:65`); the `OutboxProcessor` publish leg inside `DeliverAsync`,
   with `IMessageBus` resolved at `OutboxProcessor.cs:680`, the breaker call at `:685-689`,
   `PublishAsync` at `:687` and the only-the-broker-hop comment at `:682-684`; the ADC
   `servicebus-emulator-smoke` job at `MMCA.ADC/.github/workflows/cross-service-tests.yml:142` with
   its AUTHORITATIVE SINCE 2026-08-31 (TD-17) rationale at `:116-126` (`continue-on-error` appears
   there only in comments, never as a key); and the `cross-service-freshness` gate's `required-jobs`
   at `MMCA.ADC/.github/workflows/deploy.yml:885-887` (`required-jobs-mode: same-run` at `:888`).
   The Store anchor inside the 2026-10-01 revision is left as written.

## Revision (2026-10-21)
Re-verified against current source. No decision, trigger, replacement order or rationale changed:
all five MassTransit entries are still at 8.5.11, the build gate's ceiling is still major 9, and
the Service Bus emulator smoke is still authoritative and deploy-gated. One description in Context
moved with the code. Three of the four anchor groups the 2026-10-07 revision re-pointed have moved
again (the Store entry, the `OutboxProcessor` publish leg and the `deploy.yml` gate); the ADC
`servicebus-emulator-smoke` job is still at `cross-service-tests.yml:142` with its TD-17 rationale
at `:116-126`. That revision is left as written.

1. The publish-leg bullet in Context no longer says only the broker hop is wrapped. The breaker in
   `OutboxProcessor.DeliverAsync` wraps the `IMessageBus` publish
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:781-785`),
   and its comment (`:776-780`) and field doc (`:102-105`) state that with broker messaging this is
   the broker hop, while on a monolith the default `InProcessMessageBus` runs the integration-event
   handlers inside the same breaker, so failing handlers can open it too.
2. Anchors re-verified against current source: the Store `MassTransit.Azure.ServiceBus.Core` entry
   `MMCA.Store/Directory.Packages.props:92` (still 8.5.11; ADC still at
   `MMCA.ADC/Directory.Packages.props:65`); `MassTransit_MustNotExceed_MajorVersion8` at
   `DependencyVersionTestsBase.cs:26` with `exclusiveMajorCeiling: 9` at `:32`; `IMessageBus`
   resolved at `OutboxProcessor.cs:774`, `PublishAsync` at `:783`; and the
   `cross-service-freshness` gate's `required-jobs` at `MMCA.ADC/.github/workflows/deploy.yml:900-902`
   (`required-jobs-mode: same-run` at `:903`). The `MicroserviceExtractionTestsBase` citation in
   Context now names the class declaration (`MicroserviceExtractionTestsBase.cs:8`) rather than the
   `CoreLayers_ShouldNotDependOn_Transport` test at `:13`; neither line moved.

## Revision (2026-10-24)
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) moves the vendor transports into adapter
packages. The library choice, the v8 pin, the exit triggers and the replacement order are unchanged.

1. **`MassTransit.AmazonSQS` stays on the v8 pin.** It is pinned at 8.5.11, documented as the same
   version as every MassTransit entry above it
   (`MMCA.Common/Directory.Packages.props:129`-`:130`), beside `MassTransit`, `MassTransit.RabbitMQ`
   and `MassTransit.Azure.ServiceBus.Core` at 8.5.11 (`:125`-`:127`). MMCA.Common therefore carries
   four MassTransit entries; the five-entry workspace count in the 2026-09-19 amendment is left as
   recorded. Only `MMCA.Common.Aws` consumes the new entry, through `AmazonSqsTransport`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Messaging/AmazonSqsTransport.cs:37`).
2. **The vendor transports left the core.** The Azure Service Bus transport and its emulator helper
   are in `MMCA.Common.Azure`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/Messaging/AzureServiceBusTransport.cs:16`,
   `Messaging/ServiceBusEmulatorSupport.cs:32`), and the build gate refuses a vendor MassTransit
   transport in any core project
   (`MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:108-111`, `:126`).
3. **Corrected in place:** Decision item 6, which placed the trial point in a `MessageBusProvider`
   switch inside `ConfigureBrokerTransport` (neither exists now; a trial is one more registered
   `IBrokerTransport`), and the Context surface inventory, which listed
   `Messaging/ServiceBusEmulatorSupport.cs` in Infrastructure and the fixture under
   `MMCA.Common.Testing`.

## Revision (2026-10-25)
The library choice, the v8 pin, the exit triggers and the replacement order are unchanged.

1. **`MassTransit.SqlTransport.PostgreSQL` joins the v8 pin.** It is pinned at 8.5.11
   (`MMCA.Common/Directory.Packages.props:136`) under a comment tying it to the same v8 line and
   version as every MassTransit entry and noting that it brings Dapper (`:134-135`); its license is
   Apache-2.0 (`MMCA.Common/CHANGELOG.md:24`). It backs the built-in `PostgreSqlBrokerTransport`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSqlBrokerTransport.cs:40`),
   selected by `MessageBus:Provider=PostgreSql` ([ADR-066](066-broker-transport-selection.md)).
   Because that transport is core, every consumer of MMCA.Common.Infrastructure now restores it and
   Dapper (`MMCA.Common/CHANGELOG.md:24`), recorded as a new Trade-offs bullet.
2. **The build gate does not cover it.** `MassTransitPackageIds` still lists `MassTransit`,
   `MassTransit.RabbitMQ` and `MassTransit.Azure.ServiceBus.Core` only
   (`DependencyVersionTestsBase.cs:20-22`), with no override in Common's subclass
   (`DependencyVersionTests.cs:9`), so neither `MassTransit.SqlTransport.PostgreSQL` nor the
   `MassTransit.AmazonSQS` entry the 2026-10-24 revision added is checked against the major-9 ceiling
   (`DependencyVersionTestsBase.cs:32`). Decision 1 now says so; the 2026-10-24 revision's "the pin
   and its gate unchanged" describes the gate's list, not its reach over the new entry.
3. **Corrected in place:** Decision 1 (three packages, now five MMCA.Common entries with three gated)
   and Decision 6's `DependencyInjection.Messaging.cs` anchors (`:148`, `:177`, `:179-181`, now `:159`,
   `:188`, `:188-197`). The three-entry and five-entry counts in Context and their props anchors are
   left as recorded, Decision 1 carrying the current figures, and the `using MassTransit` file count
   in Context was not recounted in this pass.

## Revision (2026-10-26)
Re-verified against current source. The library choice, the v8 pin, the major-9 ceiling, the exit
triggers and the replacement order are unchanged. What moved: every MassTransit entry took the
8.5.12 v8 patch, the build gate's list now covers all five MMCA.Common entries, and the
`using MassTransit` surface is recounted, with the swap surface restated to reach the consumer
service hosts. The earlier revisions are left as written.

1. **All seven MassTransit entries are at 8.5.12**, an ordinary v8 patch update under decision 1:
   MMCA.Common's five (`MMCA.Common/Directory.Packages.props:125-127`, `:130`, `:136`) and the two
   consumer `MassTransit.Azure.ServiceBus.Core` entries (`MMCA.ADC/Directory.Packages.props:73`,
   `MMCA.Store/Directory.Packages.props:97`). Context now states the five MMCA.Common entries and
   the seven-entry workspace count in place of the three-package and five-entry wording.
2. **The build gate covers every MMCA.Common MassTransit entry.** `MassTransitPackageIds` now names
   `MassTransit.AmazonSQS` and `MassTransit.SqlTransport.PostgreSQL` beside the original three
   (`DependencyVersionTestsBase.cs:18-25`, the two at `:23-24`; recorded in
   `MMCA.Common/CHANGELOG.md:65`, release 1.258.0), and Common's subclass still inherits the list
   (`DependencyVersionTests.cs:9`). Decision 1 and Context now say the gate covers all five; the
   2026-10-25 revision's "three gated" describes the list as it was.
3. **The `using MassTransit` surface is fifteen files, not nine**: eleven in
   `MMCA.Common.Infrastructure` (the four `Messaging/Transports/` files `IBrokerTransport.cs`,
   `BrokerTransportPolicies.cs`, `RabbitMqBrokerTransport.cs` and `PostgreSqlBrokerTransport.cs`
   among them), `AzureServiceBusTransport.cs` and `ServiceBusEmulatorSupport.cs` in
   `MMCA.Common.Azure`, `AmazonSqsTransport.cs` in `MMCA.Common.Aws`, and the
   `ServiceBusEmulatorFixtureBase` fixture. That count is MMCA.Common's own. Context and Rationale
   are corrected in place.
4. **The swap surface reaches the consumer service hosts.** `AddBrokerMessaging` takes an
   `Action<IBusRegistrationConfigurator>` (`DependencyInjection.Messaging.cs:48-50`) and
   `RegisterIntegrationEventConsumer` an `Action<IEndpointRegistrationConfigurator>`
   (`IntegrationEventConsumerExtensions.cs:60-62`); the consumer hosts pass such lambdas
   (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:269-283`,
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:279-301`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:303-307`), ADC's Conference host
   references MassTransit directly (`ConferenceBrokerConsumers.cs:1`, `:32-37`, wired at
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:432`), and both consumer emulator
   fixtures carry `using MassTransit` (`ServiceBusEmulatorFixture.cs:1` in each). Context, Decision 4,
   Rationale and the adapter-spike Trade-offs bullet no longer say a swap is Common-only or leaves
   consumers untouched; the `MicroserviceExtractionTestsBase` ban covers Domain, Application and
   Shared only.
5. **`Azure.Messaging.ServiceBus` 7.21.0 also serves the `MMCA.Common.Azure` Service Bus transport**,
   not only the emulator test tier (`MMCA.Common/Directory.Packages.props:137-141`). Decision 4 and
   the emulator Trade-offs bullet now say so.
6. Anchors re-verified against current source: `MassTransit_MustNotExceed_MajorVersion8` at
   `DependencyVersionTestsBase.cs:28` with `exclusiveMajorCeiling: 9` at `:34`; the props pin comment
   at `MMCA.Common/Directory.Packages.props:120-124`; `IMessageBus` resolved at
   `OutboxProcessor.cs:776`, the breaker at `:783-787`, `PublishAsync` at `:785`, the comment at
   `:778-782` and the field doc at `:103-110`; the `cross-service-freshness` gate's `required-jobs`
   at `MMCA.ADC/.github/workflows/deploy.yml:901-903` (`required-jobs-mode: same-run` at `:904`);
   and the PostgreSQL transport entry in the Trade-offs bullet at `MMCA.Common/CHANGELOG.md:86`
   (release 1.257.0). The `MMCA.Common.LayerEnforcement.targets` and `CHANGELOG.md:24` anchors
   inside the 2026-10-24 and 2026-10-25 revisions are left as written; the vendor-transport refusal
   now sits in target `EnforceCloudVendorBoundary` (`:130`, conditions at `:144-145`, error at
   `:151`).

## Revision (2026-10-28)
Re-verified against current source. The library choice, the v8 pin, the major-9 ceiling, the exit
triggers, the replacement order and every fact are unchanged: all five MMCA.Common MassTransit
entries are still at 8.5.12 (`MMCA.Common/Directory.Packages.props:125-127`, `:130`, `:136`) under
the pin comment at `:120-124`, and the ADC Engagement host still passes a MassTransit-typed
consumer-registration lambda. Only anchors moved. The anchors inside the 2026-10-26 and earlier
revisions are left as written.

1. Anchors re-verified against current source: the ADC Engagement host's `AddBrokerMessaging`
   lambda at `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:304-310` (its four
   `RegisterIntegrationEventConsumer` calls at `:306-309`), re-pointed in Context; the PostgreSQL
   transport entry ("every consumer of MMCA.Common.Infrastructure now restores this package and
   Dapper") at `MMCA.Common/CHANGELOG.md:129`, release 1.257.0, re-pointed in the Trade-offs bullet
   (the companion `MMCA.Common/Directory.Packages.props:134-135` still holds); and the
   `MassTransitPackageIds` widening the 2026-10-26 revision cites at `CHANGELOG.md:65` now at
   `MMCA.Common/CHANGELOG.md:108`, still under release 1.258.0.

## Revision (2026-11-23)
Re-verified against current source. The library choice, the v8 pin, the major-9 ceiling, the exit
triggers and the replacement order are unchanged: all seven MassTransit entries are still at 8.5.12,
`MassTransitPackageIds` still names all five MMCA.Common entries
(`DependencyVersionTestsBase.cs:18-25`), and the Service Bus emulator smoke is still authoritative
and deploy-gated. What moved: the consumer hosts' registration shape, a fact under the .NET 11
trigger, and most anchors. The anchors inside the 2026-10-28 and earlier revisions are left as
written; that revision's "the ADC Engagement host still passes a MassTransit-typed
consumer-registration lambda" no longer holds.

1. **Consumer hosts register through per-host `{Module}BrokerConsumers` classes.** Store Sales,
   Store Catalog, ADC Engagement and ADC Conference pass a method group to
   `AddBrokerMessaging` (`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:139`,
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:110`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:222`,
   `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:359`), each a
   `Register(IBusRegistrationConfigurator)` in a file that opens with `using MassTransit`
   (`SalesBrokerConsumers.cs:1`, `:22`; `CatalogBrokerConsumers.cs:1`, `:32`;
   `EngagementBrokerConsumers.cs:1`, `:34-42`; `ConferenceBrokerConsumers.cs:1`, `:32-37`). Only
   ADC Identity keeps an inline lambda
   (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:307-315`). Conference is
   therefore no longer the one host that names MassTransit directly. The MassTransit-typed
   registration surface, and so the host-level part of a swap, is unchanged in substance. Context
   is corrected in place.
2. **The .NET 11 trigger has a source fact beside it.** ADC builds `net11.0` by default
   (`MMCA.ADC/Directory.Build.props:17`, `:41`), and its service hosts resolve MassTransit 8.5.12
   transitively from MMCA.Common (`MMCA.Common/Directory.Packages.props:188`; the `net11.0` graph
   in `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/packages.lock.json:4`, `:485-487`),
   so v8 runs on .NET 11 in this workspace. ADC's own `MassTransit.Azure.ServiceBus.Core` pin
   (`MMCA.ADC/Directory.Packages.props:117`) serves the emulator test tier, not the hosts.
   Whether the vendor lists `net11.0` as supported for v8 is not verifiable here. Decision 3 now
   says so.
3. **`BrokerEventBus` is MassTransit-free in code only.** Its using block has no `using
   MassTransit` (`.../Infrastructure/Messaging/BrokerEventBus.cs:1-8`; `: IEventBus` at `:35`),
   but its doc comment names MassTransit (`:17`). Context now says "its code does not reference MassTransit"
   rather than "at all".
4. Anchors re-verified against current source: the MMCA.Common MassTransit entries at
   `MMCA.Common/Directory.Packages.props:188-190`, `:193`, `:199` under the pin comment at
   `:183-187`, the SQS and PostgreSQL comments at `:191-192` and `:194-198` (the Dapper wording at
   `:197-198`), and `Azure.Messaging.ServiceBus` 7.21.0 at `:204` with its comment at `:200-203`;
   the consumer entries at `MMCA.ADC/Directory.Packages.props:117` and
   `MMCA.Store/Directory.Packages.props:115`; `IMessageBus` resolved at `OutboxProcessor.cs:814`,
   the comment at `:816-820`, the breaker wrap at `:821-825`, `PublishAsync` at `:823` and the
   field doc at `:107-113`; `IMessageBus.cs:29` and `IEventBus.cs:13`; `BrokerMessageBus.cs:44-45`
   (`: IMessageBus` at `:48`); the `servicebus-emulator-smoke` job at
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:146` with its TD-17 rationale at `:120-130`
   (`continue-on-error` only in comments, `:120`, `:128`); the `cross-service-freshness` gate at
   `MMCA.ADC/.github/workflows/deploy.yml:1282`, its `required-jobs` at `:1297-1299` and
   `required-jobs-mode: same-run` at `:1300`; target `EnforceCloudVendorBoundary` at
   `MMCA.Common/Source/Build/MMCA.Common.LayerEnforcement.targets:131`, its MassTransit conditions
   at `:145-146`, the error at `:152-153` and the comment naming the MassTransit transports at `:103`,
   `:112-113`; and the CHANGELOG entries, the 1.257.0 PostgreSQL transport entry (restore plus
   Dapper, Apache-2.0) at `MMCA.Common/CHANGELOG.md:1066` and the 1.258.0 `MassTransitPackageIds`
   widening at `:1045`. `PostgreSqlBrokerTransport.cs:10-14`, `:40` are unchanged.

## Amendment (2026-11-23): native transports
**Decision.** MassTransit leaves the workspace. MMCA.Common implements the publish and consume leg
itself, over the vendor SDKs, behind the same `IMessageBus` and `IEventBus`, and the replacement order of
Decision 4 is reversed: the raw-SDK option is chosen, Wolverine is not adopted.

**Why the order flipped.**
- **The same risk, re-bought.** Wolverine is a single-maintainer library backed by a company with a
  commercial add-on, which is the shape MassTransit had before v9. Moving to it resets the clock on the
  risk this record exists to manage instead of removing it.
- **Most of Wolverine's value would be switched off.** Decision 2 already keeps the outbox and the inbox
  out of any library, and Wolverine's convention-discovered, code-generated handlers do not fit the
  framework's one generic integration-event consumer or the five-analyzer, warnings-as-errors build.
- **The brokers now do the hard parts natively.** Azure Service Bus has scheduled messages and a
  dead-letter sub-queue; Amazon SQS has message delay and redrive; RabbitMQ has per-queue TTL and
  dead-letter exchanges, so delayed redelivery no longer needs the delayed-message plugin; PostgreSQL has
  `FOR UPDATE SKIP LOCKED` and `LISTEN/NOTIFY`. What MassTransit added on top (topology, dispatch, retry,
  redelivery, fault reporting) is a thin layer once the durable parts are already framework code.

**Shape.** One queue per host, named from the host (overridable with `MessageBus:QueueName`); one topic
per integration event, named `{application namespace}-{event name}`, where the event name is the
`[EventName]` declared name or the CLR full name in kebab case. Transports move bytes only: a framework
receive pipeline owns origin restore, the inbox, in-process exponential retry, second-level redelivery
and the dead-letter decision, and logs and counts a dead letter (`broker.fault.count`) at that point,
which replaces MassTransit's `Fault<T>` topics and the fault consumer. Publish and consume spans run on
the `MMCA.Common.Messaging` activity source with W3C `traceparent` in the message headers, so a trace
crosses the broker and an unsampled request stays unsampled.

**Cutover.** One MMCA.Common release, then one pull request and one deployment per application. No wire
compatibility with MassTransit is kept: after the deployment the outbox rows the old revision published
during the overlap are published again through the new topology
(`IOutboxAdministration.RepublishProcessedAsync`), and the inbox absorbs the duplicates
([ADR-021](021-consumer-inbox-idempotency.md)). The old MassTransit entities are removed afterwards.

**Superseded here:** Decision 1 (the v8 pin and its build gate: the gate becomes a ban on any
`MassTransit*` reference), Decision 4 (the replacement order) and Decision 6 (a trial beside the
incumbent: the cutover is single). Decisions 2, 3 and 5 stand.

## Revision (2026-12-06)
Re-verified against current source. Decision 5 is unchanged, Decision 2 keeps its substance (item
7 records its wording), and the Amendment (2026-11-23) is the decision of record. What moved: the live sections still described the MassTransit v8 pin the
Amendment ended, so the title, Context, Decision, Rationale, Trade-offs and Related now describe the
native transports that shipped in MMCA.Common 1.316.0 (`MMCA.Common/CHANGELOG.md:577`). The
Amendment and the revisions above are left as written.

1. **No MassTransit entry exists anywhere.** `MMCA.Common/Directory.Packages.props` has no
   MassTransit `PackageVersion`; its messaging comment says no messaging library is referenced and
   names the gate (`:164-167`), and the transport SDKs are pinned instead (`RabbitMQ.Client` 7.3.0
   at `:429`, `Npgsql` at `:427`, `Azure.Messaging.ServiceBus` 7.21.0 at `:173` under the comment at
   `:168-172`, `AWSSDK.SQS` at `:207` and `AWSSDK.SimpleNotificationService`, the publish half of
   the SQS/SNS transport, at `:203` under the comment at `:200-202`). Neither consumer pins one
   (`MMCA.ADC/Directory.Packages.props:111-114`, `MMCA.Store/Directory.Packages.props:113-115`), and
   no MassTransit package resolves in `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/packages.lock.json`.
   Context and Decision 1 no longer describe five or seven pinned entries.
2. **The build gate is a ban, and every repo runs it.** `MassTransit_MustNotExceed_MajorVersion8`,
   its major-9 ceiling and `MassTransitPackageIds` are gone; `MassTransit_MustNotBeReferenced`
   (`DependencyVersionTestsBase.cs:13`) calls `ArchitectureRules.NoPackageVersionWithPrefix`
   (`:14-18`), and the base's doc comment invites consumers to subclass it (`:8`). MMCA.Common
   (`.../Governance/DependencyVersionTests.cs:10`), MMCA.ADC and MMCA.Store
   (`.../Layering/DependencyVersionTests.cs:10` in each) and MMCA.Helpdesk
   (`.../Governance/DependencyVersionTests.cs:9`) all do. Context no longer says Common is
   the only subclass or that the base tells consumers not to subclass it; Decision 1 names all four.
3. **No `using MassTransit` remains in `MMCA.Common/Source`.** The fifteen-file surface is gone; the
   name appears only in ban rules and comments (seven files: the two build targets,
   `DependencyVersionTestsBase.cs`, `MicroserviceExtractionTestsBase.cs`,
   `ArchitectureRules.CloudVendors.cs`, `ArchitectureRules.Transport.cs` and the Testing.Architecture
   `PublicAPI.Shipped.txt`). `FaultIntegrationEventConsumer.cs` no longer exists, and
   `BrokerEventBus`'s doc comment no longer names the library (`BrokerEventBus.cs:14-18`).
4. **Consumer registration is framework-typed.** `AddBrokerMessaging` takes an
   `Action<IBrokerConsumerBuilder>?` (`DependencyInjection.Messaging.cs:63-65`), and all five
   consumer hosts, ADC Identity included, pass a `{Module}BrokerConsumers.Register(IBrokerConsumerBuilder)`
   method group (Store Sales `Program.cs:140`, `SalesBrokerConsumers.cs:20`; Store Catalog
   `Program.cs:111`, `CatalogBrokerConsumers.cs:21`; ADC Engagement `Program.cs:231`,
   `EngagementBrokerConsumers.cs:24`; ADC Conference `Program.cs:364`, `ConferenceBrokerConsumers.cs:20`;
   ADC Identity `Program.cs:292`, `IdentityBrokerConsumers.cs:20`). No inline lambda remains, and
   neither those files nor the consumer emulator fixtures name MassTransit.
5. **`BrokerMessageBus` publishes through a framework `IBrokerPublisher`.** Its primary constructor
   takes an `IBrokerPublisher` and a `BrokerTopology` (`BrokerMessageBus.cs:46-51`, `: IMessageBus`
   at `:51`) and its publish span runs on `BrokerWire.ActivitySource` (`:70`). Context says so in
   place of the MassTransit `IPublishEndpoint`.
6. **The inbox contract changed shape.** `TryBeginAsync` no longer exists on `IInboxStore`; the
   consume path is one `GetProcessedConsumersAsync` read (`IInboxStore.cs:28`) and a per-handler
   `RecordAsync` (`:41`), and the store is keyed per handler (`IInboxStore.cs:4-6`): a row per
   `MessageId` and `Consumer` (`InboxMessage.cs:20`, `:35`), read through the `(MessageId, Consumer)`
   index (`EfInboxStore.cs:48`). The inbox bullet in Context says so in place of "keyed on
   `MessageId`".
7. **Decisions 1, 4 and 6 are marked superseded in place, and Decision 3 is restated.** Decision 1
   now records the ban, Decision 4 the reversed order, Decision 6 the single cutover with the
   remaining extension point and proving ground; Decision 3 records that the third trigger was acted
   on and drops the .NET 11 transitive-resolution fact, which no longer holds. Decision 2 keeps its
   rule and names no library: durable mechanisms may not move into "a library" rather than "the
   library", and no messaging library's transactional-outbox or inbox feature is adopted, where it
   named MassTransit's outbox feature alone. Rationale replaces
   the Wolverine-first bullet with the Amendment's reasoning. Trade-offs drop the v8 support-horizon,
   v8-advisory and candidate-ordering bullets, gain the framework-owned transport and SDK-advisory
   bullets, and restate the PostgreSQL (`Transports/PostgreSql/PostgreSqlBrokerTransport.cs:16`,
   `:40`; Dapper gone, `MMCA.Common/CHANGELOG.md:597`) and emulator bullets
   (`ServiceBusEmulatorFixtureBase` has no MassTransit reference). Related now speaks of the ban
   and the SDK pins, not the v8 pin.
8. **The `dependabot.yml` comments no longer mention MassTransit.** They say only that NuGet is not
   managed there (`MMCA.ADC/.github/dependabot.yml:1-4`, `MMCA.Store/.github/dependabot.yml:6-8`).
   Context is corrected in place.
9. Anchors re-verified against current source: `AddBrokerTransport` at
   `DependencyInjection.Messaging.cs:189`, `ResolveBrokerTransport` at `:214` with the built-in arms
   at `:216-224`; the `servicebus-emulator-smoke` job at
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:160` with its TD-17 rationale at `:134-144`
   (`continue-on-error` only in comments, `:134`, `:142`); the `cross-service-freshness` gate at
   `MMCA.ADC/.github/workflows/deploy.yml:1374`, its `required-jobs` at `:1389-1391` and
   `required-jobs-mode: same-run` at `:1392`; the `OutboxMessage` columns (`:48`, `:51`, `:60`,
   `:68`, `:75`, `:104`, `:107`, `:128`); `IInboxStore.cs:18`, `InboxMessage.cs:20`,
   `EfInboxStore.cs:33`; `IMessageBus` resolved at `OutboxProcessor.cs:930`, the comment at
   `:932-936`, the breaker wrap at `:937-941`, `PublishAsync` at `:939` and the field doc at
   `:118-132` (the monolith sentence at `:120-122`); `IMessageBus.cs:30` and `IEventBus.cs:13`; `BrokerEventBus.cs:31`, `:35`;
   `MicroserviceExtractionTestsBase.cs:9` and `ArchitectureRules.Transport.cs:14-23` (the layers at
   `:28`, the edges at `:8-9`).

## Revision (2026-12-08)
Re-verified against current source. No decision, rationale or fact changed: there is still no
MassTransit `PackageVersion` in any repo, the ban still names its gate, Decisions 2 and 5 stand (no
MediatR reference exists in any project or props file of the four repos), and the Service Bus
emulator smoke is still authoritative and deploy-gated (`cross-service-tests.yml` has no
`continue-on-error` key). Only anchors moved, and the `OutboxProcessor` delivery code now sits in a
partial file. The anchors inside the 2026-12-06 and earlier revisions are left as written.

1. **The outbox publish leg lives in `OutboxProcessor.Dispatch.cs`.** `DeliverAsync`
   (`.../Persistence/Outbox/Processing/OutboxProcessor.Dispatch.cs:185`) resolves `IMessageBus` at
   `:189` and wraps only its `PublishAsync` (`:198`) in `_brokerPublishPipeline.ExecuteAsync`
   (`:196-200`, the comment at `:191-195`); the domain-event branch (`:204-205`) is not wrapped. The
   breaker's field doc stays in `OutboxProcessor.cs` (`:111-125`, the monolith sentence at
   `:113-115`, the field at `:126`). Context is re-pointed in place.
2. Anchors re-verified against current source: the messaging comment at
   `MMCA.Common/Directory.Packages.props:166-169`; `Npgsql` at `:429` and `RabbitMQ.Client` 7.3.0 at
   `:431` under the shared comment at `:422-428`; `Azure.Messaging.ServiceBus` 7.21.0 at `:175` under
   the comment at `:170-174`; `AWSSDK.SimpleNotificationService` at `:205` (comment `:202-204`) and
   `AWSSDK.SQS` at `:209` (comment `:206-208`); the 1.316.0 heading at `MMCA.Common/CHANGELOG.md:646`
   and its MassTransit and Dapper removal entry at `:666`, re-pointed in Context and the PostgreSQL
   Trade-offs bullet; the `servicebus-emulator-smoke` job at
   `MMCA.ADC/.github/workflows/cross-service-tests.yml:169` with its TD-17 rationale at `:143-153`
   (`continue-on-error` only in comments, `:143`, `:151`); and the `cross-service-freshness` gate at
   `MMCA.ADC/.github/workflows/deploy.yml:1391`, its `required-jobs` at `:1406-1408` and
   `required-jobs-mode: same-run` at `:1409`. The consumer props anchors
   (`MMCA.ADC/Directory.Packages.props:111-114`, `MMCA.Store/Directory.Packages.props:113-115`) are
   unchanged.

## Revision (2026-12-18)
Re-verified against current source. No decision or rationale changed: no repo has a MassTransit
`PackageVersion`, the ban still names its gate, and the four transports still sit behind
`IMessageBus`. What moved: Decision 6 overstated what the deploy gate does, one SDK patch, the
description of the hosts that pass no consumer callback, the pointer to origin authentication, the
description of ADR-016 in Related, and anchors. The anchors inside the 2026-12-08 and earlier
revisions are left as written.

1. **The Service Bus smoke's deploy gate is a recency gate.** Decision 6 said a transport regression
   blocks the next deploy. `cross-service-freshness` passes on the newest completed run in which
   `cross-service` and `servicebus-emulator-smoke` both succeeded within `window-days: '5'`
   (`MMCA.ADC/.github/workflows/deploy.yml:1391-1410`, the window at `:1404`), with the age floored and
   compared as greater-than (`MMCA.Common/.github/actions/freshness-gate/action.yml:158-168`), so a red
   nightly blocks a deploy once the last proving run is six or more whole days old. The gate also
   fails, whatever the age, when none of the newest 25 completed runs proves both jobs
   (`max-runs: '25'`, `deploy.yml:1410`; `action.yml:228-236`); pull-request and cancelled runs count
   toward those 25. What stops a regression in an ADC change is the pull-request run of the same workflow
   (`MMCA.ADC/.github/workflows/cross-service-tests.yml:33-35`, both jobs recorded as required checks
   at `:25-30`), so Context no longer says that CI never starts a broker.
   [ADR-016](016-lockstep-versioning-masstransit-pin.md) already describes the gate as a recency gate.
2. **`RabbitMQ.Client` is at 7.3.1** (`MMCA.Common/Directory.Packages.props:437`,
   `MMCA.Common/CHANGELOG.md:21`), an ordinary patch update under Decision 1.
3. **Publisher-only hosts are named.** Context said every consumer service host passes a
   `{Module}BrokerConsumers.Register` method group; that holds for the five hosts that consume. ADC
   Notification (`Program.cs:121`) and Store Identity (`Program.cs:126`) only publish and call
   `AddBrokerMessaging` with no callback. Helpdesk's web host (`Program.cs:149`) passes none either,
   but it is an in-process monolith that handles its own integration event
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Application/Tickets/IntegrationEventHandlers/TicketOpenedHandler.cs:13-14`):
   with no `MessageBus:Provider` configured the call registers nothing
   (`DependencyInjection.Messaging.cs:75-78`).
4. **Origin authentication is transport-neutral.** It runs in `BrokerMessageBus` and
   `BrokerReceivePipeline`, not in any `IBrokerTransport`, so the choice of transport does not affect
   it. [ADR-150](150-authenticated-origin-on-background-hops.md) owns the design; Context and Related
   link it.
5. **ADR-016's Transport exit options section is closed.** It no longer keeps a surface inventory or a
   competing candidate list, so Related no longer says which of two lists governs.
6. Anchors re-verified against current source: the messaging comment at
   `MMCA.Common/Directory.Packages.props:172-175`; `Npgsql` at `:435` under the shared comment at
   `:428-434`; `Azure.Messaging.ServiceBus` 7.21.0 at `:181` (comment `:176-180`);
   `AWSSDK.SimpleNotificationService` at `:211` (comment `:208-210`) and `AWSSDK.SQS` at `:215`
   (comment `:212-214`); the 1.316.0 heading at `MMCA.Common/CHANGELOG.md:754` and its MassTransit and
   Dapper removal entry at `:774`; `DeliverAsync` at `OutboxProcessor.Dispatch.cs:189`, `IMessageBus`
   resolved at `:193`, the comment at `:195-199`, the breaker wrap at `:200-204`, `PublishAsync` at
   `:202` and the unwrapped domain-event branch at `:206-210`; `AddBrokerMessaging` at
   `DependencyInjection.Messaging.cs:66-68`, `AddBrokerTransport` at `:208` and
   `ResolveBrokerTransport` at `:233` with the built-in arms at `:235-243`; the publish span at
   `BrokerMessageBus.cs:76`; `BrokerReceivePipeline.cs:29` with its doc comment at `:14-28`; and the
   consumer registrations at Store Sales `Program.cs:154`, Store Catalog `Program.cs:112` and ADC
   Conference `Program.cs:368`. ADC Engagement (`Program.cs:231`) and ADC Identity
   (`Program.cs:292`) are unchanged.

## Related
[ADR-016](016-lockstep-versioning-masstransit-pin.md) (the lockstep release policy the transport SDK
pins are swept under; its 2026-08-28 amendment first sketched exit options, and its **Transport exit
options** section is now closed: it records that the raw-SDK candidate is the shape that shipped,
defers to this record for the decision, and keeps only the registration path and the proving ground),
[ADR-066](066-broker-transport-selection.md) (which broker runs where, the axis orthogonal to how
the framework talks to it),
[ADR-003](003-outbox-dual-dispatch.md) (the outbox this record refuses to hand to a library),
[ADR-021](021-consumer-inbox-idempotency.md) (the inbox, for the same reason),
[ADR-087](087-broker-poison-message-handling.md) (the circuit breaker around the `IMessageBus`
publish, which is the broker hop in broker mode),
[ADR-010](010-integration-event-schema-versioning.md) and
[ADR-090](090-event-upcaster-registration.md) (the contract and upcaster rules a transport change must
not disturb),
[ADR-134](134-cloud-neutral-core-vendor-adapters.md) (the adapter packages the Service Bus and SQS
transports ship in),
[ADR-150](150-authenticated-origin-on-background-hops.md) (authenticated origin on the broker hop, which
no transport implements),
[ADR-015](015-architecture-fitness-functions.md) (the gate the ban is enforced by).
