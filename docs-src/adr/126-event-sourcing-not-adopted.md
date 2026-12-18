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
from production, where no deployment runs a PostgreSQL server. Revised 2026-10-21: anchors refreshed after Common and ADC source commits moved the outbox, inbox, provider and snapshot lines. Revised 2026-10-26: anchors refreshed after Common source commits on 2026-10-25 moved the PostgreSQL provider pin and reference lines. Revised 2026-10-28: anchors refreshed after the Common output-cache Redis reference (#615) moved the PostgreSQL provider reference line. Revised 2026-11-23: anchors refreshed after Common and ADC source commits moved the soft-delete, save-identity, outbox, provider-pin and snapshot lines. Revised 2026-12-06: the dispatcher is no longer described as making only one decision, the outbox-duplication rationale is scoped to the events that actually get an outbox row (a local event nothing handles gets none), and anchors are refreshed after Common and ADC source commits moved them. Revised 2026-12-08: the Related entry for ADR-086 now records that its deferral was resolved for single-aggregate state by ADR-143, and anchors are refreshed after `ApplicationDbContext` was split into partial classes by concern and Common package-pin and `OutboxProcessor` file-split commits moved them. Revised 2026-12-18: anchors refreshed after the Common December security commit (#886) moved the PostgreSQL provider reference line.

## Context
Event sourcing keeps an append-only log of the facts that happened to an aggregate and treats that log
as the system of record. Current state becomes a fold over the log, a "state as of" question is that
fold truncated at a point in time, and every read model becomes a projection. It is the alternative
most often proposed against the persistence model these repositories use, because from the outside the
codebase looks halfway there already: aggregates raise domain events, those events are persisted, and
a background processor replays them to consumers. The resemblance is superficial, and saying exactly
why is most of this record.

An aggregate here is a **current-state row**. `AuditableBaseEntity<TIdentifierType>` is the base every
aggregate root and child entity derives from, and it carries the state, the audit fields and the
concurrency token on the row itself
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:13`, `IsDeleted` at `:20`,
`CreatedOn` at `:25`). Deletion is a flag rather than a fact appended to a log: `Delete()` sets
`IsDeleted = true` at `:79`, and a global query filter hides the row from every normal read
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs:18`, the filter applied at `:30`).
The audit fields are stamped during the save, from the identity the caller passed in: the save records
it (`.../DbContexts/ApplicationDbContext.cs:181`, set at `ApplicationDbContext.SaveChanges.cs:22`) and the audit interceptor reads it back
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs:66`). ADC's `LivePoll` is representative, an aggregate root
holding its own current status
(`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/LivePolls/LivePoll.cs:17`, the status
at `:29`).

The events those aggregates raise are **notifications, not the record**. `IDomainEvent` is documented
as something meaningful that happened inside the aggregate boundary, dispatched after successful
persistence (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IDomainEvent.cs:7`). The
dispatcher's decisions are about delivery, never about state: whether an event is also an integration
event cross-module handlers should see
(`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs:74`), which
it first upcasts from a retired contract version ([ADR-090](090-event-upcaster-registration.md), `:76`),
and whether a local event has any handler in this host at all (`:98`). What those
events get is delivery durability, not history. An `OutboxMessage` row carries the serialized payload
and the stored event identity
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/OutboxMessage.cs:14`, the
identity at `:48`), the table is mapped on every relational source
(`.../DbContexts/ApplicationDbContext.FrameworkTables.cs:69`, and per service database in ADC at
`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Conference/Migrations/SQLServerDbContextModelSnapshot.cs:1694`),
the processor drains it
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Outbox/Processing/OutboxProcessor.cs:54`),
and the consume edge de-duplicates it
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Inbox/EfInboxStore.cs:33`). A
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
  aggregate that needs replayable per-aggregate history or a "state as of" query. Engagement data is a
  live tally read as it stands, and Store's order flow answers questions about the order as it is now
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Application/LivePolls/UseCases/GetPollResults/GetPollResultsHandler.cs:24`).
  The nearest shape is Engagement's points ledger: `PointsEntry` is append-only, with no mutators, so
  a total is the sum of its entries
  (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/PointsEntry.cs:10-11`), the one
  write that does move a total being the soft delete or erasure of an entry (`:24-25`). That is not
  event sourcing: each entry is its own current-state aggregate row, not an event replayed to rebuild
  some other aggregate, and the total is a query over the rows the soft-delete filter leaves visible
  rather than a fold into a rehydrated state. Nor does it meet the revisit trigger below: it is marked
  `IAuditedEntity` (`:29`) because it decides a prize-bearing leaderboard, so that the append-only
  rule can be proven rather than asserted (`:22-23`), and the [ADR-075](075-audit-trail.md) trail
  answers that need without a replayable stream.
- **The per-aggregate log would duplicate the outbox.** The facts an aggregate would append to its
  stream are the events it already serializes into `OutboxMessages` on a relational source with the
  outbox on (every integration event, and every local event the host may handle; under the default
  dispatcher a local event the host has no registered handler for gets no row,
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:283`,
  `NeedsOutboxRow` at `:339`; with no outbox table or the outbox off, every event is dispatched
  in-process and none gets a row, `:319-324`), and the outbox does not go
  away, because it exists for at-least-once delivery rather than for history. The result is two durable
  copies of the same fact with two retention policies and two ways to disagree.
- **It is a second persistence model, not a swap.** An event-sourced aggregate needs an append path, a
  rehydration path, a snapshot policy and a projection layer for every read an EF query answers today.
- **The history actually asked for is already answered, more cheaply.** "Who changed this and when" is
  the audit fields plus [ADR-075](075-audit-trail.md)'s field-level change history, committed in the
  same transaction as the change for entities marked `IAuditedEntity` and purged after the configured
  retention window only where the host also runs the scheduler; "where did this row go" is soft
  delete. And
  [ADR-005](005-soft-delete-vs-erasure.md) commits to anonymizing personal data on request, which an
  immutable system of record turns into a rewrite rather than an update.

## Trade-offs
- **A late adoption costs more than an early one.** The module that eventually needs a stream converts
  an aggregate that already has production data, deployed migrations and reads written as EF queries.
- **Some history is genuinely unrecoverable.** Intermediate states between two saves are gone, and the
  outbox is a delivery buffer with a retention window rather than a partial event log to read later.
- **The rejection relies on the trigger being noticed.** No gate fires when an aggregate quietly grows
  a status-history table, which is the shape a real requirement for history takes on its first day.

## Alternatives rejected
- **Marten on PostgreSQL, weighed 2026-09-22 and rejected.** Marten is the credible .NET event store
  and the specific option this record weighed. It was dropped on two grounds rather than on taste. It
  requires PostgreSQL. The framework already supports PostgreSQL as an engine
  ([ADR-113](113-postgresql-as-a-first-class-engine.md),
  `MMCA.Common/Directory.Packages.props:107`), and the provider ships in every consumer as a direct
  dependency of `MMCA.Common.Infrastructure`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:69`), but no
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
No decision or rationale changed. Two citations were re-anchored: the soft-delete global query filter
now points at `ApplySoftDeleteFilters` (`.../DbContexts/ApplicationDbContext.cs:454`, the filter at
`:466`), and the outbox processor at its class declaration (`.../Outbox/Processing/OutboxProcessor.cs:57`).

## Revision (2026-10-06)
No decision changed.
- The audit-history rationale is scoped: ADR-075 field-level history covers only entities marked
  `IAuditedEntity` (`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditedEntity.cs:34`), is
  opt-in (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/AuditTrail/AuditTrailSettings.cs:26`)
  and is purged after a retention window (`:38`, 90 days by default) only when the host also runs the
  scheduler (`AddScheduledJobs` plus `Scheduler:Enabled`); without it the value is inert and the table
  grows (`:33-35`). ADC's `LivePoll` is not marked.
- Audit stamping is attributed to the interceptor reading the identity the save records, not to the
  save method itself.
- Anchors re-verified against current source; the soft-delete filter (`:453`, `:465`), outbox mapping
  (`:667`), `EventType` (`:40`), save (`:194`) and `OutboxProcessor` (`:53`) citations moved.

## Revision (2026-10-07)
Re-verified against current source. The decision (event sourcing not adopted) and the revisit trigger
are unchanged; two rationale statements were made precise and six body anchors re-pointed, after
source commits on 2026-10-07 shifted the lines they cited.
1. The "no workload asks for replayable history" rationale now names ADC Engagement's `PointsEntry`,
   an append-only ledger whose total is the sum of its entries
   (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Domain/Points/PointsEntry.cs:12`), with
   soft delete or erasure as the one write that moves a total (`:26-27`), and states why it is not
   event sourcing (each entry is a current-state aggregate row, not an event replayed to rebuild
   another aggregate) and why it does not meet the revisit trigger: it is marked `IAuditedEntity`
   (`:31`) so the append-only rule can be proven (`:24-25`), which the ADR-075 trail already answers.
2. The Marten rejection no longer says PostgreSQL is absent here. The framework supports it as an
   engine ([ADR-113](113-postgresql-as-a-first-class-engine.md),
   `MMCA.Common/Directory.Packages.props:63`), and the provider ships transitively in every consumer
   through `MMCA.Common.Infrastructure.csproj:47`, but no production deployment runs a PostgreSQL
   server and no production entity routes to a non-SQL-Server engine
   ([ADR-018](018-polyglot-persistence.md)). Marten would add a deployed PostgreSQL server for the
   adopting module, not a new framework engine.
3. Anchors re-verified against current source: `ApplySoftDeleteFilters`
   (`.../DbContexts/ApplicationDbContext.cs:454`, the filter at `:466`), the `OutboxMessages` table
   mapping in `ConfigureOutbox` (`:668`), `OutboxProcessor` class declaration
   (`.../Outbox/Processing/OutboxProcessor.cs:56`), `EfInboxStore` class declaration
   (`.../Persistence/Inbox/EfInboxStore.cs:41`), and ADC's `OutboxMessages` table mapping
   (`SQLServerDbContextModelSnapshot.cs:1590`). The earlier values `:453`, `:465`, `:667`, `:53`,
   `EfInboxStore.cs:38` and snapshot `:1589` (and the 2026-10-01 `:57`) are superseded by these;
   `EventType` (`OutboxMessage.cs:40`) and the save (`ApplicationDbContext.cs:194`) hold.

## Revision (2026-10-21)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the
revisit trigger are unchanged; four body anchors moved after source commits shifted the lines they
cited. The ADC `OutboxMessages` table still exists per service database, and the PostgreSQL provider
is still a direct dependency of `MMCA.Common.Infrastructure`.
1. Anchors re-verified against current source: ADC's `OutboxMessages` table mapping
   (`SQLServerDbContextModelSnapshot.cs:1596`, previously `:1590`, which now holds the
   `IX_OutboxMessages_Pending` index), `OutboxProcessor` class declaration
   (`.../Outbox/Processing/OutboxProcessor.cs:58`, previously `:56`), `EfInboxStore` class declaration
   (`.../Persistence/Inbox/EfInboxStore.cs:43`, previously `:41`), and the Npgsql provider reference
   (`MMCA.Common.Infrastructure.csproj:50`, previously `:47`). `MMCA.Common/Directory.Packages.props:63`
   holds.

## Revision (2026-10-26)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the
revisit trigger are unchanged, and the PostgreSQL provider is still pinned centrally and referenced
unconditionally by `MMCA.Common.Infrastructure`; two body anchors in the Marten rejection moved after
Common source commits on 2026-10-25 shifted the lines they cited.
1. Anchors re-verified against current source: the `Npgsql.EntityFrameworkCore.PostgreSQL` version pin
   (`MMCA.Common/Directory.Packages.props:64`, previously `:63`, which now holds the end of its
   explanatory comment) and the unconditional provider reference
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:43`,
   previously `:50`, which now holds the comment for the `MassTransit.SqlTransport.PostgreSQL` broker
   reference).

## Revision (2026-10-28)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the
revisit trigger are unchanged, and the PostgreSQL provider is still pinned centrally and referenced
unconditionally by `MMCA.Common.Infrastructure`; one body anchor in the Marten rejection moved after a
Common source commit on 2026-10-26 added the output-cache Redis reference above it.
1. Anchors re-verified against current source: the unconditional provider reference
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:47`, its
   ADR-113 comment at `:44-46`; previously `:43`, which now holds the
   `Microsoft.EntityFrameworkCore.SqlServer` reference). The `MassTransit.SqlTransport.PostgreSQL`
   broker comment the 2026-10-26 revision placed at `:50` now sits at `:54-56`, with the reference at
   `:57`. The version pin (`MMCA.Common/Directory.Packages.props:64`) holds.

## Revision (2026-11-23)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the
revisit trigger are unchanged: aggregates are still current-state rows that soft-delete, the outbox is
still mapped per relational source and per ADC service database, and the PostgreSQL provider is still
pinned centrally and referenced unconditionally by `MMCA.Common.Infrastructure`. Eight body anchors
moved after Common and ADC source commits shifted the lines they cited.
1. Anchors re-verified against current source: the `IsDeleted = true` assignment in `Delete()`
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/Entities/AuditableBaseEntity.cs:79`, previously
   `:77`; the class `:13`, `IsDeleted` `:20` and `CreatedOn` `:25` hold), `ApplySoftDeleteFilters`
   (`.../DbContexts/ApplicationDbContext.cs:602`, the filter at `:614`, previously `:454` and `:466`),
   the save-identity property `CurrentSaveUserId` (`:272`, set in `SaveChangesAsync` at `:285`,
   previously `:194` and `:197`), the `OutboxMessages` table mapping in `ConfigureOutbox` (`:816`,
   previously `:668`), ADC's `OutboxMessages` mapping (`SQLServerDbContextModelSnapshot.cs:1662`,
   previously `:1596`), the `OutboxProcessor` class declaration
   (`.../Outbox/Processing/OutboxProcessor.cs:61`, previously `:58`), the
   `Npgsql.EntityFrameworkCore.PostgreSQL` version pin (`MMCA.Common/Directory.Packages.props:116`,
   previously `:64`; the version comes from `MmcaNpgsqlVersion`, `:48` and `:60` per framework line),
   and the unconditional provider reference
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:44`, its
   ADR-113 comment at `:41-43`, previously `:47`). `AuditSaveChangesInterceptor.cs:66`,
   `OutboxMessage.cs:15` and `:40`, and `EfInboxStore.cs:43` hold.

## Revision (2026-12-06)
Re-verified against current source. The decision (event sourcing not adopted) and the revisit trigger
are unchanged: aggregates are still current-state rows that soft-delete, the outbox is still mapped per
relational source and per ADC service database, and the PostgreSQL provider is still pinned centrally
and referenced unconditionally by `MMCA.Common.Infrastructure`. Two statements were made precise and
the body anchors re-pointed.
1. The dispatcher no longer reads as making one decision. It routes an event to cross-module handlers
   when it is also an integration event
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs:74`),
   upcasting a retired contract first ([ADR-090](090-event-upcaster-registration.md), `:76`), and it
   answers whether a local event has any handler in the host (`:98`). All three are delivery
   decisions; none reads or rebuilds state, so the "notifications, not the record" point stands.
2. The outbox-duplication rationale is scoped. Rows are written only on a relational source with the
   outbox on
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:283`);
   otherwise every event, integration events included, is dispatched in-process with no row
   (`:319-324`). Where rows are written, an integration event always gets one, and under the default
   `DomainEventDispatcher` a local event the host has no registered handler for gets none
   (`NeedsOutboxRow` at `:339`); any other dispatcher keeps a row for every local event (`:341`), and
   the handler check is conservative, answering yes when the container cannot tell or an open-generic
   handler is registered
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Services/Events/DomainEventDispatcher.cs:91-93`,
   `:104`). The rejection is unaffected: the events a stream would hold are still the ones the outbox
   already serializes.
3. Anchors re-verified against current source: `ApplySoftDeleteFilters`
   (`.../DbContexts/ApplicationDbContext.cs:694`, the filter at `:706`; previously `:602` and `:614`),
   the save-identity property `CurrentSaveUserId` (`:196`, set in `SaveChangesAsync` at `:209`;
   previously `:272` and `:285`), the `OutboxMessages` table mapping in `ConfigureOutbox` (`:911`,
   previously `:816`), ADC's `LivePoll` class (`LivePoll.cs:17`, its status at `:29`; previously
   `:18`), the dispatcher, now under `Services/Events/` (`DomainEventDispatcher.cs:74`; previously
   `Services/DomainEventDispatcher.cs:60`), `OutboxMessage` (`OutboxMessage.cs:14`, `EventType` at
   `:48`; previously `:15` and `:40`), ADC's `OutboxMessages` mapping
   (`SQLServerDbContextModelSnapshot.cs:1694`, previously `:1662`), the `EfInboxStore` class
   declaration (`EfInboxStore.cs:33`, previously `:43`), `GetPollResultsHandler`
   (`GetPollResultsHandler.cs:24`, previously `:23`), `PointsEntry` (the append-only doc at `:10-11`,
   the proof rationale at `:22-23`, the total-moving write at `:24-25`, the `IAuditedEntity` class at
   `:29`; previously `:12`, `:24-25`, `:26-27` and `:31`), the
   `Npgsql.EntityFrameworkCore.PostgreSQL` version pin (`MMCA.Common/Directory.Packages.props:105`,
   previously `:116`; `MmcaNpgsqlVersion` at `:46` and `:57` per framework line, previously `:48` and
   `:60`), and the unconditional provider reference
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:67`, its
   ADR-113 comment at `:64-66`; previously `:44` and `:41-43`). The soft-delete `IsDeleted = true`
   assignment (`AuditableBaseEntity.cs:79`), `AuditSaveChangesInterceptor.cs:66` and the
   `OutboxProcessor` class declaration (`OutboxProcessor.cs:61`) hold.

## Revision (2026-12-08)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the
revisit trigger are unchanged: aggregates are still current-state rows that soft-delete, the outbox is
still mapped per relational source and per ADC service database, and the PostgreSQL provider is still
pinned centrally and referenced unconditionally by `MMCA.Common.Infrastructure`. The Related entry for
ADR-086 was corrected, and the body anchors moved after `ApplicationDbContext` was split into partial
classes by concern, Common package-pin commits (#868, #876) moved the PostgreSQL provider pin lines,
and a source-file length split (#870) moved the `OutboxProcessor` declaration.
1. ADR-086 is no longer simply "recorded rather than built". Its deferral was revisited on 2026-11-12
   and resolved for flow state that fits one aggregate by the behaviour-only primitive of
   [ADR-143](143-process-manager-primitive.md)
   (`MMCA.Common/Source/Core/MMCA.Common.Domain/ProcessManagers/ProcessManagerAggregateRoot.cs:17`,
   adopted by MMCA.Store's `Order` at
   `MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Domain/Orders/Order.cs:42`); only workflow state
   that fits no aggregate stays deferred. The Related list now says so and links ADR-143. The
   primitive is itself a current-state aggregate row, so it does not touch this rejection.
2. Anchors re-verified against current source: `ApplySoftDeleteFilters`
   (`.../DbContexts/ApplicationDbContext.QueryFilters.cs:18`, the filter at `:30`, called from
   `ApplicationDbContext.Model.cs:158`; previously `ApplicationDbContext.cs:694` and `:706`), the
   save-identity property `CurrentSaveUserId` (`ApplicationDbContext.cs:181`, set in
   `SaveChangesAsync` at `ApplicationDbContext.SaveChanges.cs:22`; previously `:196` and `:209`), the
   `OutboxMessages` table mapping in `ConfigureOutbox` (`ApplicationDbContext.FrameworkTables.cs:69`,
   the method at `:63`, invoked from `ApplicationDbContext.Model.cs:163`; previously
   `ApplicationDbContext.cs:911`), the `OutboxProcessor` class declaration
   (`OutboxProcessor.cs:54`; the 2026-12-06 revision's `:61` no longer holds and now carries the
   opening brace), the `Npgsql.EntityFrameworkCore.PostgreSQL` version pin
   (`MMCA.Common/Directory.Packages.props:107`, previously `:105`; `MmcaNpgsqlVersion` at `:48` and
   `:59` per framework line, previously `:46` and `:57`). The unconditional provider reference
   (`MMCA.Common.Infrastructure.csproj:67`), ADC's `OutboxMessages` mapping
   (`SQLServerDbContextModelSnapshot.cs:1694`), the `EfInboxStore` class declaration
   (`EfInboxStore.cs:33`) and `AuditSaveChangesInterceptor.cs:66` hold.

## Revision (2026-12-18)
Re-verified against current source. The decision (event sourcing not adopted), the rationale and the
revisit trigger are unchanged: aggregates are still current-state rows that soft-delete, the outbox is
still mapped per relational source and per ADC service database, and the PostgreSQL provider is still
pinned centrally and referenced unconditionally by `MMCA.Common.Infrastructure`. One body anchor in
the Marten rejection moved after a Common security commit on 2026-12-09 (#886) added lines above it.
1. Anchors re-verified against current source: the unconditional provider reference
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/MMCA.Common.Infrastructure.csproj:69`, its
   ADR-113 comment at `:66-68`; previously `:67` and `:64-66`). The version pin
   (`MMCA.Common/Directory.Packages.props:107`) and the other body anchors hold.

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
