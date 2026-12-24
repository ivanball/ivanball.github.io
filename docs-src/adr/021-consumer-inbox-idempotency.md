# ADR-021: Consumer-Side Inbox for Integration-Event Idempotency

## Status
Accepted (2026-06-09; adoption reviewed 2026-07-15, inventory refreshed 2026-10-01). Revised 2026-08-18 (the inbox stays opt-in, but
being off is no longer silent: a broker-connected host running `NoOpInboxStore` logs a startup
warning, `MessageBus:EnableInbox=true` becomes the stated recommendation for any such host, and the
`InboxMessages` entity is confirmed to be part of the relational model unconditionally. See the
Revision (2026-08-18) at the end). Revised 2026-08-26 (**the inbox is no longer opt-in for a broker
transport**: it resolves ON unless a host explicitly turns it off, and its row is staged into the
handler's own unit of work so it commits atomically with the handler's mutations. See the Revision
(2026-08-26) at the end). See also
[ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md) (2026-08-29, v1.170.0), which applies this
record's three-valued resolution rule to the **producer** side: `MessageBus:EnableOutbox` is `bool?`
and resolves from the transport the same way `EnableInbox` does here. The two settings read
identically when left unset, for an explicit `true` under a broker transport and for an explicit
`false` under `InProcess`. They part in the remaining two cases. Under a broker transport `EnableInbox=false` is honoured (the host gets `NoOpInboxStore` plus the startup
warning), whereas `EnableOutbox=false` is refused at registration, because a broker deployment
publishes exclusively through the outbox and has no other path
(`EnsureOutboxAvailableForProvider` throws in
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:282-289`, called
at `:83`, stated on the setting itself at `.../Messaging/MessageBusSettings.cs:165-172`). Under
`InProcess` an explicit `EnableOutbox=true` is honoured (`MessageBusSettings.cs:166-168`), whereas an
explicit `EnableInbox=true` is ignored and resolves OFF, because that provider wires no inbox
(`:133-136`, `:149`). Nothing about the inbox contract changes.
Revised 2026-09-07 (queue and endpoint names are prefixed per application by default, so a
consumer either pins its pre-upgrade prefix or drains its old queues on cutover).
Revised 2026-09-11 (a broker-delivered event now restores the publisher's tenant, principal and
correlation id from `MMCA-*` message headers **before** the inbox is touched, because the inbox store
resolves its context through the same scope; a message carrying no headers leaves the consumer's
defaults untouched; see the Revision (2026-09-11) at the end).
Revised 2026-10-06 (the inbox row commits atomically with a handler's mutations only for a handler
that saves on the consumer's own scope; the framework's `ScopedIntegrationEventHandlerBase` handlers
save on a scope of their own, so for them the row is written by `CompleteAsync` after they succeed
and the crash window stays open; see the Revision (2026-10-06) at the end).
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed after the ADC Identity, ADC Engagement and Store Sales
consumer registrations moved; no decision or inventory change.
Revised 2026-10-26: the unset inbox resolves ON for every non-`InProcess` transport (now keyed on a
provider name, so it covers the built-in PostgreSQL transport and any registered adapter, not only
RabbitMQ and Azure Service Bus), ADR-135 is linked as the owner of the application-namespace
decision, and anchors are refreshed.
Revised 2026-10-28: anchors refreshed after the ADC Identity and ADC Engagement consumer
registrations moved one line; no decision or inventory change.
Revised 2026-11-23: the adoption inventory grows (ADC Identity also consumes `TicketHolderInvited`,
ADC Engagement also consumes `UserRegistered` and `UserEmailVerified`, still five of seven hosts),
and the consumer-registration and `EnableInbox` anchors are refreshed.
Revised 2026-11-30 (v1.324.0): **the inbox is keyed per handler**, on (`MessageId`, `Consumer`), with
the consumer name taken from `[InboxConsumerName]` or the handler's full type name, so a redelivery
runs only the handlers that have not succeeded yet; a `ScopedIntegrationEventHandlerBase` handler
stages its own row through `IInboxRecorder` inside its own scope (closing the crash window the
Revision (2026-10-06) left open for it) and revokes it when it then fails; `IInboxStore` is reduced to
`IsProcessedAsync` plus `RecordAsync`. See the Revision (2026-11-30) at the end.
Revised 2026-12-03 (v1.331.0): `IsProcessedAsync` is replaced by one per-message read,
`GetProcessedConsumersAsync(messageId)`, that answers for every handler, and `RecordAsync` reads first
only for a handler that staged its own row, so k handlers cost about k + 1 round trips per message
instead of up to 3k. See the Revision (2026-12-03) at the end.
Revised 2026-12-06: the Decision's narrowing note, the Engagement `UserRegistered` entry, the
migration inventory and the Trade-offs crash-window entry are corrected to current source (per-queue
delivery rather than a named endpoint, the per-handler index migration present in all seven
service databases, the `ScopedIntegrationEventHandlerBase` window closed by its own staging), the
Status records that the inbox and outbox settings also part on an explicit `true` under `InProcess`,
and anchors are refreshed; the Decision's opt-in lead and MassTransit retry clause gain markers
(broker default ON, retry owned by the framework receive pipeline) and the unused-inbox cost is
corrected to two scoped registrations (`EfInboxStore`, `EfInboxRecorder`).
Revised 2026-12-08: anchors refreshed after v1.340.0 split `ApplicationDbContext` into partial
files (the inbox mapping now lives in `ApplicationDbContext.FrameworkTables.cs`); no decision or
inventory change. See the Revision (2026-12-08) at the end.
Revised 2026-12-18: inbox retention is its own setting, `Inbox:RetentionDays` (default 30), which is
also a dedup horizon past which the receive pipeline dead-letters an event unrun; origin
verification (ADR-150) runs before the inbox; the one-queue-per-host naming replaces the removed
`MessageBus:EndpointPrefix`; and anchors are refreshed. See the Revision (2026-12-18) at the end.

Revised 2026-12-24 (MMCA.Common v1.354.0): when a handler's scope writes to several databases, the one that holds
the inbox row is saved and committed last; and a handler's own scope has the publisher's tenant and correlation id
when the event is handled in the publishing process too; see Revision (2026-12-24).

## Context
ADR-003 makes integration-event delivery **at-least-once**: the outbox guarantees a published event
is not lost, and the MassTransit broker redelivers on consumer failure. At-least-once means a
consumer can legitimately see the **same event more than once** (broker redelivery after a transient
handler failure, a redeploy mid-consume, or a lost ack). ADR-003's answer was "domain-event handlers
must be idempotent," but that pushes the dedup burden onto every handler author and is easy to get
wrong. We wanted a single, reusable place that recognizes an already-processed integration event and
skips it, without changing how handlers are written.

This is the broker-consumer sibling of two idempotency concerns the framework already records:
ADR-003 (the producer/outbox side plus handler idempotency) and ADR-017 (the inbound HTTP edge,
deduping client retries). The inbox is the third leg: deduping **broker redeliveries** at the
consume edge.

## Decision
Add an opt-in **inbox** that records each successfully-processed integration event by its `MessageId`
and skips redeliveries. (**Superseded by the Revision (2026-08-26)**: the inbox is not opt-in for a
broker transport; left unset it resolves ON for every non-`InProcess` provider and only an explicit
`EnableInbox=false` turns it off
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:149`). Since the
Revision (2026-11-30) the record is per handler, keyed on (`MessageId`, `Consumer`).)

- **Every event carries a `MessageId`.** `BaseDomainEvent` stamps a unique `MessageId`; it is the
  dedup key (the same id the outbox serializes and the broker carries).
- **`IInboxStore` with two implementations.** `EfInboxStore` (active) records processed messages in
  an `InboxMessages` table; `NoOpInboxStore` never dedups. The switch is the
  `MessageBus:EnableInbox` flag (default `false`): `AddBrokerMessaging` registers `EfInboxStore` when
  set and `NoOpInboxStore` otherwise. (**Superseded by the Revision (2026-08-26)**: the setting is
  now `bool?` and resolves ON for a broker transport when unset, so `NoOpInboxStore` is reached only
  by an explicit opt-out.)
- **Check before, record after.** The generic `IntegrationEventConsumer<TEvent>` calls
  `AlreadyProcessedAsync(MessageId)` first and skips the handlers (acking the message) when it is a
  duplicate; it calls `MarkProcessedAsync(MessageId, eventType)` only **after** all handlers succeed.
  A handler that throws rethrows, so MassTransit applies its retry/dead-letter policy and the message
  stays un-recorded (eligible for redelivery). (**Superseded by the Revision (2026-08-26)**: the
  consume path is now `TryBeginAsync` -> handlers -> `CompleteAsync`, with the row STAGED at the
  start and persisted by whichever save comes first. **Superseded again by the Revisions (2026-11-30)
  and (2026-12-03)**: `TryBeginAsync`, `CompleteAsync` and `Abandon` no longer exist. `IInboxStore`
  is `GetProcessedConsumersAsync` plus `RecordAsync`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs:28`, `:41`),
  and the consumer runs `InboxHandlerLoop.RunAsync`, which skips a handler already recorded for the
  message and records each handler once it succeeds
  (`.../Messaging/Consumers/IntegrationEventConsumer.cs:83-90`). MassTransit is no longer part of
  the stack (ADR-118): retry, redelivery and dead-lettering of a throwing handler belong to the
  framework receive pipeline, `BrokerReceivePipeline`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:125-135`).)
- **The inbox lives in the consumer's own database.** Rows are written to the host's outbox data
  source (`Outbox:DataSource` / `Outbox:DatabaseName`), so each service dedups in its own database,
  consistent with database-per-service (ADR-006). Every relational source gets an `InboxMessages`
  table; Cosmos hosts skip it.
- **A unique index is the concurrency guard.** `IX_InboxMessages_MessageId` is unique; a concurrent
  duplicate that races past the `AlreadyProcessedAsync` check fails its insert with `DbUpdateException`,
  which `EfInboxStore` swallows as "already processed." (**Superseded by the Revision (2026-11-30)**:
  the key is per handler, (`MessageId`, `Consumer`), checked and recorded around each handler rather
  than around all of them, under the unique `IX_InboxMessages_MessageId_Consumer`. Since the
  Revision (2026-12-03) the check is one read per message, `GetProcessedConsumersAsync`, held in
  memory across the handlers.)
- **Bounded retention, which is also the dedup horizon.** `OutboxCleanupService` purges inbox rows
  older than `Inbox:RetentionDays` (default 30, `0` keeps rows forever;
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxSettings.cs:33`), a
  window independent of `Outbox:RetentionDays`, so the table does not grow forever (ADR-005). The
  sweep (`.../Persistence/Outbox/Administration/OutboxCleanupService.cs:74`, `:143-146`) reads the
  resolved `InboxPosture`, which reports `0` for a host whose inbox is off
  (`.../Persistence/Inbox/InboxPosture.cs:23-24`). A purged row can no longer prove that an event
  ran, so `BrokerReceivePipeline` dead-letters an event whose `DateOccurred` is older than the
  horizon, reason `past-inbox-horizon`, with one Warning and without running any handler
  (`.../Messaging/Consumers/BrokerReceivePipeline.cs:133-140`, rule at `:334-344`), and
  `RepublishProcessedAsync` refuses a window that starts before it
  (`.../Persistence/Outbox/Administration/OutboxAdministration.cs:235-238`, `:346-349`). With no
  horizon (`0`) neither age check applies.
- **Origin is verified before the inbox is consulted.** On a host that enforces origin signing
  ([ADR-150](150-authenticated-origin-on-background-hops.md)), a message whose origin does not verify
  is dead-lettered as `origin-unverified` before the horizon check, the inbox or any handler
  (`.../Messaging/Consumers/BrokerReceivePipeline.cs:125-131`), so it leaves no inbox row.

The delivery guarantee is therefore **at-least-once-with-dedup**, not exactly-once: a crash between a
handler's commit and the inbox write reprocesses the event exactly once more, so **handlers must
still be idempotent** for that narrow window. The inbox removes the routine-duplicate burden; it does
not make handlers free to be non-idempotent. (**Narrowed by the Revision (2026-08-26), and only
partly**: a handler that saves through the consumer's own scope to the same physical source commits
the inbox row in its own transaction, so that window is closed for it. The framework's persisting
handlers did not take that path under that Revision: they derive from
`ScopedIntegrationEventHandlerBase` and open their own scope per delivery
(`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:13-15`,
scope created at `:99`), so their saves never carried the consumer's staged row, and the window
stayed open for them (Revision (2026-10-06)). **Narrowed again by the Revision (2026-11-30)**: the
base now stages its own row through `IInboxRecorder` in the scope it opens (`:104-107`, before
`HandleScopedAsync` at `:109`), so its first save on that scope commits the row with its writes, and
it revokes the row when the handler then fails (`:124`). **Narrowed
again by the Revision (2026-12-24)**: a scope that also writes to other databases saves and commits the
one holding the row last
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/ScopedContextSet.cs:55-61`),
so a crash before it leads to a redelivery, never to a skipped write. The window stays open for a
handler that writes nothing on its scope, and handlers must still be idempotent.)

In production `EnableInbox: true` is set explicitly on all four ADC service hosts
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/appsettings.json:55`,
`MMCA.ADC.Conference.Service/appsettings.json:68`, `MMCA.ADC.Engagement.Service/appsettings.json:91`,
`MMCA.ADC.Notification.Service/appsettings.json:94`) and on all three Store service hosts
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/appsettings.json:56`,
`MMCA.Store.Catalog.Service/appsettings.json:52`, `MMCA.Store.Identity.Service/appsettings.json:46`),
so every deployed service host states its posture rather than resting on the transport default the
Revision (2026-08-26) introduced. Where the `InboxMessages` table comes from differs by repo: each of
the four ADC per-service migration projects carries a dedicated `AddInboxMessages` migration, whereas
each Store per-service project creates the table and its unique `IX_InboxMessages_MessageId` index
inside its single `InitialCreate` migration
(`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20260621192808_InitialCreate.cs:21,179`,
`MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260621192800_InitialCreate.cs:48,213`,
`MMCA.Store.Migrations.SqlServer.Identity/Migrations/20260621192816_InitialCreate.cs:49,119`),
because those per-service projects postdate the frozen combined-archive lineage that added the ADC
migration. Every one of the seven per-service projects in both repos then carries an
`*_InboxConsumerAndOutboxDeadLetters` migration that drops `IX_InboxMessages_MessageId` and creates
the unique per-handler `IX_InboxMessages_MessageId_Consumer` the Revision (2026-11-30) introduced
(`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261130203959_InboxConsumerAndOutboxDeadLetters.cs:34-35`,
`:94`;
`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Engagement/Migrations/20261130200528_InboxConsumerAndOutboxDeadLetters.cs:94`),
so the per-handler index, not the `InitialCreate` one, is the current schema in every service
database. Adoption inventory as of 2026-12-06: **five of the seven service hosts consume from the
broker** and so use their inbox for real, three in ADC and two in Store. ADC Identity consumes
`SpeakerLinkedToUser`, `SpeakerUnlinkedFromUser` and `TicketHolderInvited`
(`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/IdentityBrokerConsumers.cs:25-26`, `:30`, wired
at `Program.cs:292`), ADC Conference consumes `UserRegistered` and `UserDeleted`
(`MMCA.ADC.Conference.Service/ConferenceBrokerConsumers.cs:25`, `:32`, wired at `Program.cs:368`) and
chains a third broker consumer beside them, `RegisterOutputCacheEvictionConsumer()`
(`MMCA.ADC.Conference.Service/ConferenceBrokerConsumers.cs:36`), and ADC Engagement consumes six
events, `AttendeeCheckedIn`, `SessionFeedbackSubmitted`, `EventFeedbackSubmitted`, `UserDeleted`,
`UserRegistered` and `UserEmailVerified`
(`MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs:26-31`, wired at `Program.cs:231`). Engagement
does not compete with Conference for `UserRegistered` or `UserDeleted` because each host receives on
its own single queue (`EngagementBrokerConsumers.cs:14-19`; `MessageBus:QueueName`
`mmca-adc-engagement` at `MMCA.ADC.Engagement.Service/appsettings.json:100`), so each event reaches
both services. The first of the six is ADC's first **self-consumption** over the broker: Engagement publishes
`AttendeeCheckedIn` and consumes it back, which is precisely the shape a redelivery would double-count,
so the inbox is load-bearing there rather than decorative. Store Sales consumes three events,
`ProductVariantChanged`, `ProductInfoChanged` and `CustomerErased`
(`MMCA.Store/Source/Services/MMCA.Store.Sales.Service/SalesBrokerConsumers.cs:23`, `:26`, `:29`,
wired at `Program.cs:154`), and Store Catalog consumes `OrderFulfilled` and `CustomerErased` plus the
output-cache eviction event (`MMCA.Store.Catalog.Service/CatalogBrokerConsumers.cs:24`, `:28`, `:31`,
wired at `Program.cs:112`), which makes Catalog both publisher and
consumer of that eviction event and therefore exactly the redelivery-doubles-work shape the inbox
guards. The remaining two hosts (**ADC
Notification** and **Store Identity**) carry `EnableInbox: true` and the table while
registering no consumer, so their inboxes are provisioned and unused, which is functionally harmless:
the flag costs two scoped registrations, `EfInboxStore` and `EfInboxRecorder`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:162`, `:168`),
plus a `TryAdd` of the system `TimeProvider` (`:172`), and the table stays empty until one of them
starts consuming. The audit condition the Trade-offs below state (no broker-consuming service lacks
the flag) holds in both repos, and no host in either repo now leaves the setting to the transport
default.

## Rationale
- **Dedup once, not in every handler.** A single consume-edge check turns "every handler author must
  remember to be idempotent against redelivery" into a framework guarantee for the common case, the
  same invariant-over-discipline posture the framework prefers (ADR-015).
- **Record-after-success is the correct ordering.** Marking processed only after handlers succeed
  means a failure leaves the message redeliverable; marking before would risk dropping an event whose
  handler then failed.
- **Physical isolation reuses database-per-service.** Putting the inbox in the consumer's own outbox
  database needs no new infrastructure and keeps each service self-contained, with no shared dedup
  store to race on.
- **Off for in-process keeps the monolith simple.** In-process dispatch (ADR-003) never redelivers,
  so a single-process or broker-less deployment needs no inbox: `IsInboxEnabled` resolves OFF for it
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:149`, even
  for an explicit `EnableInbox=true`) and `AddBrokerMessaging` returns before registering any inbox
  store (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:75-78`),
  so it costs nothing. `NoOpInboxStore` is registered only for a broker host that explicitly opts out
  (`:176`).

## Trade-offs
- **Not exactly-once.** The crash-after-handler-before-inbox window reprocesses once, so handlers must
  stay idempotent for it; the inbox narrows the duplicate window, it does not close it. (The
  Revision (2026-08-26) closes it only for a handler that saves through the consumer's own scope to
  the same physical source. Under that Revision it stayed open otherwise, including for every
  framework handler built on `ScopedIntegrationEventHandlerBase`, which saves on a scope of its own;
  see the Revision (2026-10-06). **Narrowed by the Revision (2026-11-30)**: that base now stages its
  own row in its scope (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:104-107`),
  so the window is closed for a subclass that saves on that scope and stays open for a handler that
  writes nothing on it. A handler that also writes to another database can see its event twice, never
  lose the write, apart from the two cases of the Revision (2026-12-24).)
- **Opt-in per service.** A broker-consuming service that forgets `EnableInbox` gets no dedup (and no
  `InboxMessages` table), the same audit-the-inventory caveat as ADR-005 / ADR-017 / ADR-020.
  Enabling it also requires the migration that creates the table. (**Superseded**: the Revision
  (2026-08-18) removed the migration claim, and the Revision (2026-08-26) removed the opt-in itself
  for broker hosts, so forgetting the flag is no longer a way to lose dedup.)
- **A second housekeeping table.** Each consumer database carries an `InboxMessages` table and its
  retention purge, in addition to the outbox.
- **Dedup is bounded in time.** An event older than `Inbox:RetentionDays` is dead-lettered rather
  than run, so a message resubmitted late from a broker dead-letter queue does not take effect. The
  window has to be at least as long as the longest delay after which a message can still be
  redelivered or resubmitted
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxSettings.cs:27-29`).
- **Dedup is keyed on `MessageId`, not payload.** Dedup is per-message-identity (the intended
  granularity); a producer that re-published the *same* business action under a *new* `MessageId`
  would not be deduped by the inbox. (Since the Revision (2026-11-30) the key is the pair
  (`MessageId`, `Consumer`), under the unique `IX_InboxMessages_MessageId_Consumer`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:157-159`);
  it is still message identity per handler, not payload.)

## Revision (2026-09-07)
Inbox idempotency is unchanged. The names the consumer endpoints take are not (SEC-Common-53).
`MessageBus:EndpointPrefix` left unset used to mean "no prefix"; it now defaults to the resolved
application namespace
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:66`, resolved
through `ApplicationNamespace.Resolve` at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:793`; the resolver itself
is at
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Configuration/ApplicationNamespace.cs:53` and
takes `Application:Namespace`, falling back to the host application name).

This matters here because the inbox is keyed per consumer endpoint. A rename moves the endpoint, so
the cutover rule is explicit: a consumer that must keep its current endpoint names pins the
pre-upgrade value (`Application:Namespace` or `MessageBus:EndpointPrefix`) **before** upgrading, and
a consumer that accepts the new names drains the old queues, because messages already sitting under
the old endpoint name have no subscriber afterwards. The inbox rows themselves are unaffected: they
record the message id, and a redelivery under the new endpoint is still recognised as a duplicate.

## Related
ADR-003 (the outbox and at-least-once delivery whose consumer side this deduplicates; handler
idempotency is still required for the crash window), ADR-006 (the inbox lives in the consumer's own
database), ADR-005 (`OutboxCleanupService` bounds inbox retention too), ADR-017 (the inbound-HTTP-edge
idempotency this mirrors at the broker-consume edge), ADR-066 (the transport selection whose
non-`InProcess` providers are exactly the hosts the new startup warning fires in),
[ADR-087](087-broker-poison-message-handling.md) (second-level redelivery, which can now re-run a
handler an hour after the original attempt: the inbox and every idempotent handler must hold across
that gap, not only across a retry burst),
[ADR-135](135-application-namespace-keyspace-isolation.md) (One Application Namespace Isolates Shared
Infrastructure Keyspaces: the record that owns the application-namespace decision; the namespace
prefixes broker topics, while each host receives on one queue named by `MessageBus:QueueName` or
derived from its application name, so the `MessageBus:EndpointPrefix` setting the Revision
(2026-09-07) describes no longer exists),
[ADR-150](150-authenticated-origin-on-background-hops.md) (Authenticated Origin on Background Hops:
owns the origin check that can dead-letter a message before the inbox is consulted).

## Revision (2026-08-18)
**The decision is unchanged: the inbox is still opt-in and `NoOpInboxStore` is still the default.**
What changed is that the default is now loud.

1. **A broker-connected host with no inbox says so at startup.** `AddBrokerMessaging` returns early
   for `MessageBusProvider.InProcess`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs:755-758`), which is
   what scopes this to hosts that actually talk to a broker: in-process dispatch never redelivers, so
   there is nothing to warn about. Past that early return, the `EnableInbox` branch
   (`:798-809`) registers `EfInboxStore` as scoped (`:800`) when the flag is set, and on the `else`
   branch registers `NoOpInboxStore` as a singleton (`:804`) **plus** an `IHostedService` whose only
   job is to emit one `Warning` line naming the consequence and the fix (`:809`). The service is
   `InboxDisabledWarningService`
   (`.../Persistence/Inbox/InboxDisabledWarningService.cs:20-21`), and it evaluates nothing at
   runtime: `StartAsync` logs unconditionally (`:24-28`), because the condition was already decided by
   which DI branch registered it. Its message text is at `:33-36`. The type is `internal`, so it is a
   framework behavior rather than a public extension point.
2. **`MessageBus:EnableInbox=true` is now the stated recommendation, not a neutral option.** The
   setting is still `bool` with no initializer, so the default is still `false`, but its own
   documentation now says "RECOMMENDED true for any broker-connected host". (**Superseded by the
   Revision (2026-08-26)**: the property is `bool?` with no initializer
   (`.../Messaging/MessageBusSettings.cs:117`), and its documentation now states the transport-driven
   resolution rather than a recommendation (`:91-116`).) The Trade-offs entry above ("a broker-consuming service that
   forgets `EnableInbox` gets no dedup") therefore keeps its substance and loses its silence: the
   inventory audit it asks for is now performed by the host at every boot.
3. **The `InboxMessages` table is part of the relational model unconditionally.**
   `ApplicationDbContext.OnModelCreating` calls `ConfigureInbox(modelBuilder)` with no flag check
   (`.../Persistence/DbContexts/ApplicationDbContext.cs:347`, body at `:565-584`, including the unique
   `IX_InboxMessages_MessageId` at `:576-578`), and it is configured inline in the base context rather
   than as an `IEntityTypeConfiguration`. The same configuration carries a **second, non-unique index**,
   `IX_InboxMessages_ProcessedOn`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs:730-731`),
   which exists purely for the retention path: the unique index is keyed on `MessageId`, so the
   age-based purge (`OutboxCleanupService.PurgeInbox`, the "Bounded retention" bullet above) had
   nothing to seek on and scanned the table. `SQLServerDbContext` and `SqliteDbContext` reach it through
   `base.OnModelCreating`; `CosmosDbContext` deliberately does not call the base (`CosmosDbContext.cs:89`,
   documented at `ApplicationDbContext.cs:567-568`), so the guarantee is **relational engines only**,
   consistent with the "Cosmos hosts skip it" statement in the Decision above.

**So the Trade-offs entry above overstated the cost of enabling.** It said that enabling the inbox
"also requires the migration that creates the table". On a relational host that has applied the
standard migrations, it does not: the table is part of the shared relational model those migrations
already create, so flipping `EnableInbox` is a configuration change and a restart with no schema work.
Every service enumerated in the Decision above is past that point already (ADC's four per-service
migration projects each carry an `AddInboxMessages` migration; Store's per-service projects create the
table in `InitialCreate`). The settings documentation says the same thing
(`MessageBusSettings.cs:94-97`), and carved out the `false` default for an existing host that has not
migrated the table yet (that carve-out is now the explicit `EnableInbox=false` opt-out documented at
`:110-115`, per the Revision (2026-08-26)). Cosmos hosts remain the exception, as the
Decision above already states.

## Revision (2026-08-26)
**Two changes, and the first one reverses this record's central choice.** The inbox is no longer
opt-in where redelivery is possible, and its row is no longer a separate write.

1. **`EnableInbox` becomes three-valued, and unset resolves ON for a broker.**
   `MessageBusSettings.EnableInbox` is now `bool?` with no initializer
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:117`), and every
   framework component reads the resolved posture instead:
   `IsInboxEnabled => EnableInbox ?? Provider != MessageBusProvider.InProcess` (`:125`). An explicit
   value still wins in both directions (`:110-115`); left unset the transport decides, ON for RabbitMQ
   and Azure Service Bus, OFF for the in-process provider that has no redelivery to dedup (`:99-102`).
   The reason the default flipped is written where the setting lives: broker delivery is
   at-least-once by contract, so an ack lost to a network blip, a redelivery after a lease expiry, or
   an outbox row republished after a crash all hand the same event to the same handlers twice, and
   with the inbox off each of those becomes a duplicate side effect (a second email, a second charge
   attempt, a double decrement) unless every handler happens to be idempotent on its own (`:103-108`).
   The registration branch is unchanged in shape and only its condition moved: `AddBrokerMessaging`
   still returns early for `MessageBusProvider.InProcess`
   (`.../MMCA.Common.Infrastructure/DependencyInjection.cs:755`), so this scopes to broker hosts, and
   past it `settings.IsInboxEnabled` (`:798`) selects the scoped `EfInboxStore` (`:800`) or the
   singleton `NoOpInboxStore` plus the startup-warning hosted service (`:804`, `:809`). Reaching
   `InboxDisabledWarningService` therefore now means a **deliberate opt-out** rather than an
   unnoticed default, and its Warning says so, naming the setting, the consequence and the fact that
   the `InboxMessages` table is already part of the model
   (`.../Persistence/Inbox/InboxDisabledWarningService.cs:13-16`, message text at `:35`). **The
   Trade-offs entry "a broker-consuming service that forgets `EnableInbox` gets no dedup" no longer
   describes a reachable state**: forgetting the flag now yields dedup, and only writing
   `false` removes it.
2. **The inbox row is staged into the handler's own unit of work.** The consume path is
   `TryBeginAsync` -> handlers -> `CompleteAsync`, with `Abandon` on the failure branch
   (`.../Persistence/Inbox/IInboxStore.cs:9-14`); all three are default interface members over the
   original `AlreadyProcessedAsync`/`MarkProcessedAsync` pair (`:38-39`, `:48-49`, `:63`), so
   `NoOpInboxStore` and any hand-written implementation keep working unchanged.
   `EfInboxStore.TryBeginAsync` re-checks and then **stages** an `InboxMessage` into the same scoped
   `ApplicationDbContext` the handlers write through, tracked in a small per-message dictionary
   (`.../Persistence/Inbox/EfInboxStore.cs:61-68`, staging at `:116-127`, the dictionary and its
   one-entry-in-practice rationale at `:44-49`). A handler's own `SaveChangesAsync` therefore commits
   the inbox row **in the same transaction as its mutations**, which closes the window this record's
   Decision called out: a crash after the handler committed can no longer reprocess work whose save
   carried the row. `CompleteAsync` then writes only if nothing else did, keying on the entry still
   being `Added` (`:71-84`), and falls back to the old write-after-handlers path for a caller that
   skipped `TryBeginAsync` (`:86-88`), which is also the path an event whose handlers write nothing
   takes. `IntegrationEventConsumer<TEvent>` is where the three calls sit: the duplicate check and
   skip (`.../Messaging/Consumers/IntegrationEventConsumer.cs:54-58`), the handler loop, and the final
   `CompleteAsync` (`:95`).
   - **The failure path discards the staged row first.** A throwing handler triggers
     `inbox.Abandon(messageId)` before the rethrow that lets MassTransit apply its retry policy
     (`IntegrationEventConsumer.cs:74`, rethrow at `:81`). `Abandon` detaches a still-`Added` entry
     rather than leaving it staged, because the context is cached for the whole scope and a surviving
     `Added` row would be re-attempted by any later save on it (`EfInboxStore.cs:106-109`). The one
     case this design loses to a pure after-the-fact inbox is made loud rather than silent: when an
     earlier handler already committed the row and a later handler then fails, the redelivery is
     skipped as a duplicate, so the handlers that had not run never will, and `Abandon` returns
     `false` after logging a Warning saying exactly that (`:97-104`, message at `:169-172`).
   - **Unique-index duplicate absorption is preserved, on both saves.** A concurrent duplicate that
     races past the check fails its insert, and `SaveStagedAsync` detaches the rejected entry, then
     re-queries rather than sniffing provider-specific error codes (so the check holds for SQL Server
     and SQLite alike) and absorbs the rejection only when the row really is there, rethrowing
     anything else so a genuine write failure cannot ack an unrecorded message
     (`EfInboxStore.cs:140-157`). When it is the **handler's** save that hits the index, the
     `DbUpdateException` surfaces to the handler, its mutations roll back, and the broker redelivers
     into the skip path (`:30-36`).
   - **Atomicity holds where the handler writes to the same physical source** the store resolves (the
     `Outbox:DataSource` / `Outbox:DatabaseName` pair, which is the single database of a monolith and
     of a service that owns one). A handler writing to a different source is back to two
     transactions and its row is persisted by `CompleteAsync`, so delivery there stays
     at-least-once, which is the contract handlers are written against anyway (`:23-29`).

**What this record still says is right.** Dedup is keyed on `MessageId`, the rows live in the
consumer's own database, the unique index is the concurrency guard, retention rides
`OutboxCleanupService`, and handlers must stay idempotent: the crash window is closed only for a
handler whose own save carried the row.

## Revision (2026-09-11)
Dedup semantics are unchanged: same `MessageId` key, same `TryBeginAsync` to handlers to
`CompleteAsync` path, same staged row, same unique index as the race guard. What changed is what the
scope looks like while that path runs, and the answer used to be "nothing": a broker-delivered event
was consumed with no principal, no tenant and no correlation id, so the consumer half of the hop lost
the same context the producer half did (see [ADR-003](003-outbox-dual-dispatch.md)'s Revision
(2026-09-11)).

**The publisher stamps four headers.** `BrokerMessageBus`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerMessageBus.cs:43`) captures the
ambient context once per publish (`:54`, capture at `:88`) and writes `MMCA-Tenant-Id` (`:94`),
`MMCA-User-Id` (`:100`), `MMCA-User-Roles` (`:107`) and `MMCA-Correlation-Id` (`:112`) onto the send
context (`:123`). The names are constants on the public `MessageHeaders`
(`MMCA.Common/Source/Core/MMCA.Common.Shared/Messaging/MessageHeaders.cs:25`, `:28`, `:31`, `:34`), so
a consumer outside this framework can read them without re-deriving the strings. Only values that are
present are written.

**The consumer restores them before the inbox check, not after.** `IntegrationEventConsumer<TEvent>`
calls `ConsumerOriginRestore.Apply` as its first act
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs:62`-`:64`,
the reason stated at `:58`), ahead of the inbox name resolution at `:70` and the `TryBeginAsync` call
at `:81`. The order is load-bearing rather than cosmetic: under database-per-tenant
([ADR-073](073-multi-tenancy-model.md)) the inbox store resolves its context through the same scope,
so a tenant restored after the inbox check would have the dedup row read and written in the wrong
database. `UpcastingIntegrationEventConsumer<TEvent>` does the same in the same position
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs:67`,
ahead of its own inbox path at `:75`), so a message arriving on a retired contract
([ADR-090](090-event-upcaster-registration.md)) is restored exactly like one arriving on the current
contract.

**What the restore does.** `ConsumerOriginRestore.Apply`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/ConsumerOriginRestore.cs:34`)
reads the four headers and hands them to the shared `AmbientOrigin.Restore` (`:49`-`:55`,
`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Context/AmbientOrigin.cs:127`), which rebuilds the
captured principal onto the scope and sets the correlation id, stamping the identity with the
authentication type `IntegrationEvent` (`IntegrationEventConsumer.cs:49`). The user id is transported
as text and parsed back rather than read as a typed header (`ConsumerOriginRestore.cs:41`-`:47`),
because a broker is free to widen an integer header and a parse of the canonical form is the one
reading that behaves the same on every transport; a malformed value yields no identity rather than
failing the consume. The tenant is set only when the scope has not already resolved a different one
(`AmbientOrigin.cs:137`-`:143`), the same single-valued-scope rule the outbox restore obeys.

**An older publisher keeps working.** A message carrying none of these headers leaves the consuming
scope's defaults untouched, so an event published by a service still on an earlier package is
consumed exactly as it is today. On the type level the two consumers differ.
`IntegrationEventConsumer<TEvent>` gained one **optional** `IServiceProvider` parameter
(`IntegrationEventConsumer.cs:42`, null-guarded before the restore at `:62`); omitting it restores
nothing, which is the pre-upgrade behaviour, and the container fills it in for a host that registers
the consumers the normal way. `UpcastingIntegrationEventConsumer<TEvent>` takes the provider as a
**required**, non-nullable parameter
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/UpcastingIntegrationEventConsumer.cs:34`),
because it already needed one before this revision: handler resolution there is non-generic, since
the terminal contract type is only known once the upcasters have run, so it resolves handlers through
the provider at `:108`. There is nothing to omit on that type, and its restore always runs.

## Revision (2026-10-01)
No decision changed. The consumer inventory did: ADC Conference now consumes `UserDeleted` beside
`UserRegistered` (`MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/Program.cs:411-412`), so the
Decision lists it; the count of broker-consuming hosts (five of seven) is unchanged. The Rationale
bullet that still called `NoOpInboxStore` the default is corrected to the resolution the Revision
(2026-08-26) introduced: an in-process host registers no inbox store at all
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:51-54`), and a
broker host gets `EfInboxStore` unless it opts out (`:107-117`). The messaging registration now lives
in `DependencyInjection.Messaging.cs`, so the Status anchor for `EnsureOutboxAvailableForProvider`
moves to `:196-203`, and the per-host `EnableInbox` and consumer-registration citations for ADC and
Store are refreshed. Two notes on the Revision (2026-09-07), whose text is left as recorded: the
inbox is keyed on `MessageId` alone (unique `IX_InboxMessages_MessageId`,
`.../Persistence/DbContexts/ApplicationDbContext.cs:730-732`), not per consumer endpoint; and the
opt-out that keeps the pre-upgrade, unprefixed endpoint names is
`MessageBus:PreserveDefaultEndpointNames=true`
(`.../Messaging/MessageBusSettings.cs:75-83`, read at `DependencyInjection.Messaging.cs:78`), because
an unset or blank `EndpointPrefix` resolves to the application namespace (`:80-82`) and so cannot
express "no prefix". Older Revision sections keep their original anchors.

## Revision (2026-10-06)
No decision changed; one claim is narrowed to what the code does.

- **The same-transaction claim holds only for a handler on the consumer's own scope.** The Revision
  (2026-08-26) and the Status, Decision and Trade-offs text that summarised it said a handler's own
  `SaveChangesAsync` commits the staged inbox row with its mutations. The framework's persisting
  handlers are singletons deriving from `ScopedIntegrationEventHandlerBase`, which open their own scope per
  delivery
  (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:14-16`,
  `:51`), so their saves never carry the row; `CompleteAsync` writes it after every handler succeeds
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/IntegrationEventConsumer.cs:77-81`,
  `:123`), and the crash window between a handler's commit and that write stays open for them. The
  Status, the Decision's narrowing note and the Trade-offs entry now say so; the Revision
  (2026-08-26) text is left as recorded.
- **Consumer registrations moved.** ADC Conference registers its broker consumers in
  `MMCA.ADC/Source/Services/MMCA.ADC.Conference.Service/ConferenceBrokerConsumers.cs:34-37` rather
  than in `Program.cs`, so the Decision cites that file.
- **Current locations for facts recorded in older Revisions.** `EnsureOutboxAvailableForProvider`
  is at `DependencyInjection.Messaging.cs:202-209` (called at `:60`); the in-process early return at
  `:52-55`, `EfInboxStore` at `:110`, `NoOpInboxStore` at `:118`, `PreserveDefaultEndpointNames`
  read at `:79` and `ApplicationNamespace.Resolve` at `:82`. `MessageBusSettings.EnableInbox` is at
  `.../Messaging/MessageBusSettings.cs:133`, `IsInboxEnabled` at `:141`, `EndpointPrefix` at `:73`.
  In `IntegrationEventConsumer.cs` the origin restore is at `:64-66`, the inbox name at `:71`,
  `TryBeginAsync` and the duplicate skip at `:82-86`, `Abandon` at `:102`, the rethrow at `:109`.
  In `.../Persistence/Inbox/EfInboxStore.cs`, `TryBeginAsync` is at `:62`, `CompleteAsync` at `:72`,
  `Abandon` at `:93` and `SaveStagedAsync` at `:130` (its `DbUpdateException` catch at `:141`).
  `ApplicationDbContext` calls `ConfigureInbox` at
  `.../Persistence/DbContexts/ApplicationDbContext.cs:426` and defines it at `:721`
  (`IX_InboxMessages_MessageId` at `:729`, `IX_InboxMessages_ProcessedOn` at `:734`).
  `ConsumerOriginRestore.Apply` is at `.../Messaging/Consumers/ConsumerOriginRestore.cs:35` and
  calls `AmbientOrigin.Restore` (`.../Context/AmbientOrigin.cs:156`) at `:50`. The
  `DependencyInjection.cs` anchors in the Revisions (2026-08-18) and (2026-09-07) are historical: that
  registration now lives in `DependencyInjection.Messaging.cs`.
- Anchors in the live sections (Status, Decision, Rationale) were re-verified against current
  source.

## Revision (2026-10-07)
Re-verified against current source. No decision changed: the inbox still resolves ON for a broker
transport, the row is still staged by `TryBeginAsync` and closed out by `CompleteAsync`, the unique
`IX_InboxMessages_MessageId` index is still the race guard, and the consumer inventory (five of the
seven service hosts consume from the broker, every host sets `EnableInbox: true`) is unchanged. One
live-section anchor moved; older Revision sections keep their original anchors.

1. Anchors re-verified against current source: ADC Engagement registers its four consumers
   (`AttendeeCheckedIn`, `SessionFeedbackSubmitted`, `EventFeedbackSubmitted`, `UserDeleted`, same
   set and order) at `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:293-296`, so the
   Decision cites that range. The other live anchors hold as written:
   `DependencyInjection.Messaging.cs:202-209`, `:52-55` and `:118`;
   `.../Messaging/MessageBusSettings.cs:141`; `IntegrationEventConsumer.cs:77-81` and `:123`;
   `ScopedIntegrationEventHandlerBase.cs:14-16` and `:51`; the ADC Identity, ADC Conference, Store
   Sales and Store Catalog consumer registrations; and the seven `EnableInbox` appsettings lines.

## Revision (2026-10-21)
Re-verified against current source. No decision changed: the inbox still resolves ON for a broker
transport, the row is still staged by `TryBeginAsync` and closed out by `CompleteAsync`, the unique
`IX_InboxMessages_MessageId` index is still the race guard, and the consumer inventory is unchanged
(the same consumers are registered on the same five of the seven service hosts, and every host sets
`EnableInbox: true`). Three live-section consumer-registration anchors moved; older Revision
sections keep their original anchors.

1. Current locations for facts recorded in older Revisions: in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs`,
   `TryBeginAsync` is at `:68`, `CompleteAsync` at `:78`, `Abandon` at `:109` and `SaveStagedAsync`
   at `:152` (its `DbUpdateException` catch at `:167`). `ApplicationDbContext` calls
   `ConfigureInbox` at `.../Persistence/DbContexts/ApplicationDbContext.cs:427` and defines it at
   `:727` (`IX_InboxMessages_MessageId` at `:735`, `IX_InboxMessages_ProcessedOn` at `:740`).
2. Anchors re-verified against current source: ADC Identity registers `SpeakerLinkedToUser` and
   `SpeakerUnlinkedFromUser` at `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:335-336`;
   ADC Engagement registers its four consumers (same set and order) at
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:294-297`; Store Sales registers
   `ProductVariantChanged`, `ProductInfoChanged` and `CustomerErased` at
   `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:262`, `:267` and `:272`. The
   Decision cites those. The other live anchors hold as written:
   `ConferenceBrokerConsumers.cs:34-35` and `:37`; Store Catalog `Program.cs:274`, `:283` and `:290`;
   `DependencyInjection.Messaging.cs:202-209`, `:52-55` and `:118`;
   `.../Messaging/MessageBusSettings.cs:141` and `:161-164`; `IntegrationEventConsumer.cs:77-81` and
   `:123`; `ScopedIntegrationEventHandlerBase.cs:14-16` and `:51`; the three Store `InitialCreate`
   migration lines; and the seven `EnableInbox` appsettings lines.

## Revision (2026-10-26)
Re-verified against current source. No decision changed: the inbox still resolves ON for a broker
transport, `EfInboxStore` is still the scoped store a broker host gets unless it writes
`EnableInbox=false`, and the consumer inventory is unchanged (the same consumers are registered on
the same five of the seven service hosts, and all seven hosts set `EnableInbox: true`). What moved
is how the transport is named, one link, and the live-section anchors; older Revision sections keep
their original anchors and wording.

1. **The provider is a name, and every non-`InProcess` name resolves the inbox ON.** The resolved
   posture is now `IsInboxEnabled => EnableInbox ?? !MessageBusProviders.IsInProcess(Provider)`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:147`, the
   raw `bool?` setting at `:139`), so the Revision (2026-08-26)'s "ON for RabbitMQ and Azure Service
   Bus" and its quoted `Provider != MessageBusProvider.InProcess` expression read today as "ON for any
   broker transport": the built-in `RabbitMq` and `PostgreSql` names
   (`.../Messaging/Transports/MessageBusProviders.cs:19`, `:27`) and any transport adapter a host
   registers before `AddBrokerMessaging`. The setting's own documentation states the same rule
   (`MessageBusSettings.cs:122-124`). `AddBrokerMessaging` returns early for the in-process name
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:57-60`), and
   past it `IsInboxEnabled` (`:127`) selects `EfInboxStore` (`:129`) or `NoOpInboxStore` (`:137`)
   plus `InboxDisabledWarningService` (`:142`).
2. **ADR-135 is linked under Related** as the record that owns the application-namespace decision
   behind the default `MessageBus:EndpointPrefix` (`MessageBusSettings.cs:80`).
3. Anchors re-verified against current source: `EnsureOutboxAvailableForProvider` at
   `DependencyInjection.Messaging.cs:241-248` (called at `:65`), and the outbox-refusal text on the
   setting at `.../Messaging/MessageBusSettings.cs:163-169` (`EnableOutbox` at `:177`), both cited by
   the Status; the Rationale's `IsInboxEnabled` at `MessageBusSettings.cs:147`, early return at
   `DependencyInjection.Messaging.cs:57-60` and `NoOpInboxStore` at `:137`; ADC Identity
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:346-347`; ADC Engagement
   `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:305-308` (same four events, same
   order); Store Sales `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/Program.cs:273`, `:278`
   and `:283`; Store Catalog `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/Program.cs:285`,
   `:294` and `:301`. The other live anchors hold as written: `ConferenceBrokerConsumers.cs:34-35`
   and `:37`, and the seven `EnableInbox` appsettings lines. The `DependencyInjection.cs` and
   `MessageBusSettings.cs` anchors inside the Revisions (2026-08-18), (2026-08-26) and (2026-09-07)
   are historical: the messaging registration lives in `DependencyInjection.Messaging.cs`.

## Revision (2026-10-28)
Re-verified against current source. No decision changed: the inbox posture, the store selection and
the consumer inventory are as the Revision (2026-10-26) records them (the same consumers on the same
five of the seven service hosts). What moved is two live-section anchors in the Decision's adoption
inventory; older Revision sections keep their original anchors.

1. Anchors re-verified against current source: ADC Identity registers `SpeakerLinkedToUser` and
   `SpeakerUnlinkedFromUser` at
   `MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:347-348`; ADC Engagement registers
   `AttendeeCheckedIn`, `SessionFeedbackSubmitted`, `EventFeedbackSubmitted` and `UserDeleted` (same
   four events, same order) at `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/Program.cs:306-309`.

## Revision (2026-11-23)
Re-verified against current source. No decision changed: the inbox still resolves ON for a broker
transport, all seven service hosts still set `EnableInbox: true`, and the same five of the seven
hosts consume from the broker (ADC Notification and Store Identity call `AddBrokerMessaging` with no
consumers). What moved is the consumer inventory on two ADC hosts and the live-section anchors; older
Revision sections keep their original anchors and wording, including their "inventory unchanged"
statements, which were true when written.

1. **ADC Identity consumes a third event.** Beside `SpeakerLinkedToUser` and
   `SpeakerUnlinkedFromUser` (`MMCA.ADC/Source/Services/MMCA.ADC.Identity.Service/Program.cs:309-310`)
   it registers `TicketHolderInvited` (`:314`), which Engagement publishes when an organizer sends
   ticket invites (`:312-313`). The Decision lists it.
2. **ADC Engagement consumes six events, not four.** Its registrations moved out of `Program.cs`
   into `MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs` (wired at
   `Program.cs:222`). The original four sit at `:36-39`; `UserRegistered` (`:40-41`) listens on its
   own explicit endpoint, `adc-engagement-user-registered` (`:30`), because Conference already
   consumes `UserRegistered` on the default name and a shared queue would make the two services
   competing consumers (`:18-29`); `UserEmailVerified` is at `:42`. The Decision lists all six.
3. Anchors re-verified against current source: the ADC `EnableInbox` lines at
   `MMCA.ADC.Conference.Service/appsettings.json:71`, `MMCA.ADC.Engagement.Service/appsettings.json:83`
   and `MMCA.ADC.Notification.Service/appsettings.json:95` (Identity `:56` holds); Store Sales
   registrations at `MMCA.Store/Source/Services/MMCA.Store.Sales.Service/SalesBrokerConsumers.cs:25`,
   `:28` and `:31` (wired at `Program.cs:139`); Store Catalog registrations at
   `MMCA.Store/Source/Services/MMCA.Store.Catalog.Service/CatalogBrokerConsumers.cs:35`, `:39-40` and
   `:43` (wired at `Program.cs:110`). The other live anchors hold as written:
   `ConferenceBrokerConsumers.cs:34-35` and `:37`, and the three Store `EnableInbox` appsettings
   lines.

## Revision (2026-11-30)
MMCA.Common v1.324.0 (`MMCA.Common/CHANGELOG.md:13`, `:32`). The delivery guarantee is still
at-least-once-with-dedup, the inbox still lives in the consumer's own database and still resolves ON
for a broker transport. What changed is the unit of dedup: a message, before; a (message, handler)
pair, now.

1. **The key is (`MessageId`, `Consumer`).** `InboxMessage` gains a required `Consumer`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxMessage.cs:35`), mapped
   non-Unicode, 256 long, database default `''`
   (`.../Persistence/DbContexts/ApplicationDbContext.cs:769-773`), and the unique
   `IX_InboxMessages_MessageId` is replaced by the unique `IX_InboxMessages_MessageId_Consumer`
   (`:778-780`). The old index is dropped in the same migration rather than kept as an expand step,
   because it would reject a second handler's row for the same message (`:775-777`). A legacy row with
   an empty `Consumer` still means every handler of that message ran (`.../Inbox/EfInboxStore.cs:45`,
   read at `:116`), so existing rows keep deduplicating after the upgrade. Every relational source that
   holds the inbox needs a migration (`MMCA.Common/UPGRADING.md`, [1.324.0] section).
2. **The consumer name is stable by declaration.** `InboxConsumer.NameOf(handlerType)` returns the
   handler's `[InboxConsumerName]` value, else its full type name cut to 256 characters
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/InboxConsumer.cs:32-47`;
   `InboxConsumerNameAttribute.cs:25-28`, `MaxLength` 256). Renaming or moving a handler without the
   attribute reprocesses at most one redelivered message for it; the upgrade notes say to add the
   attribute with the old full name first.
3. **The consume loop checks and records per handler.** Both broker consumers share one loop
   (`.../Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs:33-83`, called from
   `IntegrationEventConsumer.cs:85` and `UpcastingIntegrationEventConsumer.cs:92`): a handler already
   recorded is skipped (`:53-57`), a throwing handler rethrows so the receive pipeline retries and
   redelivers (`:66-74`), and a handler that succeeded is recorded at once (`:79`). A redelivery after
   the second of two handlers failed therefore runs the second handler only.
4. **`ScopedIntegrationEventHandlerBase` stages its own row.** The base resolves the optional
   `IInboxRecorder` (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IInboxRecorder.cs:20`)
   from the scope it opens per delivery and calls `Stage` before `HandleScopedAsync`
   (`.../DomainEvents/ScopedIntegrationEventHandlerBase.cs:81-86`), so the subclass's first save on that
   scope commits the inbox row atomically with its own writes; the loop's later `RecordAsync` finds the
   row and writes nothing (`EfInboxStore.cs:63-67`). This closes, for these handlers, the crash window
   the Revision (2026-10-06) recorded as open. When the handler then fails or is cancelled, the base
   revokes the row in a fresh scope under a 5-second budget, so a multi-save handler that committed the
   row and then failed runs again on redelivery (`:96-103`, `:152-166`, budget at `:63`;
   `IInboxRecorder.RevokeAsync` at `IInboxRecorder.cs:40`). A failed revoke is logged at Error and never
   replaces the handler's exception.
5. **The recorder is inert outside a broker consume.** `EfInboxRecorder` is registered (scoped) only
   when the inbox is enabled (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:136-140`),
   and it stages or revokes only for the message and consumer of the current consume
   (`.../Persistence/Inbox/EfInboxRecorder.cs:41`, `:69`, `:81-84`), which the loop marks through an
   `AsyncLocal` (`InboxHandlerLoop.cs:61`; `.../Persistence/Inbox/InboxConsumeScope.cs:16-18`). The
   same handler classes run in-process through `DomainEventDispatcher`, and that path writes no inbox
   rows.
6. **`IInboxStore` is two members.** `IsProcessedAsync(messageId, consumer, cancellationToken)` and
   `RecordAsync(messageId, eventType, consumer, cancellationToken)`
   (`.../Persistence/Inbox/IInboxStore.cs:27`, `:40`); `AlreadyProcessedAsync`, `MarkProcessedAsync`,
   `TryBeginAsync`, `CompleteAsync` and `Abandon` are removed, so the staged-row lifecycle the Revision
   (2026-08-26) introduced on the consumer's scope is gone. `RecordAsync` still absorbs a concurrent
   duplicate by re-querying after a `DbUpdateException` and rethrows any other write failure
   (`EfInboxStore.cs:86-100`).
7. Handlers must still be idempotent: a crash between a handler's commit and its record (for a
   handler that does not save on its own scope, or saves to another source) still redelivers it once.
   Marked in place: the Decision's unique-index bullet and its narrowing note. The dated Revisions keep
   their wording.

## Revision (2026-12-03)
MMCA.Common v1.331.0. The per-handler key, the legacy-row rule, the staging by
`ScopedIntegrationEventHandlerBase` and the delivery guarantee are unchanged. What changed is the
number of round trips the consume path makes.

1. **One read per message.** `IInboxStore` is `GetProcessedConsumersAsync(messageId, ct)`, returning
   the set of consumer names already recorded for the message, plus `RecordAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs:28`, `:41`, the consume path documented at
   `:10-15`). `EfInboxStore` answers it with one query over the (`MessageId`, `Consumer`) index
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs:49-59`); the set may hold `""`, the legacy
   message-wide row, which still answers processed for every handler (`:45`). `NoOpInboxStore`
   returns an empty set (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/NoOpInboxStore.cs:12`).
2. **The loop checks the set in memory.** `InboxHandlerLoop` reads the set lazily when the first
   handler comes up, so a message with no handler touches no inbox, skips a handler the set names (or
   every handler when it holds the legacy row), and adds each handler it records to its local copy
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Consumers/InboxHandlerLoop.cs:51-65`, `:79`).
3. **`RecordAsync` re-reads only for a self-staging handler.** `EfInboxRecorder.Stage` flags the
   current `InboxConsumeScope` entry (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxRecorder.cs:36`, `:48`;
   `InboxConsumeScope.cs:46-47`), and `RecordAsync` checks for an existing row only when that flag is
   set, the one case where the handler's own save may already have committed it; every other handler
   is recorded with a single insert, and a concurrent duplicate is still absorbed by re-querying after
   the unique-index `DbUpdateException` (`EfInboxStore.cs:76-80`, `:99-114`). With k handlers a
   message costs about k + 1 round trips instead of up to three per handler (`IInboxStore.cs:14-15`).
4. **Breaking for an implementer of `IInboxStore`.** `IsProcessedAsync` is removed; no consumer
   repository implements the interface. Revision (2026-11-30) items 3 and 6 describe the earlier
   per-handler check and keep their wording.

## Revision (2026-12-06)
Re-verified against current source. No decision changed: the inbox still resolves ON for a broker
transport, the key is still (`MessageId`, `Consumer`), all seven service hosts still set
`EnableInbox: true`, and the same five of the seven hosts consume from the broker. What moved is
live-section text that had fallen behind the Revisions (2026-11-30) and (2026-12-03), one inventory
claim, and the anchors; older Revision sections keep their original anchors and wording.

1. **The Decision's narrowing note and the Trade-offs crash-window entry now describe the base's own
   staging as current.** The note said in the present tense that `ScopedIntegrationEventHandlerBase`
   handlers never carry the row and that `CompleteAsync` writes it after every handler; neither holds
   since v1.324.0. The base stages its row through `IInboxRecorder` in the scope it opens
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:76`,
   `:81-84`, before `HandleScopedAsync` at `:86`) and revokes it on failure (`:101`,
   `RevokeInboxRowAsync` at `:152`, budget at `:63`). The Trade-offs entry, which carried no marker,
   now says the same.
2. **The "Check before, record after" bullet's supersede marker gains a second marker.** Its "now"
   named `TryBeginAsync` and `CompleteAsync`, which no longer exist: `IInboxStore` is
   `GetProcessedConsumersAsync` plus `RecordAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/IInboxStore.cs:28`, `:41`),
   driven by `InboxHandlerLoop.RunAsync`
   (`.../Messaging/Consumers/IntegrationEventConsumer.cs:83-90`).
3. **Engagement does not use a named endpoint for `UserRegistered`.** The registration takes no
   endpoint argument (`MMCA.ADC/Source/Services/MMCA.ADC.Engagement.Service/EngagementBrokerConsumers.cs:30`);
   Engagement and Conference do not compete because each host receives on its own single queue
   (`:14-19`; `MessageBus:QueueName` `mmca-adc-engagement` at
   `MMCA.ADC.Engagement.Service/appsettings.json:100`). The Revision (2026-11-23) item 2 recorded the
   earlier named endpoint and keeps its wording.
4. **The per-handler index is the current schema in every service database.** All four ADC and all
   three Store migration projects carry an `*_InboxConsumerAndOutboxDeadLetters` migration that drops
   `IX_InboxMessages_MessageId` and creates `IX_InboxMessages_MessageId_Consumer`
   (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261130203959_InboxConsumerAndOutboxDeadLetters.cs:34-35`,
   `:94`; the ADC Engagement twin
   `MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Engagement/Migrations/20261130200528_InboxConsumerAndOutboxDeadLetters.cs:94`),
   so the Decision's migration inventory says so. The "Dedup is keyed on `MessageId`" Trade-offs
   entry notes the pair key (`.../Persistence/DbContexts/ApplicationDbContext.cs:999-1001`).
5. **The inbox and outbox settings also part on an explicit `true`.** Under `InProcess` an explicit
   `EnableOutbox=true` is honoured
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:166-168`),
   whereas an explicit `EnableInbox=true` resolves OFF (`:133-136`;
   `IsInboxEnabled => !MessageBusProviders.IsInProcess(Provider) && (EnableInbox ?? true)` at `:149`).
   The Status sentence that said they part only on an explicit `false` is corrected.
6. **`IntegrationEventConsumer<TEvent>` takes its `IServiceProvider` as a required parameter.** The
   Revision (2026-09-11) recorded it as optional, with omission restoring nothing; today it is a
   non-nullable constructor parameter documented as required (`IntegrationEventConsumer.cs:37-38`,
   `:44`), and `ConsumerOriginRestore.Apply` runs unconditionally (`:76`). That Revision keeps its
   wording.
7. **The Decision's opt-in lead and its MassTransit retry clause carry markers.** The lead sentence
   still called the inbox opt-in; it now notes that it resolves ON for any broker transport when
   unset (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:149`).
   The "Check before, record after" bullet's MassTransit retry/dead-letter clause now notes that
   retry, redelivery and dead-lettering belong to the framework receive pipeline
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:117-124`;
   MassTransit is excluded per ADR-118).
8. **An enabled but unused inbox costs two scoped registrations, not one.** `EfInboxStore`
   (`DependencyInjection.Messaging.cs:143`) and `EfInboxRecorder` (`:149`), plus a `TryAdd` of the
   system `TimeProvider` (`:153`); the Decision's note on ADC Notification and Store Identity says
   so. The Status sentence on where the inbox and outbox settings part now names the two cases
   exactly (explicit `false` under a broker, explicit `true` under `InProcess`;
   `MessageBusSettings.cs:149`, `:166-168`).
9. Anchors re-verified against current source: `EnsureOutboxAvailableForProvider` at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs:263-270`
   (called at `:80`) and the refusal text at `.../Messaging/MessageBusSettings.cs:165-172`
   (`EnableOutbox` at `:179`, `EnableInbox` at `:139`), both cited by the Status; the Rationale's
   `IsInboxEnabled` at `MessageBusSettings.cs:149`, early return at
   `DependencyInjection.Messaging.cs:72-75` and `NoOpInboxStore` at `:157` (`EfInboxStore` at `:143`,
   `EfInboxRecorder` at `:149`, `InboxDisabledWarningService` at `:162`, `ApplicationNamespace.Resolve`
   at `:90`); `ScopedIntegrationEventHandlerBase.cs:13-15` (own scope per delivery) and `:76`; the ADC
   `EnableInbox` lines at Identity `appsettings.json:55`, Conference `:68`, Engagement `:91` and
   Notification `:94`, and the Store lines at Sales `:56`, Catalog `:52` and Identity `:46`; ADC
   Identity `IdentityBrokerConsumers.cs:25-26` and `:30` (wired at `Program.cs:292`); ADC Conference
   `ConferenceBrokerConsumers.cs:25`, `:32` and `:36` (wired at `Program.cs:364`); ADC Engagement
   `EngagementBrokerConsumers.cs:26-31` (wired at `Program.cs:231`); Store Sales
   `SalesBrokerConsumers.cs:23`, `:26` and `:29` (wired at `Program.cs:140`); Store Catalog
   `CatalogBrokerConsumers.cs:24`, `:28` and `:31` (wired at `Program.cs:111`). In
   `ApplicationDbContext.cs`, `ConfigureInbox` is called at `:662` and defined at `:980`, the
   `Consumer` property at `:990`, the unique `IX_InboxMessages_MessageId_Consumer` at `:999-1001` and
   `IX_InboxMessages_ProcessedOn` at `:1006`.

## Revision (2026-12-08)
Re-verified against current source. No decision changed: the inbox row is still keyed on
(`MessageId`, `Consumer`) under a unique index, with a separate `ProcessedOn` index for the
retention purge. What moved is where the mapping lives: v1.340.0 split `ApplicationDbContext` into
partial files by concern (a moves-only split), and the inbox configuration is now in
`ApplicationDbContext.FrameworkTables.cs`, so no inbox anchor in `ApplicationDbContext.cs`
resolves any more. Older Revision sections keep their original anchors and wording.

1. Anchors re-verified against current source: `ConfigureInbox` is called at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.Model.cs:166`
   and defined at `.../Persistence/DbContexts/ApplicationDbContext.FrameworkTables.cs:138`; the
   `Consumer` property (required, `InboxConsumerNameAttribute.MaxLength`, non-Unicode, database
   default `''`) at `:148-152`, with its backfill comment at `:145-147`; the comment on keying the
   pair rather than `MessageId` alone at `:154-156`; the unique
   `IX_InboxMessages_MessageId_Consumer` at `:157-159` (also the anchor in the "Dedup is keyed on
   `MessageId`" Trade-offs entry); and `IX_InboxMessages_ProcessedOn` at `:163-164`.

## Revision (2026-12-18)
Re-verified against current source. The core decision is unchanged: the inbox still resolves ON for
a broker transport, the key is still (`MessageId`, `Consumer`), and the same five of the seven
service hosts consume from the broker. What moved is the retention window, two checks that run ahead
of the inbox, the broker naming text under Related, and the anchors; older Revision sections keep
their original anchors and wording.

1. **Inbox retention is its own setting.** Since v1.330.0 the purge window is
   `Inbox:RetentionDays`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/InboxSettings.cs:33`,
   default 30, `0` keeps rows forever), not `Outbox:RetentionDays`
   (`.../Persistence/Outbox/Administration/OutboxSettings.cs:77`, default 7). `InboxPosture`
   resolves it to `0` when `IsInboxEnabled` is false (`.../Persistence/Inbox/InboxPosture.cs:23-24`),
   and `OutboxCleanupService` reads that posture rather than the raw `EnableInbox` flag
   (`.../Persistence/Outbox/Administration/OutboxCleanupService.cs:74`, sweep at `:143-146`). No ADC
   or Store service `appsettings` file carries an `Inbox` section. The Decision's "Bounded
   retention" bullet says so.
2. **Retention is also a dedup horizon, enforced on both sides.** `BrokerReceivePipeline`
   dead-letters an event older than the horizon as `past-inbox-horizon`, with one Warning and before
   the consumer, the inbox or any handler runs
   (`.../Messaging/Consumers/BrokerReceivePipeline.cs:133-140`, rule at `:334-344`, reason at
   `:45`); an event with a default `DateOccurred` has no provable age and is let through (`:337`).
   `RepublishProcessedAsync` refuses a window starting before the horizon
   (`.../Persistence/Outbox/Administration/OutboxAdministration.cs:235-238`, `:346-349`).
   `Inbox:RetentionDays=0` turns both age checks off; with the inbox disabled the pipeline has no
   horizon and the republish is refused outright (`:232-233`). The Decision states the rule and the
   Trade-offs gain an entry for its cost.
3. **Origin verification precedes the inbox.** On a host that enforces origin signing, a message
   whose origin does not verify is dead-lettered as `origin-unverified` before the horizon check, so
   no handler runs and no inbox row is written (`BrokerReceivePipeline.cs:125-131`). This qualifies
   the Revision (2026-09-11)'s "an older publisher keeps working": it holds there for a message that
   carries no user, role, permission or tenant, which has nothing to verify
   (`.../Messaging/OriginSigning/OriginSigner.cs:106-109`).
   [ADR-150](150-authenticated-origin-on-background-hops.md) owns that design and is linked under
   Related.
4. **The Revision (2026-09-07)'s endpoint-prefix rule no longer applies.**
   `MessageBus:EndpointPrefix` and `MessageBus:PreserveDefaultEndpointNames` were removed in
   v1.316.0 (`MMCA.Common/UPGRADING.md:605`, `:635`), so there is no prefix to pin. Each host
   receives on one queue, `MessageBus:QueueName` or a name derived from its application name
   (`.../Messaging/MessageBusSettings.cs:72`, `DependencyInjection.Messaging.cs:99`). Among broker
   entities, `Application:Namespace` prefixes topics only, not queues
   (`.../Messaging/Broker/BrokerNaming.cs:36-41`, `:53`), and it is mandatory on a broker host
   (`DependencyInjection.Messaging.cs:92-94`, throw at `:304-315`). That Revision's statement that
   the inbox is keyed per consumer endpoint is also not the current key, which is (`MessageId`,
   `Consumer`). The ADR-135 entry under Related is corrected.
5. Anchors re-verified against current source: in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Messaging.cs`,
   `EnsureOutboxAvailableForProvider` at `:282-289` (called at `:83`), the in-process early return
   at `:75-78`, the `BrokerReceivePipeline` registration at `:125-135`, `EfInboxStore` at `:162`,
   `EfInboxRecorder` at `:168`, the `TimeProvider` `TryAdd` at `:172`, `NoOpInboxStore` at `:176`
   and `InboxDisabledWarningService` at `:181`; ADC Conference consumers wired at `Program.cs:368`,
   Store Sales at `Program.cs:154` and Store Catalog at `Program.cs:112`; and the `ConfigureInbox`
   call the Revision (2026-12-08) records, now at
   `.../Persistence/DbContexts/ApplicationDbContext.Model.cs:173` (its definition at
   `ApplicationDbContext.FrameworkTables.cs:138` holds).

## Revision (2026-12-24)
MMCA.Common v1.354.0. The key, the store and the one-save path are unchanged. What changes is a handler whose scope
writes to more than one database.

1. **The inbox's database is written last.** The databases of a scope are saved, and committed, one after the
   other. The row could be durable before the handler's other databases were, so a crash in between marked the
   message as handled and lost the rest. A context that holds an inbox row now goes last in both orders
   (`ScopedContextSet.cs:55-61`; the save loop at `UnitOfWorkSaver.cs:46-53`, the commit at
   `TransactionRunner.cs:196-199`, all in
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/`). A crash before it leaves
   the message unmarked, and the redelivery runs the handler again over what the crash left behind.
2. **Two writes stay outside the promise**
   (`MMCA.Common/Source/Core/MMCA.Common.Application/DomainEvents/ScopedIntegrationEventHandlerBase.cs:55-66`).
   - *A second save.* The first save of the scope marks the message. A handler that saves more than once does it
     inside `IUnitOfWork.ExecuteInTransactionAsync`. A save after `RequestExplicitKeyInsert` counts as several.
   - *A database reached through a domain event* that an aggregate in the inbox's own database raised. The event is
     handled only once that database, row included, is written. With the outbox on, its outbox row brings it back
     after the lease, as long as the event's handler saves its own work. With the outbox off nothing does.
3. **Commit order.** [ADR-107](107-transaction-execution-contract.md) records the same rule for the unit of work.
4. **The publisher's origin without a broker.** The Revision (2026-09-11) restores the publisher's tenant, principal
   and correlation id from the message headers. An event handled in the process that published it has no message and
   no inbox row, and a handler's own scope had no tenant there during a web request. The dispatch now hands the
   publishing scope's tenant and correlation id to that scope, so a `ScopedIntegrationEventHandlerBase` handler runs
   under the publisher's tenant on every transport (`ScopedIntegrationEventHandlerBase.cs:20-27`). The mechanism is in
   the Revision (2026-12-24) of [ADR-003](003-outbox-dual-dispatch.md) on v1.354.0.
