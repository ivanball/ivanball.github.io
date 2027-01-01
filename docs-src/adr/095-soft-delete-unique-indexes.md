# ADR-095: Uniqueness Under Soft Delete (Filtered Unique Indexes)

## Status
Accepted (2026-08-23). Revised 2026-08-26 (the convention **appends** its clause to a hand-authored
filter instead of skipping the index). Revised 2026-10-01 (PostgreSQL coverage and per-engine
quoting). Revised 2026-10-06: the per-engine predicate now comes from each engine's
`IDataSourceEngine.BuildSoftDeleteFilter`, and the Cosmos no-op is a relational-capability check.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: the opt-in path's test citation names SQL Server, SQLite and Cosmos and points
to where the PostgreSQL predicate is pinned; anchors refreshed.
Revised 2026-10-28: anchors refreshed after ADR-057 grew its own revisions (its live-marker
citation moved).
Revised 2026-11-23: the Trade-offs bullet on Store's sweep migration is scoped to the configurations
that existed at that sweep (a later Store unique index relies on the convention alone); anchors
refreshed.
Revised 2026-12-06: anchors refreshed after the `ApplicationDbContext`, Cosmos engine and Store SKU
configuration lines moved and ADR-057's live-marker citation moved.
Revised 2026-12-08: anchors refreshed after `ApplicationDbContext` was split into partial files by
concern (the convention registration and the soft-delete query filter moved files).
Revised 2026-12-18: anchors refreshed after the v1.343.0 release.
Revised 2027-01-01: the shared builder's column lookup has no property-name fallback (an owned type
sharing its owner's table follows the owner's flag, and a table with no flag gets no soft-delete
predicate), the framework's opt-in restore handler is named in the Trade-offs, and the Helpdesk sweep
statement is scoped to the module that existed then.

## Context
ADR-005 makes deletion **soft**: an `IAuditableEntity` sets `IsDeleted = true`
(`MMCA.Common/Source/Core/MMCA.Common.Domain/Interfaces/IAuditableEntity.cs`) and a named global
query filter hides the row from every query
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`, the filter name at `ApplicationDbContext.cs`). The application therefore behaves as though the row is gone.

The database does not. A unique index still counts the hidden row, so the deleted record keeps
occupying its unique slot forever: delete a speaker and the email unique index still refuses to
create a new speaker with that email, with an error the user cannot act on because the conflicting
row is invisible to them. That contradiction is stated as the reason for the convention in its own
remarks (`.../Persistence/Conventions/SoftDeleteUniqueIndexConvention.cs`).

The obvious fix, a hand-written `HasFilter("[IsDeleted] = 0")` on each index, is the kind of rule
that gets forgotten: it lives in a different file from the `IsDeleted` flag, it is engine-specific
SQL typed as a string literal, and nothing fails when it is missing until a user tries to re-create a
record months later. ADR-005 decides soft-delete versus erasure and never addresses what soft-delete
does to uniqueness; this ADR is that missing half.

## Decision
Make the filter a **convention**: every unique index on a soft-deletable entity excludes deleted
rows, automatically, in every context of every consumer.

- **A model-finalizing convention, registered once in the base context.**
  `SoftDeleteUniqueIndexConvention` (`.../Conventions/SoftDeleteUniqueIndexConvention.cs`) is added
  by `ApplicationDbContext.ConfigureConventions`
  (`.../DbContexts/ApplicationDbContext.Model.cs`, rationale). Because ADR-006 keeps one
  context class per engine over that base, a single registration reaches every module, every database
  and every consumer repo. Nothing opts in per entity.
- **Scope: unique, non-owned, soft-deletable.** The convention walks entity types assignable to
  `IAuditableEntity` and not owned (the same predicate the query filter uses at
  `ApplicationDbContext.QueryFilters.cs`), then applies the filter to every index that is unique.
- **A hand-authored filter is kept and extended, not replaced and not skipped.** An index that
  already declares a predicate keeps it and gains the soft-delete clause appended with `AND`,
  in the same order `HasSoftDeleteFilter(additionalFilter:)` produces
  (`.../Persistence/Configuration/IndexBuilderExtensions.cs`), so the two paths yield
  byte-identical SQL for the same pair of predicates (`SoftDeleteUniqueIndexConvention.cs`).
  Skipping such an index, as the convention originally did, left precisely the partial-unique indexes
  a model bothered to hand-author as the only ones a soft-deleted row could keep blocking:
  the framework's own push-notification dedup index, filtered on `[DedupKey] IS NOT NULL`, was exactly
  that case
  (`.../Persistence/Configuration/EntityTypeConfiguration/Notifications/PushNotificationConfiguration.cs`).
  The append is **idempotent**: a filter that already constrains the soft-delete column is recognized
  and left alone (`SoftDeleteUniqueIndexConvention.cs`), so a second model build cannot produce
  `... AND [IsDeleted] = 0 AND [IsDeleted] = 0`. Recognition (`SoftDeleteFilterSql.ContainsPredicate`)
  compares a normalized form with whitespace and all three identifier quoting styles stripped
  (`.../Persistence/SoftDeleteFilterSql.cs`, normalizer), because a hand-written
  `HasFilter("[IsDeleted] = 0")` literal and the builder's output do not agree on quoting;
  the boolean `= false` spelling counts as the same clause as `= 0`.
- **There is therefore no opt-out.** Declaring a filter no longer excludes an index from the
  convention (the early `continue` on an existing filter is gone, `SoftDeleteUniqueIndexConvention.cs`), so a unique index that genuinely must enforce
  uniqueness across deleted rows too cannot express that on a soft-deletable entity. Nothing in the
  workspace wants it, and the alternative (leaving hand-filtered indexes silently un-narrowed) is the
  bug this revision fixes.
- **One predicate builder serves both paths.** `SoftDeleteFilterSql.Build`
  (`.../Persistence/SoftDeleteFilterSql.cs`) is called by the convention
  (`SoftDeleteUniqueIndexConvention.cs`) and by the public opt-in `HasSoftDeleteFilter`
  (`.../Persistence/Configuration/IndexBuilderExtensions.cs`), so the automatic and the manual
  path cannot disagree about identifier quoting or about which column carries the flag
  (`SoftDeleteFilterSql.cs`). The column name is read from the model: the entity's own
  `IsDeleted` column or, for an owned type stored in its owner's table, the owner's column. A table
  with no such column has nothing to filter on, so `Build` returns `null`: the convention leaves the
  entity's indexes alone, and `HasSoftDeleteFilter` applies only its `additionalFilter`, if one is
  given. Otherwise `Build` hands the column to the engine's
  `IDataSourceEngine.BuildSoftDeleteFilter`, which owns the per-engine predicate: `[IsDeleted] = 0` for SQL Server
  (`.../Persistence/DataSources/Engines/SQLServerDataSourceEngine.cs`), `"IsDeleted" = 0` for
  SQLite (`SqliteDataSourceEngine.cs`), and `"IsDeleted" = false` for PostgreSQL
  (`PostgreSQLDataSourceEngine.cs`), whose flag is a real boolean column that refuses an integer
  comparison.
- **SQL Server, PostgreSQL and SQLite are covered; Cosmos is a no-op.** The convention
  (`SoftDeleteUniqueIndexConvention.cs`) and `HasSoftDeleteFilter` (`IndexBuilderExtensions.cs`)
  both return before calling the builder for any engine whose capabilities are not relational, which
  is Cosmos, so the index stays untouched and an `additionalFilter` is not applied either. The Cosmos
  engine's own `BuildSoftDeleteFilter` returns `null` (`CosmosDataSourceEngine.cs`).
- **Non-unique indexes opt in by hand.** `HasSoftDeleteFilter` is the extension point for an index the
  convention deliberately skips (a non-unique one), and a unique index that wants to declare the
  combined predicate at its own declaration site uses the same call: the two are joined as
  `{additionalFilter} AND {filter}`. The framework's own push-notification dedup index does
  exactly that (`PushNotificationConfiguration.cs`, quoting `DedupKey` per engine through
  `SoftDeleteFilterSql.QuoteColumn`, `SoftDeleteFilterSql.cs`), and since the convention started appending,
  that call is belt and braces rather than the only thing narrowing the index: it produces the same
  SQL in the same order, and the convention recognizes it and stops
  (`SoftDeleteUniqueIndexConvention.cs`). Store's SKU index
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/EntityConfiguration/ProductVariantConfiguration.cs`)
  is the same shape.

The two paths differ in one respect worth knowing: the convention runs at model finalizing, after
module configurations have declared their indexes, while `HasSoftDeleteFilter` reads the column name
at the moment it is called, so a `HasColumnName` on the soft-delete property has to come first
(`IndexBuilderExtensions.cs`).

## Rationale
- **The database should agree with what the application shows.** The query filter already says a
  soft-deleted row does not exist; a unique index that disagrees is the one place the illusion leaks,
  and it leaks as an unexplainable error rather than as a visible row.
- **A convention beats per-configuration discipline.** Every unique index on a soft-deletable entity
  wants this predicate, so making it the default is strictly better than asking each configuration
  author to remember engine-specific filter SQL.
- **A shared builder is what makes the opt-in path trustworthy.** Because the manual call routes
  through the same `Build`, a hand-filtered index gets the same column name and the same quoting the
  convention would have produced, instead of a SQL-Server-shaped literal that silently breaks on
  SQLite.
- **Extending a hand-authored filter, rather than replacing or skipping it, is the only option that
  is correct twice.** Overwriting would drop the `[DedupKey] IS NOT NULL` clause the push-notification
  index depends on (`PushNotificationConfiguration.cs`); skipping leaves that index enforcing
  uniqueness against soft-deleted rows, which is the exact defect the convention exists to remove, and
  it does so only for the indexes someone thought hard enough about to filter
  (`SoftDeleteUniqueIndexConvention.cs`). Appending is the composition that keeps both
  predicates, and idempotent recognition is what makes appending safe to run on a model that already
  says it.
- **The behavior is pinned by tests, in both directions.**
  `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Conventions/SoftDeleteUniqueIndexConventionTests.cs`
  asserts the filter is applied, that a soft-deleted row no longer blocks re-inserting the
  same value, that a **live** duplicate is still rejected, that a hand-authored filter
  gets the soft-delete clause appended, that a soft-deleted row no longer blocks a
  **pre-filtered** unique value, and that an existing soft-delete clause is neither appended
  twice nor missed through different quoting and spacing. The opt-in path is pinned
  for SQL Server, SQLite and Cosmos in
  `.../Persistence/Configuration/IndexBuilderExtensionsTests.cs` and for PostgreSQL in
  `.../Persistence/Configuration/NotificationConfigurationEngineTests.cs` (the `(UserId, IsRead)`
  index opts in at `UserNotificationConfiguration.cs`, and the dedup index's combined predicate
  at `PushNotificationConfiguration.cs`). The convention's PostgreSQL predicate is pinned in
  `.../Persistence/DbContexts/PostgreSQLDbContextModelTests.cs`, over a plain unique index, and the combined predicate in
  `.../Persistence/Configuration/PushNotificationConfigurationTests.cs`.

## Trade-offs
- **It moves schema in consumers, invisibly from the entity configuration.** Adopting the convention
  is a database-contract change: nothing in an entity configuration changed, but the next scaffolded
  migration drops and recreates unique indexes. The v1.120.0 adoption did exactly that in ADC, for
  `IX_User_Email`
  (`MMCA.ADC/Source/Hosting/MMCA.ADC.Migrations.SqlServer.Identity/Migrations/20260720031638_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs`)
  and for `IX_CategoryItem_CategoryId_Name`
  (`.../MMCA.ADC.Migrations.SqlServer.Conference/Migrations/20260720031645_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs`),
  each needing an `EXPAND-CONTRACT-OVERRIDE` marker to pass the ADR-057 gate. The churn is uneven:
  Store's and Helpdesk's migrations of the same sweep carry only the outbox columns
  (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260720031626_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs`, `MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Tickets/Migrations/20260720031655_CommonV1120OutboxLeaseAndSoftDeleteIndexFilters.cs`),
  because the Store configurations that existed at that sweep already opted in by hand and
  Helpdesk's only module at that sweep, Tickets, declared no unique index on a soft-deletable entity.
  Helpdesk's later Identity module does: its `(Email, TenantId)` index on `User` relies on the
  convention alone
  (`MMCA.Helpdesk/Source/Modules/Identity/MMCA.Helpdesk.Identity.Infrastructure/Persistence/EntityConfiguration/UserConfiguration.cs`)
  and was created already filtered
  (`MMCA.Helpdesk/Source/Hosting/MMCA.Helpdesk.Migrations.SqlServer.Identity/Migrations/20261222064635_InitialCreate.cs`).
  Store's later unique indexes do not all opt in: `VerifiedPurchase`'s `(OrderId, ProductId)` index relies on the
  convention alone
  (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/EntityConfiguration/VerifiedPurchaseConfiguration.cs`)
  and was created already filtered
  (`.../MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260906030347_AddProductReviews.cs`).
  So "the framework changed your schema" is true for some consumers and not others, and only the
  generated migration says which.
- **It moves that schema a second time, for the indexes it previously skipped.** Because the
  convention now appends to a hand-authored filter (`SoftDeleteUniqueIndexConvention.cs`), every
  pre-filtered unique index on a soft-deletable entity has a new predicate, so the next migration a
  consumer scaffolds drops and recreates it once, with the same ADR-057 override the first adoption
  needed. The one-off applies to precisely the indexes that were left un-narrowed before, which is
  also the population that was still refusing to re-create a soft-deleted record. After that migration
  the shape is stable: the recognition check makes a later model build a no-op rather than a further
  append (pinned at `.../Conventions/SoftDeleteUniqueIndexConventionTests.cs`).
- **Duplicates among deleted rows become legal, permanently.** Any number of soft-deleted rows may
  now share the same "unique" value. Two consequences follow: a report that reads with
  `ignoreQueryFilters: true` can see duplicates that the model's index name promises are impossible,
  and any restore path (flipping `IsDeleted` back to `false`) has to handle a collision with the live
  row that took the slot, because the database will reject it at that moment rather than at delete
  time. That holds for a restore a consumer writes and for the framework's own `RestoreEntityHandler`
  (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Restore/RestoreEntityHandler.cs`),
  which an application opts into per aggregate with `AddEntityRestore`. The handler does not check for
  the collision, because the framework cannot know which properties form a natural key: by default the
  save fails on the index, and overriding `OnRestoringAsync` is where a consumer refuses the restore
  with the aggregate's own error instead.
- **Engine coverage is partial by construction.** The guarantee exists only where the provider
  supports a filtered or partial index. On Cosmos both paths return without touching the index
  (`SoftDeleteUniqueIndexConvention.cs`, `CosmosDataSourceEngine.cs`), so a Cosmos-backed
  source (ADR-018) does not get this behavior at all, and a model shared across engines gets a
  different uniqueness contract per engine.
- **The filter is not visible where the index is declared.** Reading
  `builder.HasIndex(x => x.Email).IsUnique()` does not reveal that the shipped index is filtered; the
  predicate first appears in a generated migration or a model snapshot. That is the cost of moving
  the rule out of the configuration files, and the reason the tests above assert on
  `index.GetFilter()` rather than on behavior alone.

## Revision (2026-10-01)
No decision or rationale changed. Engine coverage now includes PostgreSQL: `SoftDeleteFilterSql.Build`
emits `"IsDeleted" = false` there, because the flag is a real boolean column, alongside
`[IsDeleted] = 0` for SQL Server and `"IsDeleted" = 0` for SQLite
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/SoftDeleteFilterSql.cs`), the
convention's remarks name all three engines (`SoftDeleteUniqueIndexConvention.cs`), and
recognition treats the boolean and integer spellings as one clause (`SoftDeleteFilterSql.cs`).
The push-notification dedup index quotes `DedupKey` per engine through `SoftDeleteFilterSql.QuoteColumn`
(`.../Notifications/PushNotificationConfiguration.cs`, `SoftDeleteFilterSql.cs`). The
Decision bullets on quoting and engine coverage are corrected accordingly, and stale citations are
refreshed in place: `ApplicationDbContext.cs`,
`SoftDeleteFilterSql.cs`,
`IndexBuilderExtensions.cs`, `PushNotificationConfiguration.cs`, Store's `ProductVariantConfiguration.cs`, and ADR-057's ADC marker citation
(`057-expand-contract-schema-evolution-gate.md`).

## Revision (2026-10-06)
No decision or rationale changed.
- `SoftDeleteFilterSql.Build` is now a one-line delegation to the engine's
  `IDataSourceEngine.BuildSoftDeleteFilter` (`SoftDeleteFilterSql.cs`); the per-engine
  predicates live in `SQLServerDataSourceEngine.cs`, `SqliteDataSourceEngine.cs`,
  `PostgreSQLDataSourceEngine.cs` and `CosmosDataSourceEngine.cs` (which returns `null`). The
  predicate values are unchanged; the Decision bullet on the shared builder now says where they live.
- The convention's Cosmos no-op is a capability check (`!DataSourceEngines.For(engine).Capabilities.IsRelational`, `SoftDeleteUniqueIndexConvention.cs`), not a `DataSource.CosmosDB` comparison; the Decision and
  Trade-offs bullets say so. Recognition is `SoftDeleteFilterSql.ContainsPredicate`.
- The PostgreSQL predicate the 2026-10-01 revision cites in `SoftDeleteFilterSql.cs` is now in
  `PostgreSQLDataSourceEngine.cs`, and the remarks naming all three engines are in
  `SoftDeleteUniqueIndexConvention.cs`.
- All live-section anchors were re-verified against current source.

## Revision (2026-10-07)
Re-verified against current source. No decision, rationale, behavior or predicate changed: the convention
registration, the query filter, `SoftDeleteFilterSql` and the per-engine builders behave as the live sections
describe.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. No decision, behavior or predicate changed. The Rationale's test
citation for the opt-in path said "both engines and for Cosmos", which predates PostgreSQL coverage.
1. `IndexBuilderExtensionsTests` covers the opt-in `HasSoftDeleteFilter` path for SQL Server, SQLite
   and Cosmos only
   (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Configuration/IndexBuilderExtensionsTests.cs`). The opt-in path on PostgreSQL is pinned in
   `.../Persistence/Configuration/NotificationConfigurationEngineTests.cs`, and the convention
   path's PostgreSQL `"IsDeleted" = false` predicate in
   `.../Persistence/DbContexts/PostgreSQLDbContextModelTests.cs`. The Rationale bullet now says
   which path and which engines each file covers.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. No decision, behavior or predicate changed.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. No decision, behavior or predicate changed: the convention registration,
the soft-delete query filter and the push-notification dedup index behave as the live sections describe.
`PushNotificationConfiguration.cs` gained the native push outcome properties, and one Trade-offs sentence was
broader than source supports.
1. The Trade-offs bullet said Store's sweep migration carried only outbox columns because "Store's
   configurations already opted in by hand". That holds for the configurations that existed at the
   2026-07-20 sweep, but not for every Store unique index today: `VerifiedPurchase`'s
   `(OrderId, ProductId)` unique index declares no filter and relies on the convention
   (`MMCA.Store/Source/Modules/Catalog/MMCA.Store.Catalog.Infrastructure/Persistence/EntityConfiguration/VerifiedPurchaseConfiguration.cs`);
   it first appears, already filtered on `[IsDeleted] = 0`, in a later migration
   (`MMCA.Store/Source/Hosting/MMCA.Store.Migrations.SqlServer.Catalog/Migrations/20260906030347_AddProductReviews.cs`).
   The bullet is scoped to the configurations of that sweep.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. No decision, behavior or predicate changed: the convention registration,
the soft-delete query filter, the per-engine predicates and Store's SKU index behave as the live sections
describe.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. No decision, behavior or predicate changed: the convention registration,
the soft-delete query filter and its `IAuditableEntity` and not-owned scope behave as the live sections
describe. `ApplicationDbContext` is now a partial class split by concern (ADR-148), so the convention
registration and the query filter moved out of `ApplicationDbContext.cs` into sibling files.
1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. No decision, behavior or predicate changed: the convention is still
registered once, in the base context.
1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The decision, the per-engine predicates and the convention's
registration and scope are unchanged. The shared builder's column lookup changed, and two Trade-offs
bullets were incomplete or no longer true as written.
1. `SoftDeleteFilterSql.ColumnName`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/SoftDeleteFilterSql.cs`) no longer
   falls back to the property name. It returns the entity's own `IsDeleted` column, or the owner's for
   an owned type that shares its owner's table and schema (walked outwards through nested ownerships),
   or `null`. On `null`, `SoftDeleteUniqueIndexConvention` leaves the entity's indexes alone and
   `HasSoftDeleteFilter` (`.../Persistence/Configuration/IndexBuilderExtensions.cs`) applies only its
   `additionalFilter`, so an entity with no flag, or an owned type in a table of its own, gets no
   soft-delete predicate.
   `MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Configuration/IndexBuilderExtensionsTests.cs`
   pins these cases for the opt-in path. The Decision bullet on Cosmos now says that both paths
   return before they call the builder, rather than reading its `null`.
2. The restore collision is not only a consumer's concern. `RestoreEntityHandler`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/UseCases/Crud/Restore/RestoreEntityHandler.cs`),
   registered only by `AddEntityRestore` and only for an aggregate root that implements
   `IReactivatable`, fails on the unique index at save unless `OnRestoringAsync` is overridden to
   refuse first.
3. The Trade-offs bullet said Helpdesk has a single module with no unique index on a soft-deletable
   entity. That describes the 2026-07-20 sweep. Helpdesk's Identity module now declares a unique
   `(Email, TenantId)` index with no filter of its own, and its initial migration creates it filtered
   on `[IsDeleted] = 0`. The bullet is scoped to the sweep.

## Related
ADR-005 (decides soft-delete over erasure and owns the query filter that hides the row, but says
nothing about uniqueness: this ADR closes that gap), ADR-057 (the expand/contract CI gate, which
classifies the drop-and-recreate this convention produces as a legitimate override and cites the ADC
Identity migration as its live marker at `057-expand-contract-schema-evolution-gate.md`),
ADR-006 (one context class per engine over the shared `ApplicationDbContext`, which is why a single
convention registration reaches every module and every database).
