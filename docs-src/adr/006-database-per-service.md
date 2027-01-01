# ADR-006: Database per Service

## Status
Accepted (2026-06-07). Supersedes the earlier "deliberately one shared database" stance. Clarified 2026-06-27:
the single context class became **one sealed context class per engine** when ADR-018 added the orthogonal
engine axis (the `Name`/database axis here is unchanged). Updated 2026-09-03: the legacy `AtlDevCon` archive
database no longer exists (dropped 2026-09-02); rollback now restores from a bacpac blob. Revised 2026-09-09:
PostgreSQL is a fourth engine ([ADR-113](113-postgresql-as-a-first-class-engine.md)), so the per-engine
context set is SQL Server / Cosmos / SQLite / PostgreSQL; the one-instance-per-database rule below is
unchanged. Revised 2026-10-06: the `AtlDevCon` bacpac was deleted on 2026-10-03, so no pre-cutover rollback
copy exists; the four live `ADC_*` databases rely on their own PITR plus LTR. Revised 2026-10-21: the Decision
bullet now names `PostgreSQLDbContext` among the per-engine contexts, attributes once-per-key caching to the
scoped `DbContextFactory` (not `PhysicalDbContextFactory`), and scopes the no-per-module-context rule to
concrete runtime contexts (abstract per-module `ModuleApplicationDbContext` DbSet holders exist). Revised
2026-10-26: per-module `ModuleApplicationDbContext` declarations are scoped to modules that own their own
aggregates (ADC Notification declares none). Revised 2026-11-17: the abstract per-module
`ModuleApplicationDbContext` DbSet holders were deleted from ADC, Store and Helpdesk (nothing derived from or
referenced them, and their `DbSet` lists had drifted from the model); no module declares a DbContext class of
any kind. Revised 2026-11-23: the ADC Decision bullet now says the two attendee hot-path databases run at S2
Standard instead of Basic while `conferenceMode` is on. Revised 2026-12-06: the retired `AtlDevCon` downgrade
runbook is no longer cited as evidence (ADC #392 deleted it; `infra/DISASTER-RECOVERY.md` records its
retirement). Revised 2026-12-17: all four ADC databases, not two, now move to S2 Standard while
`conferenceMode` is on (ADC #423; see the Revision (2026-12-17)). Revised 2026-12-21 (v1.349.0): in a host
with a database per module, a publish or a deferred command can name its owning entity, and its outbox or
deferred-command row is then written to that entity's database inside the caller's transaction; see the
Revision (2026-12-21) at the end. Revised 2027-01-01: records the rule for a consumer-owned copy of another
service's data fed by integration events, and which copies compare a version or time to ignore a late
message and which do not.

## Context
When the modules were first extracted into independently-deployable services, all services in an
app still pointed at a **single shared SQL database** with a single `OutboxMessages` table. That
left one significant defect: every service's `OutboxProcessor` polled the same outbox table with no
origin filter, so the services **raced** to claim each other's rows (ADR-003 / ArchitecturalAnalysis
§4.4 #5). It also undermined the data-autonomy half of "microservices": services that share a
database are not independently evolvable at the schema level.

MMCA.Common already provided the machinery for multiple physical data sources (`DataSourceResolver`,
`EntityDataSourceRegistry`, `DbContextFactory`, `CrossDataSourceDegradeConvention`), so the move was
a configuration/deployment change, not a framework rewrite.

## Decision
Adopt **database-per-service**: each service owns its own physical database with its own
`OutboxMessages` table.

- **One sealed concrete context class *per engine*, one instance per database.** We do **not**
  introduce a per-module DbContext class, concrete or abstract: the model is built from the
  module's entity configurations alone (rule stated at `MMCA.Helpdesk/AGENTS.md`). ADC
  Notification still owns the `ADC_Notification` database, but its `PushNotification` and
  `UserNotification` entities live in MMCA.Common
  (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`), so its module
  projects are API, Application and Shared only, with no Infrastructure project. The default engine is SQL Server (`SQLServerDbContext`); ADR-018
  later added `SqliteDbContext` and `CosmosDbContext`, and ADR-113 added `PostgreSQLDbContext`, each
  a sealed subclass of the abstract `ApplicationDbContext`. The singleton `PhysicalDbContextFactory`
  creates a new raw context on every `Create(DataSourceKey)` call; the scoped `DbContextFactory`
  caches one instance per `DataSourceKey(Engine, Name)` for the scope; entities
  route to a physical source by logical name (`[UseDatabase]` / module namespace) via
  `DataSourceResolver`, and to an engine by configuration base class (`[UseDataSource]`, ADR-018).
  The forbidden split is *per-module*, not per-engine.
- **ADC** runs `ADC_Identity`, `ADC_Conference`, `ADC_Engagement`, `ADC_Notification`: locally on
  the shared Aspire SQL container and in Azure as four Basic-tier databases, all four of which move to S2 Standard while `conferenceMode` is
  on (`MMCA.ADC/infra/main.bicep`). Those four are the
  entire application data estate: the legacy `AtlDevCon` database was exported to a bacpac blob in the
  `sql-archive` container and dropped on 2026-09-02, and `infra/main.bicep` no
  longer declares it. That bacpac was itself deleted permanently on 2026-10-03 (blob soft delete and
  versioning were off), so there is no restore path to the pre-cutover `AtlDevCon` data; its contents
  had already been copied into the per-service databases at cutover, and those four databases keep
  their own PITR plus LTR (`MMCA.ADC/infra/main.bicep`, `MMCA.ADC/infra/DISASTER-RECOVERY.md`). The downgrade, export and drop runbook that carried out
  the archive is retired, with git history keeping it (`MMCA.ADC/infra/DISASTER-RECOVERY.md`).
- **Per-source outbox.** Each database has its own `OutboxMessages`; the `OutboxProcessor` drains
  only the sources its host owns, so no service ever sees another's rows.
- **Cross-service references are scalar IDs, not FKs.** `CrossDataSourceDegradeConvention` removes
  FK constraints/navigations that would span databases; runtime joins flow through
  `INavigationPopulator` (ADR-002), and cross-service consistency flows through the outbox + broker.
- **A copy of another service's data is fed by that service's integration events.** A service may keep a
  copy of a value it does not own in its own database when its own queries sort or filter on that
  value, or when it uses the value too often to ask the owner each time (ADC Identity reads the linked
  speaker at every sign-in). A value needed only for one screen or one email can instead be read from
  the owner at that moment. For a copy, the owner publishes and the consumer stores, never the
  reverse. The event carries the values the copy needs, as the state after the change and not as a
  difference, so the handler that stores them does not ask the owner back. The broker does not promise
  order across messages, so a copy that must not go back to an older value stores the version or time
  of the newest change it applied and ignores an older event. Two of the three copies in the apps do
  this; the product labels in Store Sales do not (see the Revision (2027-01-01)). The consumer inbox
  ([ADR-021](021-consumer-inbox-idempotency.md)) covers duplicates, not order.
- A host with no `DataSources` configuration still collapses onto one `Default` source, so the
  single-database monolith deployment continues to work unchanged.

## Rationale
- **Removes the shared-outbox race** (the sharpest cost of the shared DB) without an `OriginService`
  filter: physical isolation is simpler and stronger than a logical filter.
- **Real data autonomy**: each service can evolve and scale its schema independently; lifts the
  former single-database scaling ceiling.
- **Reuses existing framework extension points**: no new DbContext classes, no business-logic rewrite.

## Trade-offs
- **No cross-database FKs or transactions.** Relationships that span services degrade to scalar IDs;
  consistency across services is eventual (outbox + broker), not transactional.
- **More databases to provision, migrate, and back up.** Each service has its own migrations project
  and its own backup/restore concern.
- **Referential integrity across services is the application's responsibility** (compensating
  indexes survive, FK enforcement does not).

## Revision (2026-10-06)
- The ADC Decision bullet no longer names the `AtlDevCon` bacpac as the rollback source of record:
  the blob was deleted permanently on 2026-10-03, so no pre-cutover restore path exists, and the live
  `ADC_*` databases rely on PITR plus LTR (bacpac deletion at `MMCA.ADC/infra/main.bicep`, LTR policy at `MMCA.ADC/infra/main.bicep`, `MMCA.ADC/infra/POST-CUTOVER-atldevcon-downgrade.md`). The 2026-09-03 Status note is kept as
  recorded on that date.
- Anchors re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. The decision is unchanged: four per-service `ADC_*` databases, no
`AtlDevCon` database or bacpac, and PITR plus LTR as the only restore path.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, four per-service `ADC_*` databases with PITR plus LTR as the only restore path. The
Decision bullet now names all four engine contexts and assigns the per-key cache to the right factory.

1. The per-engine context set in the Decision bullet now includes `PostgreSQLDbContext`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs`, ADR-113) alongside `SQLServerDbContext.cs`, `SqliteDbContext.cs` and `CosmosDbContext.cs`,
   all sealed over the abstract `ApplicationDbContext.cs`.
2. Once-per-key materialization belongs to the scoped `DbContextFactory`: its
   `Dictionary<DataSourceKey, ApplicationDbContext>` at
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`
   is checked at `DbContextFactory.cs` before calling the singleton `PhysicalDbContextFactory`
   (`PhysicalDbContextFactory.cs`), whose `Create` at `PhysicalDbContextFactory.cs` builds a
   new context on every call.
3. The no-per-module-context rule now says no per-module *concrete* context class: every consumer
   module declares an abstract `ModuleApplicationDbContext` that only lists its `DbSet`s (for example
   `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/ModuleApplicationDbContext.cs`, `MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Infrastructure/Persistence/DbContexts/ModuleApplicationDbContext.cs`),
   and none is subclassed at runtime. The rule points at `MMCA.Helpdesk/AGENTS.md`, which states it
   in that form, instead of a convention name that has no source of its own.
4. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, four per-service `ADC_*` databases with PITR plus LTR as the only restore path. The
Decision bullet now scopes per-module `ModuleApplicationDbContext` declarations to modules that own their own
aggregates. The 2026-10-21 revision's "every consumer module" statement is superseded by this revision.

1. Not every consumer module declares a `ModuleApplicationDbContext`. ADC Identity
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Infrastructure/Persistence/DbContexts/ModuleApplicationDbContext.cs`),
   Conference (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Infrastructure/Persistence/DbContexts/ModuleApplicationDbContext.cs`),
   Engagement (`MMCA.ADC/Source/Modules/Engagement/MMCA.ADC.Engagement.Infrastructure/Persistence/DbContexts/ModuleApplicationDbContext.cs`)
   and Helpdesk Tickets
   (`MMCA.Helpdesk/Source/Modules/Tickets/MMCA.Helpdesk.Tickets.Infrastructure/Persistence/DbContexts/ModuleApplicationDbContext.cs`)
   do; ADC Notification declares none. Its module projects are only `MMCA.ADC.Notification.API`,
   `MMCA.ADC.Notification.Application` and `MMCA.ADC.Notification.Shared` (the host-side
   `MMCA.ADC.Notification.Contracts` and `MMCA.ADC.Notification.Service` projects live under
   `MMCA.ADC/Source/Services`), and none of them is an Infrastructure project. Notification still
   owns persistence: the `ADC_Notification` database maps `PushNotification` and `UserNotification`
   to a `Notification` schema
   (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Notification/Migrations/SQLServerDbContextModelSnapshot.cs`), but those entities live in MMCA.Common and the module owns no aggregates of its own
   (`MMCA.ADC/Source/Services/MMCA.ADC.Notification.Service/Program.cs`). The Decision
   bullet keeps "Each module may declare" and names Notification as the module that does not.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, abstract per-module `ModuleApplicationDbContext` DbSet holders only in modules that own
their own aggregates, and four per-service `ADC_*` databases with PITR plus LTR as the only restore path.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-17)
The decision is unchanged: one sealed context class per engine, one instance per database, four per-service
`ADC_*` databases with PITR plus LTR as the only restore path. What changed is the per-module holder. The
abstract `ModuleApplicationDbContext` classes in ADC (Conference, Engagement, Identity), Store (Catalog,
Identity, Sales) and Helpdesk (Tickets) were deleted: no code derived from or referenced any of them, the
runtime model never read their `DbSet` lists, and those lists had already drifted (ADC Conference lacked
`SessionAiScore` and `SpeakerQuestionAnswer`, Engagement lacked `TicketImportRun`, Store Catalog lacked
`ProductVariant`). A module now declares no DbContext class at all, and the rule is restated at
`MMCA.Helpdesk/AGENTS.md`. Source: the 2026-11-17 Infrastructure-projects drift review (item A5).

## Revision (2026-11-23)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class, and four per-service `ADC_*` databases with PITR plus LTR as
the only restore path. The ADC Decision bullet now qualifies the Basic tier for conference mode.

1. Two of the four ADC databases leave Basic in conference mode: `conferenceScaledDatabaseNames`
   (`MMCA.ADC/infra/main.bicep`) lists `ADC_Conference` and `ADC_Engagement`, and the
   per-service database resource gives those two `S2` / `Standard` while `conferenceMode` is on and
   `Basic` (capacity 5) otherwise (`MMCA.ADC/infra/main.bicep`). The four names are
   declared at `MMCA.ADC/infra/main.bicep` and locally at
   `MMCA.ADC/Source/Hosting/MMCA.ADC.AppHost/Program.cs`.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class, and four per-service `ADC_*` databases with PITR plus LTR as
the only restore path (two of them at S2 Standard while `conferenceMode` is on). What moved is the evidence:
ADC #392 deleted `MMCA.ADC/infra/POST-CUTOVER-atldevcon-downgrade.md`, so every earlier revision's citation of
it is superseded by this revision.

1. The Decision bullet no longer cites the deleted downgrade runbook. Its replacement evidence is
   `MMCA.ADC/infra/DISASTER-RECOVERY.md`, which records that the downgrade, export and drop
   runbook was retired once the archive was done (RUN-7) and that git history keeps it; the bacpac
   deletion it records at `MMCA.ADC/infra/DISASTER-RECOVERY.md` is unchanged. The
   tracked `MMCA.ADC/infra/` directory now holds `DISASTER-RECOVERY.md`, `OPERATIONS.md`,
   `SQL-MANAGED-IDENTITY.md`, `foundation.bicep`, `main.bicep` and `workbooks/`.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class, and four per-service `ADC_*` databases with PITR plus LTR as
the only restore path (two of them at S2 Standard while `conferenceMode` is on).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-17)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class, and four per-service `ADC_*` databases with PITR plus LTR as
the only restore path. What changed is the conference-mode tier: all four databases now leave Basic for the
day, not only the two attendee hot-path ones. The earlier revisions' two-database statements are superseded by
this revision.

1. `conferenceScaledDatabaseNames` (`MMCA.ADC/infra/main.bicep`) now lists `ADC_Identity`, `ADC_Conference`,
   `ADC_Engagement` and `ADC_Notification`, and the per-service database resource gives each of them `S2` /
   `Standard` while `conferenceMode` is on and `Basic` (capacity 5) otherwise (expression unchanged), with a
   comment recording the change. Conference-day load reaches every database: sign-in and token refresh on
   Identity, push and in-app notifications on Notification. ADC #423 made the change.

## Revision (2026-12-18)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class, and four per-service `ADC_*` databases with PITR plus LTR as
the only restore path (all four at S2 Standard while `conferenceMode` is on).

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-21)
MMCA.Common v1.349.0. The decision above is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class. This revision decides which database receives the
framework's own outbox and deferred-command rows when one host holds several databases.

**Context.** This ADR describes two arrangements: one host per service, where each host owns its
database and its outbox, and the single-database monolith, where every name collapses onto
`Default`. A third arrangement sits between them: a modular monolith with a database per module, all
in ONE host. There the owner-less `IEventBus.PublishAsync` and `IInternalCommandScheduler.ScheduleAsync`
write their row to the one configured source (`Outbox:DataSource`, `InternalCommands:DataSource`),
which is not the database the caller's entity change commits to, so the row needs a second commit
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Events/IEventBus.cs`, `MMCA.Common/Source/Core/MMCA.Common.Application/InternalCommands/IInternalCommandScheduler.cs`).

**Decision.**
1. **A publish or a deferred command may name its owning entity type.**
   `IEventBus.PublishForAsync<TOwner>` (`IEventBus.cs`) and
   `IInternalCommandScheduler.ScheduleForAsync<TOwner>` (`IInternalCommandScheduler.cs`),
   two overloads each with the cancellation token required, write the outbox row or the
   deferred-command row to the database that owns `TOwner`, inside the caller's transaction, so the
   entity change and its message commit or roll back together (`IEventBus.cs`, `IInternalCommandScheduler.cs`). The buses pick the target per batch
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs`), as does
   the scheduler
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/InternalCommands/InternalCommandScheduler.cs`).
2. **With no owner the configured home source is used**, as before: `FrameworkTableTargets.Home`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/FrameworkTableTargets.cs`)
   names the target from the caller's settings, and `FrameworkTableTargets.OwnedBy` names
   the owner's database. The owner-less `PublishAsync` and `ScheduleAsync` are unchanged.
3. **An unknown owner is a programming error, never a fallback to the configured source.**
   `OwnedBy` throws `InvalidOperationException` naming the caller and the owner when no entity type
   configuration registers the owner (`FrameworkTableTargets.cs`). The buses let it
   propagate (they throw); the scheduler catches it, logs it and returns a failure with the code
   `InternalCommands.UnknownOwner` (`InternalCommandScheduler.cs`, code).
4. **The new members are default interface members** that fall back to the owner-less call, so a
   hand-written implementation or test double keeps compiling (`IEventBus.cs`, `IInternalCommandScheduler.cs`); `InProcessEventBus`, `BrokerEventBus` and the framework scheduler (`InternalCommandScheduler.cs`) override them.
5. **Breaking for hand construction.** The two public bus constructors take `FrameworkTableTargets`
   in place of `IDataSourceResolver`, same position, parameter `tableTargets`
   (`InProcessEventBus.cs`, `BrokerEventBus.cs`). A host that resolves `IEventBus` from the
   container changes nothing; code that builds either class by hand passes
   `new FrameworkTableTargets(entityDataSourceRegistry, dataSourceResolver)`
   (`MMCA.Common/CHANGELOG.md`).
6. **An opt-in fitness base reports owner-less calls.** `OwnerRoutedMessagingTestsBase`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Testing.Architecture/Bases/Messaging/OwnerRoutedMessagingTestsBase.cs`, fact) runs `ArchitectureRules.PublishesAndSchedulesNameTheirOwner`
   (`.../Rules/Messaging/ArchitectureRules.OwnerRoutedMessaging.cs`), which reports each type in
   the module layers that calls the owner-less `IEventBus.PublishAsync`, `InProcessEventBus.PublishAsync`,
   `BrokerEventBus.PublishAsync` or `IInternalCommandScheduler.ScheduleAsync`, naming the
   owner-routed call to use. A message that belongs with no entity is listed in
   `ReviewedOwnerlessCallers` (`OwnerRoutedMessagingTestsBase.cs`); an entry that names no type
   making such a call is reported as stale (`ArchitectureRules.OwnerRoutedMessaging.cs`).

**Consequences.**
- A row written to the owner's database is delivered with no setting to change: the drain visits
  every relational source backing a registered entity, plus the configured home
  (`FrameworkTableTargets.cs`). In a single-database host both calls land in the same
  place (`MMCA.Common/CHANGELOG.md`).
- The owner must live in a relational source. `BrokerEventBus` throws naming the owner when its
  database does not support `OutboxMessage` (`BrokerEventBus.cs`); `ScheduleForAsync<TOwner>`
  for an owner in a non-relational source throws from EF Core, as the owner-less call does for a
  non-relational configured source, and is not a failure result (`MMCA.Common/UPGRADING.md`).
- The fitness base does not see a call made through an application type that implements either
  interface; the forwarding type is reported instead (`MMCA.Common/UPGRADING.md`).

**Rejected alternatives.**
- *Choose the database by the open transaction.* Ambiguous: with several databases in one host,
  more than one context can hold an open transaction, and nothing in the call says which one the
  message belongs with.
- *A per-module settings map naming each module's outbox database.* A second copy of what the
  entity registry already knows, which drifts from it as entities move between databases.
- *One outbox database plus a distributed transaction.* The framework has no distributed
  transaction: cross-source consistency is the outbox's job, so this would reintroduce the very
  cross-database commit this ADR avoids.

## Revision (2027-01-01)
Re-verified against current source. The decision is unchanged: one sealed context class per engine, one
instance per database, no module DbContext class, and four per-service `ADC_*` databases restored from PITR
(with geo-restore for the loss of a region) or LTR (`MMCA.ADC/infra/DISASTER-RECOVERY.md`). The Decision gains
a bullet on consumer-owned copies of another service's data, a practice the apps already follow, and this
revision records how far each copy follows its ordering half.

1. **Three stored copies are fed by integration events, and two of them compare before they write.**

   | Copy (consumer) | Fed by (owner) | Late message |
   | --- | --- | --- |
   | Variant availability (Store Catalog) | `StockAvailabilityChanged` (Store Sales) | Ignored: version compared |
   | `User.LinkedSpeakerId` (ADC Identity) | `SpeakerLinkedToUser`, `SpeakerUnlinkedFromUser` (ADC Conference) | Ignored: event time compared |
   | `InventoryItem` product name and SKU (Store Sales) | `ProductVariantChanged`, `ProductInfoChanged` (Store Catalog) | Applied: nothing compared |

2. **Variant availability compares a version.** Each entry of `StockAvailabilityChanged`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Shared/Inventory/IntegrationEvents/StockAvailabilityChanged.cs`)
   carries the stock record's SQL Server row version as a number, read together with the availability
   when the event is published (`StockAvailabilityPublisher`). `StockAvailabilityChangedHandler` calls
   `Product.ApplyVariantAvailability`, which calls `ProductVariant.ApplyAvailability`
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Domain/Products/ProductVariant.cs`). That
   method changes nothing when the version is not higher than the stored one.
   `PublishAllStockAvailabilityJob` publishes every stock record once a day, which fills the copy the
   first time and repairs it after a lost message.
3. **The speaker link compares the event time.** `User.LinkSpeaker` and `User.UnlinkSpeaker`
   (`MMCA.ADC/Source/Modules/Identity/MMCA.ADC.Identity.Domain/Users/User.SpeakerLink.cs`) compare the
   event's `DateOccurred` with `SpeakerLinkChangedOn` and drop an older change. When a link and an
   unlink of the same speaker carry the same time, the unlink wins. An unlink that names a speaker
   other than the linked one is remembered in `IgnoredUnlinkSpeakerId` and `IgnoredUnlinkOn`, so its
   own older link is dropped when it arrives.
4. **The product labels in Store Sales compare only the text.** `ProductVariantChangedHandler` and
   `ProductInfoChangedHandler`
   (`MMCA.Store/Source/Modules/Sales/MMCA.Store.Sales.Application/Inventory/DomainEventHandlers/`) skip
   a row that already holds the same labels, which makes a repeat harmless, and otherwise write what
   the event says. Neither event carries a version and neither handler reads `DateOccurred`, so a
   rename or SKU change delivered after a newer one puts the older label back. A later
   `ProductVariantChanged` that is not a delete repairs the SKU, and the name when it carries one; a
   later `ProductInfoChanged` repairs only the name; an inventory write that reads the labels from
   Catalog repairs both. Neither handler refreshes a soft-deleted row. A stale label shows in the
   inventory grid, which sorts and filters on it, and also in the payment confirmation email
   (`SendOrderPaidEmailInternalCommandHandler`), the list of orders to pack
   (`GetOrdersToPackHandler`), the sales figures (`GetSalesFiguresHandler`) and the low-stock alert to
   staff (`LowStockAlert`).
5. **Not asking back is a rule for the event handlers.** None of the handlers that store these copies
   calls the owning service. Store Sales does read the labels from Catalog in writes it starts itself:
   `CreateInventoryItemHandler` and `BulkSetInventoryHandler` stamp them, best effort, through
   `GetCatalogInfoAsync`, as does the seeder (`SalesModuleDbSeeder`).
6. **The other consumers do not keep a copy of a value the owner goes on changing.** They erase or
   unlink a deleted account's data, remove cart lines, add a record once (a verified purchase, a points
   award), link an account to a speaker or a ticket, schedule an email, or clear cached responses.
   Helpdesk's one consumer only logs.
7. The scoped `DbContextFactory` still creates one context per `DataSourceKey` for the scope, but the
   dictionary that holds them is now a field of the internal `ScopedContextSet`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/ScopedContextSet.cs`),
   which the factory shares with `UnitOfWorkSaver` and `TransactionRunner`. `GetDbContext` looks there
   before it calls `PhysicalDbContextFactory`. This supersedes the location given in item 2 of the
   Revision (2026-10-21).
8. The tracked `MMCA.ADC/infra/` directory also holds `SQL-REGION-MOVE.md`, added after the list in the
   Revision (2026-12-06) was written.
