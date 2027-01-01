# ADR-126: Event Sourcing Is Not Adopted

## Status
Accepted (2026-09-22) **as a documented rejection**. Nothing ships with this record: no event store,
no stream table, no projection host, no new package. What ships is the reason event sourcing was
weighed and dropped, the alternative weighed with it, and the one condition that would make it right
to revisit. The current-state persistence model recorded in [ADR-003](003-outbox-dual-dispatch.md),
[ADR-005](005-soft-delete-vs-erasure.md) and [ADR-075](075-audit-trail.md) remains the accepted
mechanism. Revised 2026-10-01: citations re-anchored. Revised 2026-10-06: the ADR-075 history claim
is scoped to opted-in entities, with retention purging only where the host runs the scheduler. Revised 2026-10-07: the rationale acknowledges ADC's append-only points ledger and why it
is not event sourcing, and the Marten rejection separates framework PostgreSQL support (ADR-113)
from production, where no deployment runs a PostgreSQL server. Revised 2026-10-21: anchors refreshed after Common and ADC source commits moved the outbox, inbox, provider and snapshot lines. Revised 2026-10-26: anchors refreshed after Common source commits on 2026-10-25 moved the PostgreSQL provider pin and reference lines. Revised 2026-10-28: anchors refreshed after the Common output-cache Redis reference (#615) moved the PostgreSQL provider reference line. Revised 2026-11-23: anchors refreshed after Common and ADC source commits moved the soft-delete, save-identity, outbox, provider-pin and snapshot lines. Revised 2026-12-06: the dispatcher is no longer described as making only one decision, the outbox-duplication rationale is scoped to the events that actually get an outbox row (a local event nothing handles gets none), and anchors are refreshed after Common and ADC source commits moved them. Revised 2026-12-08: the Related entry for ADR-086 now records that its deferral was resolved for single-aggregate state by ADR-143, and anchors are refreshed after `ApplicationDbContext` was split into partial classes by concern and Common package-pin and `OutboxProcessor` file-split commits moved them. Revised 2026-12-18: anchors refreshed after the Common December security commit (#886) moved the PostgreSQL provider reference line. Revised 2027-01-01: the rationale names Store's `StockMovement` history as another append-only record kept beside current-state rows and says why it is not event sourcing, and the audit-history rationale records that the ADR-075 trail does not cover Store's checkout and cancellation stock changes.

## Context
Event sourcing keeps an append-only log of the facts that happened to an aggregate and treats that log
as the system of record. Current state becomes a fold over the log, a "state as of" question is that
fold truncated at a point in time, and every read model becomes a projection. It is the alternative
most often proposed against the persistence model these repositories use, because from the outside the
codebase looks halfway there already: aggregates raise domain events, those events are persisted, and
a background processor replays them to consumers. The resemblance is superficial, and saying exactly
why is most of this record.

An aggregate here is a **current-state row**. `AuditableBaseEntity<TIdentifierType>` is the base every
aggregate root and child entity derives from, and it carries the state, the audit fields and the concurrency
token on the row itself (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs`,
`IsDeleted`, `CreatedOn`). Deletion is a flag rather than a fact appended to a log: `Delete()` sets `IsDeleted
= true`, and a global query filter hides the row from every normal read
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`).
The audit fields are stamped during the save, from the identity the caller passed in: the save records it
(`.../DbContexts/ApplicationDbContext.cs`, set at `ApplicationDbContext.SaveChanges.cs`) and the audit
interceptor reads it back
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`).
ADC's `LivePoll` is representative, an aggregate root holding its own current status
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs`).

The events those aggregates raise are **notifications, not the record**. `IDomainEvent` is documented
as something meaningful that happened inside the aggregate boundary, dispatched after successful
persistence (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IDomainEvent.cs`). The
dispatcher's decisions are about delivery, never about state: whether an event is also an integration
event cross-module handlers should see
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`), which
it first upcasts from a retired contract version ([ADR-090](090-event-upcaster-registration.md)),
and whether a local event has any handler in this host at all. What those
events get is delivery durability, not history. An `OutboxMessage` row carries the serialized payload
and the stored event identity
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs`, the
identity), the table is mapped on every relational source
(`.../DbContexts/ApplicationDbContext.FrameworkTables.cs`, and per service database in ADC at
`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/SQLServerDbContextModelSnapshot.cs`),
the processor drains it
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs`),
and the consume edge de-duplicates it
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs`). A
processed outbox row is a delivered message; nothing reads it back and no code path rebuilds state
from one.

## Decision
Do not adopt event sourcing. Aggregates stay current-state EF rows that raise domain events for
notification, carry audit fields, and soft-delete. No repository gains an event store, a per-aggregate
stream, a projection layer or a rehydration path. The rejection is recorded rather than left implicit
because the absence is otherwise unreadable: a reader who sees domain events, a persisted event
payload and a replaying background processor has every ingredient of event sourcing in view, and no
statement anywhere that the combination was declined.

## Rationale
- **No workload asks the question event sourcing answers.** Neither ADC nor MMCA.Store has an
  aggregate whose state must be rebuilt by replaying its history, or that answers a
  "state as of" query. Engagement data is a live tally read as it stands, and Store's order flow
  answers questions about the order as it is now
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs`).
  Some records are append-only, and two examples show why that is not enough. The first is
  Engagement's points ledger:
  `PointsEntry` is append-only, with no mutators, so a total is the sum of its entries
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/PointsEntry.cs`), the one
  write that does move a total being the soft delete or erasure of an entry. That is not
  event sourcing: each entry is its own current-state aggregate row, not an event replayed to rebuild
  some other aggregate, and the total is a query over the rows the soft-delete filter leaves visible
  rather than a fold into a rehydrated state. Nor does it meet the revisit trigger below: it is marked
  `IAuditedEntity` because it decides a prize-bearing leaderboard, so that the append-only
  rule can be proven rather than asserted, and the [ADR-075](075-audit-trail.md) trail
  answers that need without a replayable stream.
- **Store's stock history is a table beside the state, not the source of it.** The second example is
  `StockMovement`, one permanent row per change of a stock level with its kind, quantity change,
  quantity after, reason and order number
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/StockMovement.cs`). It has no
  mutators and its `Delete()` always refuses. It is still not event sourcing, because the current level
  is stored in `InventoryItem.AvailableQuantity`
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/InventoryItem.cs`) and no code
  rebuilds it from the rows. Staff changes set the quantity and add the row on the aggregate
  (`RecordMovement`). Checkout and cancellation update the quantity in SQL first, then write rows from
  the resulting level in the caller's transaction
  (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Inventory/InventoryAllocationService.cs`,
  `RecordAsync`). The one read over the table, `GetStockMovementsHandler`, returns a page of rows and
  takes no "as of" time. Nor does the table meet the revisit trigger below: staff read it as a list, and
  a history table answers that without an event store.
- **The per-aggregate log would duplicate the outbox.** The facts an aggregate would append to its
  stream are the events it already serializes into `OutboxMessages` on a relational source with the
  outbox on (every integration event, and every local event the host may handle; under the default
  dispatcher a local event the host has no registered handler for gets no row, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`, `NeedsOutboxRow`; with no outbox table or the outbox off, every event is dispatched
  in-process and none gets a row), and the outbox does not go
  away, because it exists for at-least-once delivery rather than for history. The result is two durable
  copies of the same fact with two retention policies and two ways to disagree.
- **It is a second persistence model, not a swap.** An event-sourced aggregate needs an append path, a
  rehydration path, a snapshot policy and a projection layer for every read an EF query answers today.
- **The history actually asked for is already answered, more cheaply.** "Who changed this and when" is
  the audit fields plus [ADR-075](075-audit-trail.md)'s field-level change history, committed in the
  same transaction as the change for entities marked `IAuditedEntity` and purged after the configured
  retention window only where the host also runs the scheduler; "where did this row go" is soft
  delete. The trail sees only what passes through the change tracker, so for Store's stock levels it
  misses checkout and cancellation, which move the quantity with `ExecuteUpdateAsync`; there the
  permanent answer is the `StockMovement` table, from the `Opening` row each stock record starts with.
  Its rows say when and for which order, and their `CreatedBy` names the user only when one was signed
  in: a write with no signed-in user is stamped 0, which `GetStockMovementsHandler` returns as no user.
  And [ADR-005](005-soft-delete-vs-erasure.md) commits to anonymizing personal data on request, which an
  immutable system of record turns into a rewrite rather than an update.

## Trade-offs
- **A late adoption costs more than an early one.** The module that eventually needs a stream converts
  an aggregate that already has production data, deployed migrations and reads written as EF queries.
- **Some history is genuinely unrecoverable.** Intermediate states between two saves are gone, and the
  outbox is a delivery buffer with a retention window rather than a partial event log to read later.
- **The rejection relies on the trigger being noticed.** No gate asks for a second look at this
  record when an aggregate grows a history table, which is the shape a real requirement for history takes on its first day. Store's
  `StockMovement` is such a table. The fitness test that reacts to it, `CascadeSoftDeleteConventionTests`
  (`MMCA.Store/Tests/Architecture/MMCA.Store.Architecture.Tests/Domain/CascadeSoftDeleteConventionTests.cs`),
  asks whether children are deleted with their root, and `InventoryItem` is exempt there because its
  history must outlive it. Nothing ties the table to the revisit trigger.

## Alternatives rejected
- **Marten on PostgreSQL, weighed 2026-09-22 and rejected.** Marten is the credible .NET event store
  and the specific option this record weighed. It was dropped on two grounds rather than on taste. It
  requires PostgreSQL. The framework already supports PostgreSQL as an engine
  ([ADR-113](113-postgresql-as-a-first-class-engine.md), `MMCA.Common/Directory.Packages.props`), and the provider ships in every consumer as a direct
  dependency of `MMCA.Common.Infrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj`), but no
  production deployment runs a PostgreSQL server and no production entity routes to a
  non-SQL-Server engine ([ADR-018](018-polyglot-persistence.md)). So Marten would add no engine to the
  framework, but it would add a deployed PostgreSQL server for the adopting module's database
  ([ADR-006](006-database-per-service.md)). And its own outbox and projection machinery would sit beside
  [ADR-003](003-outbox-dual-dispatch.md)'s outbox and [ADR-021](021-consumer-inbox-idempotency.md)'s
  inbox rather than replace them, leaving two delivery mechanisms with two dead-letter destinations.
- **A hand-written append-only event table over the existing SQL Server sources.** Cheaper to start and
  worse to finish: it is the outbox schema again with a different retention rule, and projection
  rebuilds, stream versioning and snapshots would be written here rather than consumed.
- **Event sourcing for one aggregate now, to build the muscle.** The aggregate would be chosen for
  convenience rather than need, and a projection layer kept alive by the intent to use it later rots.

## When to revisit
Revisit when **an aggregate acquires a business requirement for full replayable history or temporal
queries**: a financial ledger whose every movement must be reconstructible, or a regulatory transition
log that the audit fields of [ADR-075](075-audit-trail.md) cannot satisfy because the obligation is the
sequence itself rather than the last writer. A wish for more reporting history is not the trigger, and
neither is a desire to audit changes, which is already answered.

When the trigger is met, **adopt event sourcing for that one module only, never system-wide**. Each
module already owns its own database and outbox ([ADR-006](006-database-per-service.md)), so an
event-sourced module is contained behind the same module contract rather than a persistence migration
for the workspace. Every other module keeps the current-state row.

## Revision (2026-10-01)
No decision or rationale changed. The code references in this ADR were re-checked against the source.

## Revision (2026-10-06)
No decision changed.
- The audit-history rationale is scoped: ADR-075 field-level history covers only entities marked
  `IAuditedEntity` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditedEntity.cs`), is
  opt-in (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs`)
  and is purged after a retention window (90 days by default) only when the host also runs the
  scheduler (`AddScheduledJobs` plus `Scheduler:Enabled`); without it the value is inert and the table
  grows. ADC's `LivePoll` is not marked.
- Audit stamping is attributed to the interceptor reading the identity the save records, not to the
  save method itself.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The decision (event sourcing not adopted) and the revisit trigger
are unchanged; two rationale statements were made precise and six body anchors re-pointed, after
source commits on 2026-10-07 shifted the lines they cited.
1. The "no workload asks for replayable history" rationale now names ADC Engagement's `PointsEntry`,
   an append-only ledger whose total is the sum of its entries
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/PointsEntry.cs`), with
   soft delete or erasure as the one write that moves a total, and states why it is not
   event sourcing (each entry is a current-state aggregate row, not an event replayed to rebuild
   another aggregate) and why it does not meet the revisit trigger: it is marked `IAuditedEntity` so the append-only rule can be proven, which the ADR-075 trail already answers.
2. The Marten rejection no longer says PostgreSQL is absent here. The framework supports it as an
   engine ([ADR-113](113-postgresql-as-a-first-class-engine.md), `MMCA.Common/Directory.Packages.props`), and the provider ships transitively in every consumer
   through `MMCA.Common.Infrastructure.csproj`, but no production deployment runs a PostgreSQL
   server and no production entity routes to a non-SQL-Server engine
   ([ADR-018](018-polyglot-persistence.md)). Marten would add a deployed PostgreSQL server for the
   adopting module, not a new framework engine.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the revisit
trigger are unchanged. The ADC `OutboxMessages` table still exists per service database, and the PostgreSQL
provider is still a direct dependency of `MMCA.Common.Infrastructure`.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the revisit
trigger are unchanged, and the PostgreSQL provider is still pinned centrally and referenced unconditionally by
`MMCA.Common.Infrastructure`.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the revisit
trigger are unchanged, and the PostgreSQL provider is still pinned centrally and referenced unconditionally by
`MMCA.Common.Infrastructure`.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the revisit
trigger are unchanged: aggregates are still current-state rows that soft-delete, the outbox is still mapped
per relational source and per ADC service database, and the PostgreSQL provider is still pinned centrally and
referenced unconditionally by `MMCA.Common.Infrastructure`.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision (event sourcing not adopted) and the revisit trigger
are unchanged: aggregates are still current-state rows that soft-delete, the outbox is still mapped per
relational source and per ADC service database, and the PostgreSQL provider is still pinned centrally
and referenced unconditionally by `MMCA.Common.Infrastructure`. Two statements were made precise and
the body anchors re-pointed.
1. The dispatcher no longer reads as making one decision. It routes an event to cross-module handlers
   when it is also an integration event
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`),
   upcasting a retired contract first ([ADR-090](090-event-upcaster-registration.md)), and it
   answers whether a local event has any handler in the host. All three are delivery
   decisions; none reads or rebuilds state, so the "notifications, not the record" point stands.
2. The outbox-duplication rationale is scoped. Rows are written only on a relational source with the
   outbox on
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`);
   otherwise every event, integration events included, is dispatched in-process with no row. Where rows are written, an integration event always gets one, and under the default
   `DomainEventDispatcher` a local event the host has no registered handler for gets none
   (`NeedsOutboxRow`); any other dispatcher keeps a row for every local event, and
   the handler check is conservative, answering yes when the container cannot tell or an open-generic
   handler is registered
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs`). The rejection is unaffected: the events a stream would hold are still the ones the outbox
   already serializes.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the revisit
trigger are unchanged: aggregates are still current-state rows that soft-delete, the outbox is still mapped
per relational source and per ADC service database, and the PostgreSQL provider is still pinned centrally and
referenced unconditionally by `MMCA.Common.Infrastructure`. The Related entry for ADR-086 was corrected.
`ApplicationDbContext` was split into partial classes by concern, Common package-pin commits (#868, #876)
touched the PostgreSQL provider pin, and a source-file length split (#870) moved the `OutboxProcessor`
declaration.
1. ADR-086 is no longer simply "recorded rather than built". Its deferral was revisited on 2026-11-12
   and resolved for flow state that fits one aggregate by the behaviour-only primitive of
   [ADR-143](143-process-manager-primitive.md)
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs`, adopted by MMCA.Store's `Order` at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs`); only workflow state
   that fits no aggregate stays deferred. The Related list now says so and links ADR-143. The
   primitive is itself a current-state aggregate row, so it does not touch this rejection.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the revisit
trigger are unchanged: aggregates are still current-state rows that soft-delete, the outbox is still mapped
per relational source and per ADC service database, and the PostgreSQL provider is still pinned centrally and
referenced unconditionally by `MMCA.Common.Infrastructure`.
1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision (event sourcing not adopted) and the revisit trigger
are unchanged: aggregates are still current-state rows. The rationale now accounts for the permanent
stock history that MMCA.Store keeps.
1. Engagement's `PointsEntry` is no longer the only append-only record named. Store's `StockMovement`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Inventory/StockMovement.cs`) keeps one
   permanent row per stock change beside `InventoryItem`, whose `AvailableQuantity` stays the stored
   state. Stock records that existed before the table start from a single `Opening` row holding the
   quantity at migration time
   (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Sales/Migrations/20261229020924_AddStoreOperations.cs`),
   so the rows cannot reconstruct anything earlier.
2. The audit-history rationale is scoped again. `InventoryItem` is marked `IAuditedEntity`, but the
   [ADR-075](075-audit-trail.md) trail does not see the SQL updates that checkout and cancellation make
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Infrastructure/Inventory/InventoryAllocationService.cs`,
   `DecrementAsync` and `IncrementAsync`), and the Sales host purges it after
   `AuditTrail:RetentionDays`. The stock history is not purged, but a checkout or cancellation row
   written with no signed-in user names only the order.
3. The Trade-offs entry on history tables names `StockMovement` as the existing example, and says that
   the cascade soft-delete fitness test exempts its owner without tying the table to the revisit
   trigger.

## Related
[ADR-003](003-outbox-dual-dispatch.md) (at-least-once delivery of domain events, the mechanism a
per-aggregate event log would duplicate rather than replace),
[ADR-021](021-consumer-inbox-idempotency.md) (the consume-edge inbox that makes redelivery safe),
[ADR-054](054-saga-compensation-and-reconciliation.md) (choreographed compensation, why cross-boundary
consistency needs no shared stream), [ADR-086](086-process-manager-deferred.md) (the companion record
on a coordinator's state: still deferred for workflow state that fits no aggregate),
[ADR-143](143-process-manager-primitive.md) (the process-manager primitive that resolved ADR-086 for
state that fits one aggregate, keeping that state as a current-state row rather than a stream),
[ADR-005](005-soft-delete-vs-erasure.md) (soft delete, and the erasure obligation an immutable log
would conflict with), [ADR-075](075-audit-trail.md) (same-transaction field-level change history),
[ADR-006](006-database-per-service.md) (why a future adoption can be scoped to one module),
[ADR-018](018-polyglot-persistence.md) (the engines actually deployed, and the cost of adding one).
