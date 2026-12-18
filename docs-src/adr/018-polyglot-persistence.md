# ADR-018: Polyglot Persistence (Multiple Storage Engines Behind One Model)

## Status
Accepted. The framework plumbing is complete, covered by unit and integration tests
(`DataSourceResolverTests`, `CrossDataSourceDegradeConventionTests`, `EntityTypeConfigurationTests`,
`CosmosConfigurationPortabilityTests`, `MultiSourceSqliteIntegrationTests`, and others), and shipped to
production (the engine-agnostic plumbing released in Common v1.79.0; see `FACTS.md` for the current
framework version). No production entity routes to a non-SQL-Server engine today. An end-to-end
trial (ADC's Conference `Session` to Cosmos DB and `Room` to SQLite, with its child entities) was built
and tested locally, then deliberately reverted to all-SQL-Server while every framework extension point was kept.
Moving an aggregate to another engine later is a config-base-class change plus connection strings (and
one AppHost helper line), not a rewrite. This ADR records the decision and the extension point, because the
machinery is load-bearing and already in production. Revised 2026-08-29 (v1.170.0): a request for an
engine the host configures **nowhere** is served from the engine it does configure, so the
"engines never collapse into each other" rule in Decision item 4 now has one bounded exception. See
the Revision at the end.
Revised 2026-09-09: a fourth engine, PostgreSQL, joins the set
([ADR-113](113-postgresql-as-a-first-class-engine.md)). It takes a mapping identical to SQL Server's
(`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/PostgreSQLDataSourceEngine.cs:92-106`
against `SQLServerDataSourceEngine.cs:94-107`), applied through the engine-aware configuration base
(`Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfiguration.cs:77`),
so the `[UseDataSource]` axis grows by one member.
Revised 2026-09-11: the Decision below now reads four engines throughout. The 2026-09-09 note also
claimed no Decision item changed, which was wrong: the engine enum, the context list, the
connection-string keys and the health-check rule each name PostgreSQL today. ADR-113 owns the
PostgreSQL specifics (provider, naming conventions, migrations); this record keeps only the shape of
the engine axis.
Revised 2026-10-01: statements that overreached the code were corrected (Cosmos has no outbox, the
entity registry is built lazily) and citations refreshed.
Revised 2026-10-06: per-engine behavior now lives in an internal engine registry
(`DataSourceEngines`), and Cosmos's missing outbox follows from its non-relational capability rather
than a `SupportsOutbox` member.
Revised 2026-10-07: anchors refreshed after the v1.233.0 release.
Revised 2026-10-21: anchors refreshed against the Common v1.250.0 source (Aspire data-source helpers).
Revised 2026-10-26: anchors refreshed after the Common v1.261.0 release.
Revised 2026-11-23: anchors refreshed after the Common v1.314.0 release.
Revised 2026-12-06: Cosmos entities assign their own ids (the client-side `CosmosIntIdValueGenerator`
was removed in v1.324.0 and `[IdValueGenerated]` on a Cosmos entity now fails model build, so moving
an entity with a generated key to Cosmos also means dropping the attribute and assigning its id in
its factory), and the work list for adding an engine is stated.
Revised 2026-12-08: anchors refreshed after the Common v1.340.0 release (the v1.324.0
`CosmosIntIdValueGenerator` removal now sits at `MMCA.Common/CHANGELOG.md:512`).
Revised 2026-12-18: a multi-database host names its shared database through the top-level
`ConnectionStrings` section (a `DataSources:Default` entry is reserved and fails startup), and
cross-source consistency through the outbox is stated as conditional on the outbox being enabled
([ADR-100](100-outbox-opt-in-resolved-from-messaging-mode.md)).

## Context
ADR-006 (database-per-service) splits storage along the **Name** axis: several physically separate
databases, all on the same engine (SQL Server), one per service. A second, orthogonal axis is the
storage **Engine** itself. Not every aggregate fits a relational store equally well:

- High-volume public read models (for example the conference's published-session surface) suit a
  document store with cheap horizontal reads.
- Transactional modules (Identity, Sales) want relational integrity and JOINs.
- Small, self-contained, or edge/offline data suits an embedded file database.

Putting every aggregate on SQL Server is a default, not a decision. We wanted the engine to be a
**per-aggregate choice driven by access pattern**, without that choice leaking into domain or
application code, and without rewriting an entity to move it between engines.

The `DataSourceKey(Engine, Name)` pair already present for ADR-006 carries an `Engine` component, so
routing by engine was a natural extension of the same resolver, registry, and context factory rather
than a separate subsystem.

## Decision
Support four storage engines behind one entity model and one set of repository abstractions, selected
per entity configuration.

1. **`DataSource` engine enum:** `SQLServer` (full relational JOINs), `CosmosDB` (document store, no
   cross-container JOINs), `Sqlite` (JOINs within one file), `PostgreSQL` (full relational JOINs,
   ADR-113). `PostgreSQL` is appended rather than inserted alphabetically, because the three members
   above it are shipped public API whose ordinal values consumers have persisted
   (`Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IDataSourceService.cs:6-23`).
   `DataSourceKey(Engine, Name)` identifies a physical source: the **Name** axis is ADR-006, the
   **Engine** axis is this ADR. What each engine does (connection-string and migrations-assembly keys,
   key and table mapping, substitution priority, capabilities such as being relational) lives in one
   registry, `DataSourceEngines`, with one `IDataSourceEngine` per engine
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngines.cs:23-32`).
   The registry and the interface are internal (`DataSourceEngines.cs:23`, `IDataSourceEngine.cs:18`),
   not a consumer extension point: the engine set is a closed enum only Common extends
   (`DataSourceEngines.cs:9-12`). Routing a new engine takes one `IDataSourceEngine` class and one line
   in `Registered` (`:26-32`), but the engine as a whole also needs a `DataSource` member, a sealed
   context class, a configuration interface and base class, connection-string properties on
   `ConnectionStringSettings`, `DataSourceEntrySettings` and `TenantDataSourceOverrideSettings`, a
   `ConnectionStringSettingsValidator` case, and, for an engine that runs migrations, a
   `DesignTimeDbContextHelper` `Create` method (`:15-20`; the helper has one each for SQL Server,
   PostgreSQL and SQLite, `DesignTimeDbContextHelper.cs:64`, `:86`, `:107`, and none for Cosmos).
   That comment's list is not exhaustive: a relational engine that should gate readiness also needs
   its connection-string key in the Aspire database health checks, which name the three relational
   keys explicitly (`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:243-245`), and an AppHost
   `With{Engine}DataSource` helper (`Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:587`,
   `:618`, `:648`, `:674`).
2. **Engine is a one-line declaration on the entity's configuration.** A configuration derives from an
   engine shim base (`EntityTypeConfigurationSQLServer` / `EntityTypeConfigurationPostgreSQL` /
   `EntityTypeConfigurationCosmos` / `EntityTypeConfigurationSqlite`), or annotates
   `[UseDataSource(DataSource.X)]` directly
   (`Source/Core/MMCA.Common.Infrastructure/UseDataSourceAttribute.cs:14`). The
   engine-aware `EntityTypeConfiguration<TEntity, TId>` reads that attribute
   (`EntityTypeConfiguration.cs:43-46`) and hands the mapping to that engine
   (`:78`): table + schema for SQL Server and PostgreSQL, whose two mappings are deliberately
   identical, table for SQLite, container + partition key for Cosmos, plus
   the right key generation: the relational engines use server identity (`ValueGeneratedOnAdd`) for
   an entity marked `[IdValueGenerated]` and `ValueGeneratedNever` otherwise
   (`SQLServerDataSourceEngine.cs:103-106`, `PostgreSQLDataSourceEngine.cs:102-105`,
   `SqliteDataSourceEngine.cs:99-102`), and Cosmos never generates a key (item 6).
   The configuration **body is portable**: moving an entity between engines is a single attribute
   change with no body edits, except that an entity marked `[IdValueGenerated]` cannot move to Cosmos
   until it drops the attribute and assigns its id in its factory
   (`CosmosDataSourceEngine.cs:98-105`).
3. **One concrete context per engine, one instance per database.** `SQLServerDbContext`,
   `PostgreSQLDbContext`
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs:24`),
   `SqliteDbContext`, and `CosmosDbContext` are sealed contexts over the abstract `ApplicationDbContext`.
   Combined with ADR-006's "one instance per `DataSourceKey`", a host materializes one context instance
   per physical (engine, name) source.
4. **Configuration drives routing.** `DataSourceResolver` builds a per-engine logical-to-physical map
   from the engine-specific connection strings (`SQLServerConnectionString` /
   `PostgreSQLConnectionString` / `CosmosConnectionString` / `SqliteConnectionString`, each read by
   its engine: `DataSourceResolver.cs:520-521` for the top-level section and `:523-524` for a named
   entry delegate to the registry, for example `SQLServerDataSourceEngine.cs:52-63`,
   plus `CosmosDatabaseName` and a migrations assembly for the
   two server engines, `SQLServerMigrationsAssembly` and `PostgreSQLMigrationsAssembly`, which SQLite
   and Cosmos leave empty at the top level (`DataSourceResolver.cs:275`, `:307-308`;
   `SqliteDataSourceEngine.cs:74`, `CosmosDataSourceEngine.cs:72`) and which a named entry can override per source
   (`DataSourceEntrySettings.cs:37`, `:64`); a named entry also carries a `SqliteMigrationsAssembly`
   (`DataSourceEntrySettings.cs:55`, read by its engine at `SqliteDataSourceEngine.cs:77-80`)), read from either
   configuration shape: the top-level `ConnectionStrings` section, or a named entry under `DataSources`.
   Either shape supplies an engine's `Default` source on its own. The top-level value is the first
   answer; where it names nothing for that engine and the named entries declare exactly one distinct
   database on it, that database is the host's single database and becomes `Default`, which is what lets
   a host declare its databases only under `DataSources` and still route the framework-owned tables
   (outbox, inbox, scheduled jobs, audit trail) that resolve to the `Default` name
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceResolver.cs:262-297`).
   Several distinct databases with no top-level value leave `Default` empty, since there is no single
   answer: a genuinely multi-database host names the one it wants shared through the top-level
   `ConnectionStrings` section. A `DataSources:Default` entry is not an alternative: the name is
   reserved in any casing, and the settings constructor throws an `InvalidOperationException` for it
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourcesSettings.cs:34-39`).
   Logical names with no entry for an engine collapse onto that engine's `Default`; engines never
   collapse into each other. `EntityDataSourceRegistry` (and the
   `DataSourceService` facade) map every entity to its physical source in one reflection pass, built
   lazily on first access and rescanned once on a lookup miss
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/EntityDataSourceRegistry.cs:16-18`,
   `:54-63`), so routing never depends on a model already being built.
5. **Cross-engine relationships auto-degrade.** `CrossDataSourceDegradeConvention` removes FK constraints
   and navigations whose ends live in different physical sources (which now includes different engines);
   scalar FK columns plus a compensating index survive. Runtime joins flow through `INavigationPopulator`
   (ADR-002); cross-source consistency flows through the outbox (ADR-003) for every relational engine
   when the outbox is enabled: by default it is on for a broker transport and off for the in-process
   one (ADR-100,
   `Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:187`). With it off, no
   engine writes outbox rows and an asynchronous save dispatches every event it captured in-process
   with no retry (`DomainEventSaveChangesInterceptor.cs:319-325`, `:125-134`,
   `MessageBusSettings.cs:174-176`); a synchronous save dispatches nothing and leaves its events on
   the aggregate for a later asynchronous save (`DomainEventSaveChangesInterceptor.cs:137-160`).
   A Cosmos-backed aggregate has no outbox (see item 6).
6. **Cosmos specifics.** All of a module's entities share one container (so intra-module relationships
   and the navigation populators work), the entity Id is the partition key and is never generated
   (`ValueGeneratedNever`, `CosmosDataSourceEngine.cs:113`): the entity assigns its own id in its
   factory, typically a `Guid`, and an entity marked `[IdValueGenerated]` is refused with an
   `InvalidOperationException` at model build (`:98-105`), since a document store has no server
   identity and a client-side counter cannot be unique across instances. Relational-only constructs
   (indexes) are stripped at model-build time. Cosmos has no outbox table: its engine is
   registered as non-relational
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/CosmosDataSourceEngine.cs:43`),
   `CosmosDbContext` ignores the outbox and internal-command tables and skips the base model
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs:123-127`, `:139-143`),
   so its events dispatch in-process only: the save interceptor writes outbox rows only for a relational
   engine
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs:283`,
   the synchronous save path at `:148-149`),
   and `BrokerEventBus` throws when the outbox target is not relational
   (`Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs:70-77`).
7. **The host surface reads the same two shapes.** The Aspire AppHost helpers
   `With{SQLServer,PostgreSQL,Cosmos,Sqlite}DataSource` inject the `DataSources__{logicalName}__*`
   environment variables for the source they attach
   (`Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:598`, `:629`, `:659-660`, `:685`). The
   database health checks enumerate the top-level section and every named
   entry, deduplicated by connection string, so each physical relational database (SQL Server,
   PostgreSQL or SQLite) contributes exactly one readiness check and the entries that collapse onto one
   database contribute one between them; a Cosmos database contributes none
   (the per-engine enumeration at `Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:326-363`,
   deduplicated at `:352-360`, registered at `:237-285`). The requirement that a host have a
   database at all is engine-agnostic: `AddInfrastructureHealthChecks(requireDatabase)` is satisfied by
   SQL Server, PostgreSQL or SQLite, declared in either shape (`:57-61`, `:76`, the rule at `:247-253`).

## Rationale
- **Right store per access pattern, as a configuration decision.** The engine becomes an attribute on a
  configuration class, not a rewrite. The same domain entity, application handler, and repository code
  run unchanged whichever engine backs the aggregate.
- **One mental model, one set of extension points.** Polyglot persistence reuses the exact resolver, registry,
  context-factory, and degrade-convention machinery that database-per-service already needed, so there
  is no parallel data layer to maintain.
- **Portability lowers the cost of being wrong.** Because the configuration body is engine-agnostic, an
  aggregate that turns out to be a poor fit for its engine can be moved with an attribute change plus a
  data migration, not a code rewrite.

## Trade-offs
- **No cross-engine JOINs, FKs, or transactions.** This is the ADR-006 cost made sharper: across engines
  it is a hard limit, not a deployment choice. A query spanning engines (for example a public-session
  read that needs published-event Ids from a relational source) must be split into per-engine steps
  rather than one LINQ query, and consistency across relational engines is eventual via the outbox,
  which an in-process host has to opt into (ADR-100). The
  `CrossSourceSpecification` helper makes that split engine-portable (resolve principal keys, then filter
  by `FK IN (keys)` with no navigation), and the `SpecificationsDoNotNavigateToOtherEntities` fitness
  rule (the `specifications` category in ADR-015) fails the build if a parameterless specification's
  criteria navigates to another entity at all; the rule is opt-in, and specifications with constructor
  dependencies are skipped
  (`Source/Hosting/MMCA.Common.Testing.Architecture/Rules/Domain/ArchitectureRules.Specifications.cs:17-20`,
  `:38-41`).
- **Each engine carries its own operational model.** Separate EF provider, separate migration story
  (Cosmos has no relational migrations), separate backup/restore and cost profile. Adding an engine to a
  deployment is a real operational commitment, not just a connection string.
- **Cosmos constraints leak into modeling.** Container-per-module and Id-as-partition-key are not
  relational concepts, and Cosmos removes the generated-key option: a self-assigned id is already the
  relational default, but `[IdValueGenerated]` is opt-in there
  (`Source/Core/MMCA.Common.Domain/Extensions/EntityTypeExtensions.cs:48-50`) and refused on Cosmos.
  An aggregate moved to Cosmos must tolerate all three. It
  also gives up the outbox: its events dispatch in-process only, and broker mode cannot target it.
- **Latent today.** The plumbing is complete, tested, and in production, but no production entity uses a
  non-SQL engine, so the cross-engine paths (degrade across engines, the `CrossSourceSpecification`
  helper) are proven by tests and a reverted local trial rather than by production load until the
  first migration ships. Cosmos self-assigned ids are proven by tests alone
  (`Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/CosmosGeneratedKeyTests.cs`):
  the local trial predates them, and the trial aggregate's `[IdValueGenerated]` children (for example
  `MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionSpeaker.cs:13`)
  would now fail model build on Cosmos.

## Related
ADR-006 (database-per-service: the **Name** axis this ADR's **Engine** axis is orthogonal to; they share
`DataSourceKey`), ADR-002 (navigation populators bridge the relationships the degrade convention strips
across sources), ADR-003 (the outbox is the cross-source, and cross-relational-engine, consistency
mechanism; Cosmos has none), ADR-100 (the outbox is on by default only for a broker transport),
ADR-113 (PostgreSQL as the fourth engine: provider, naming conventions, and migrations).

## Revision (2026-08-29): engine substitution for a single-engine host

Decision item 4 says engines never collapse into each other, and that held while every host in this
workspace configured SQL Server. A host that configures **only** SQLite (or only Cosmos) broke on it,
because the engine choice for the framework's own tables is not made by that host: `Outbox:DataSource`,
`Scheduler:DataSource` and `AuditTrail:DataSource` all default to `SQLServer`. Honoring that default
literally handed the scheduler, the outbox, the audit trail, the refresh-session store and
`DbContextFactory`'s transaction coordination a physical source with an empty connection string, and
the first query each ran failed with "The ConnectionString property has not been initialized"
(`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceResolver.cs:109-119`). The
host built, started, and reported healthy first.

The rule is now: **a request naming an engine the host configures nowhere is served from the engine the
host does configure.**

- The resolver records which engines carry a connection string anywhere, top-level or on a named
  `DataSources` entry, while it builds the per-engine maps (`DataSourceResolver.cs:68-76`, the
  predicate at `:135-140`; the named-entry half of that rule is what
  `DataSourceResolverTests.cs:351-372` exercises).
- The substitute is the first configured engine in a fixed preference order, `SQLServer`, then
  `PostgreSQL`, then `Sqlite`, then `CosmosDB` (`:29-30`, selected at `:78-81`). Relational first
  because every table the framework owns is relational, the two server engines ahead of SQLite because
  a host that configures one means it to carry those tables, and SQL Server first so a host that
  configures SQL Server at all keeps exactly the routing it had.
- `ResolveLogical` maps the requested engine through `SubstituteUnconfiguredEngine` before it looks
  anything up (`:93`, the substitution at `:128-129`), which returns the request unchanged whenever
  the host configures that engine.
- A host that configures no database at all substitutes nothing (`:41-46`): there is nothing to
  substitute to, and its startup validation is what fails, not its first query.
- A substitute other than SQL Server is announced once at startup, naming the engine and the framework
  tables it now serves (`:83-89`, message at `:501-502`).

**Nothing moves for a host that configures the requested engine**, so a SQL-Server-only host and a
genuine polyglot host that configures two engines resolve exactly as this record describes; only a
request that could not have been served at all is redirected (`:120-124`, the behavior itself at
`:128-129`). The pinned tests cover both
directions (`Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/DataSourceResolverTests.cs`).

The companion change is that startup validation stopped assuming SQL Server. A `[Required]` annotation
on `SQLServerConnectionString` encoded "SQL Server is the only engine a host can boot on" and failed a
SQLite-only host whose every entity resolved to a configured database. It is replaced by
`ConnectionStringSettingsValidator`
(`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/ConnectionStringSettingsValidator.cs:30`), registered
with `ValidateOnStart`, which accepts a connection string for **any** of the four supported engines,
either top-level or on a named `DataSources` entry (`:51-53`, the two checks at `:57-61` and
`:68-74`). The rule is not weakened for the hosts
that do run on SQL Server: a host with no connection string anywhere still fails to start, with a
message naming both configuration shapes and every engine key (`:38-44`), because silently booting one trades a clear
startup failure for a failure on the first query.

## Revision (2026-10-01)

No decision changed; this pass corrects statements that overreached the code and refreshes stale
citations. Decision items 5 and 6, the Trade-offs and Related now say that the outbox carries
cross-source consistency only for the relational engines: a Cosmos-backed aggregate has no outbox
(`Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/CosmosDbContext.cs:119-121`), so its
events dispatch in-process only and `BrokerEventBus` refuses it as an outbox target
(`Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs:70-77`). Item 7 now says a Cosmos
database contributes no readiness check, since only the three relational engines are enumerated
(`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:213-238`). Item 4 now describes
`EntityDataSourceRegistry` as built lazily on first access with one rescan on a miss
(`EntityDataSourceRegistry.cs:16-18`), and names the per-entry `SqliteMigrationsAssembly`
(`DataSourceEntrySettings.cs:53`). The `SpecificationsDoNotNavigateToOtherEntities` trade-off now
states that the rule is opt-in, inspects only parameterless specifications, and flags any navigation
(`ArchitectureRules.Specifications.cs:17-20`). Re-anchored: the shared SQL Server and PostgreSQL
switch arm (`EntityTypeConfiguration.cs:84-85`), the connection-string switches
(`DataSourceResolver.cs:478-485`, `:487-494`), and the health-check code, which moved from
`Extensions.cs` into the partial `Extensions.Health.cs`.

## Revision (2026-10-06)

No decision changed; the per-engine code moved behind an internal registry and this pass follows it.

- Decision item 1 now names the `DataSourceEngines` registry of `IDataSourceEngine` implementations
  (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngines.cs:19-28`)
  and says it is internal, not a consumer extension point (`:9-12`).
- Item 2 and the Status no longer describe a switch arm shared by SQL Server and PostgreSQL:
  `EntityTypeConfiguration.cs:77` delegates to the engine, and the two engines carry identical
  mappings (`SQLServerDataSourceEngine.cs:94-107`, `PostgreSQLDataSourceEngine.cs:92-106`).
- Item 4 no longer describes connection-string switch arms: the resolver delegates each read to the
  engine (`DataSourceResolver.cs:499-503`).
- Item 6 no longer cites a `SupportsOutbox` member, which no longer exists: Cosmos is registered as
  non-relational (`CosmosDataSourceEngine.cs:44`), and both the save interceptor and `BrokerEventBus`
  gate on that capability.
- The 2026-08-29 substitution behavior is unchanged, at new locations: the preference order is now
  derived from each engine's `SubstitutionPriority` (`DataSourceResolver.cs:35-36`, picked at `:80`
  through `:164-168`), the configured engines are computed after the per-engine maps are built
  (`:74-79`, predicate `:174-179`), the substitution itself is at `:96` and `:127-128`, and the startup
  message is at `:505`.
- Anchors in the live sections were re-verified against current source.

## Revision (2026-10-07)

Re-verified against current source. No decision changed: the engine registry, the default-seed rule,
the per-entry migrations assemblies, the relational-only outbox and the 2026-08-29 substitution rule
all behave as described. Only line anchors moved, including several the 2026-10-06 pass reported as
re-verified when they were not.

1. Decision item 4 now cites the engine that reads a named entry's `SqliteMigrationsAssembly`
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/SqliteDataSourceEngine.cs:77-80`):
   the resolver never names that property and reaches it through
   `GetMigrationsAssembly` (`DataSourceResolver.cs:429`, `:458-459`).
2. Decision item 6 now also cites the synchronous save path's relational gate
   (`DomainEventSaveChangesInterceptor.cs:141`) next to the outbox-write gate (`:257`).
3. The 2026-08-29 substitution behavior sits at these current locations: the preference order from
   each engine's `SubstitutionPriority` (`DataSourceResolver.cs:35-36`; SQL Server 0 at
   `SQLServerDataSourceEngine.cs:29`, PostgreSQL 1 at `PostgreSQLDataSourceEngine.cs:27`, SQLite 2
   at `SqliteDataSourceEngine.cs:26`, Cosmos 3 at `CosmosDataSourceEngine.cs:28`), the per-engine
   map loop (`DataSourceResolver.cs:75-78`), the configured engines (`:80`, predicate `:175-180`),
   the pick (`:81` through `:165-169`), the substitution call and body (`:97`, `:128-129`), the
   no-database case that substitutes nothing (`:47-52`, `:165-169`, `:129`), and the startup message
   (`:506`).
4. Anchors re-verified against current source: `DataSourceResolver.cs:500-501` and `:503-504`
   (connection-string reads), `:219-277` (default seed), `:255` and `:287-288` (top-level migrations
   assembly), `DataSourceEntrySettings.cs:37`, `:55`, `:64` (per-entry migrations assemblies), and
   `DomainEventSaveChangesInterceptor.cs:257` (relational outbox gate).

## Revision (2026-10-21)

Re-verified against current source. No decision changed: the four Aspire AppHost helpers
`With{SQLServer,PostgreSQL,Cosmos,Sqlite}DataSource` still inject the
`DataSources__{logicalName}__*` environment variables for the source they attach. Only their line
anchors moved.

1. Anchors re-verified against current source: Decision item 7 now cites the environment-variable
   writes in `Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`: SQL Server at `:540`
   (helper declared at `:530`), PostgreSQL at `:570` (declared at `:560`), Cosmos at `:599-600`
   (connection string plus database name, declared at `:589`), and SQLite at `:624` (declared at
   `:614`).

## Revision (2026-10-26)

Re-verified against current source (Common v1.261.0). No decision changed: the four sealed engine
contexts, the registry-delegated connection-string reads, the default-seed rule, the top-level
migrations assembly that only the two server engines carry, the relational-only outbox gate, the
Aspire data-source helpers and the deduplicated relational health checks all behave as described.
No production entity routes to a non-SQL-Server engine: the ADC, Store and Helpdesk sources carry
no `EntityTypeConfigurationCosmos`, `EntityTypeConfigurationSqlite`, `EntityTypeConfigurationPostgreSQL`
or `[UseDataSource(...)]`. Only line anchors moved.

1. Anchors re-verified against current source: `PostgreSQLDbContext.cs:24` (sealed context);
   `DataSourceResolver.cs:519-520` and `:522-523` (connection-string reads, delegating to the engine
   registry), `:261-296` (`ResolveDefaultSeed`: top-level branch `:266-276`, single distinct database
   `:278-294`, empty `Default` otherwise), `:274` and `:306-307` (top-level migrations assembly);
   `DomainEventSaveChangesInterceptor.cs:259` (outbox-write gate) and `:143` (synchronous save path);
   `Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:541` (SQL Server, helper declared at
   `:531`), `:571` (PostgreSQL, `:561`), `:600-601` (Cosmos connection string plus database name,
   `:590`) and `:625` (SQLite, `:615`); `Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:268-305`
   (per-engine enumeration, deduplicated by connection string at `:294-302`), `:216-249`
   (registration) and `:225-231` (the `requireDatabase` rule). Unchanged and still correct:
   `SQLServerDataSourceEngine.cs:52-63`, `SqliteDataSourceEngine.cs:74`, `:77-80`,
   `CosmosDataSourceEngine.cs:73`, `DataSourceEntrySettings.cs:37`, `:55`, `:64`, and
   `Extensions.Health.cs:69-73`.

## Revision (2026-11-23)

Re-verified against current source (Common v1.314.0). No decision changed: the `[UseDataSource]`
attribute, the engine-delegated mapping, the registry-delegated connection-string reads, the
default-seed rule, the top-level migrations assembly only the two server engines carry, the Aspire
data-source helpers, the deduplicated relational-only health checks and the 2026-08-29 substitution
rule all behave as described. Only line anchors moved.

1. The 2026-08-29 substitution behavior sits at these current locations in
   `Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceResolver.cs`: the
   preference order (`:35-36`), the per-engine map loop (`:75-78`), the configured engines (`:80`,
   `ConfiguredEngines` at `:173-179`, predicate `HasAnyConnectionString` at `:195-200`), the pick
   (`:81` through `PickSubstituteEngine` at `:185-189`), the no-database case that substitutes
   nothing (`:47-52`, the `?? engine` fallback at `:129`), and the startup message (`:526`). Still
   correct as that revision cites them: `:93`, `:128-129`, `:83-89`, `:109-119` and `:120-124`.
2. Anchors re-verified against current source: `UseDataSourceAttribute.cs:14` (class declaration);
   `EntityTypeConfiguration.cs:78` (the `DataSourceEngines.For(engine).ApplyKeyAndTableMapping`
   call); `DataSourceResolver.cs:520-521` and `:523-524` (connection-string reads, delegating to the
   engine registry), `:262-297` (`ResolveDefaultSeed`), `:275` and `:307-308` (top-level migrations
   assembly); `Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:596` (SQL Server, helper
   declared at `:586`), `:626` (PostgreSQL, `:616`), `:655-656` (Cosmos connection string plus
   database name, `:645`) and `:680` (SQLite, `:670`);
   `Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:326-363` (`RelationalSources`,
   deduplicated by connection string at `:352-360`), `:237-285` (`AddDatabaseHealthChecks`, which
   enumerates only the three relational keys at `:243-245`), `:247-253` (the `requireDatabase`
   throw), and `:57-61` and `:76` (the `requireDatabase` parameter and
   `AddInfrastructureHealthChecks`). The Status note dated 2026-09-09 still cites
   `EntityTypeConfiguration.cs:77`; the call is at `:78`.

## Revision (2026-12-06)

Re-verified against current source. The engine registry, the engine-delegated mapping, the
top-level migrations assembly only the two server engines carry, the relational-only outbox gate,
the Aspire data-source helpers and the 2026-08-29 substitution rule all behave as described. Cosmos
key generation moved: the client-side `CosmosIntIdValueGenerator` was removed in v1.324.0
(`MMCA.Common/CHANGELOG.md:443`), and the work list for adding an engine was understated.

1. Decision items 2 and 6 and the Trade-offs no longer describe client-side Cosmos id generation. The
   Cosmos engine maps the key `ValueGeneratedNever`
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/CosmosDataSourceEngine.cs:113`),
   so a Cosmos entity assigns its own id in its factory (typically a `Guid`), and an entity marked
   `[IdValueGenerated]` throws `InvalidOperationException` at model build (`:98-105`), because a
   client-side counter cannot be unique across instances or a restart. Decision item 2 now states
   the relational key rule precisely (server identity only for an `[IdValueGenerated]` entity,
   `ValueGeneratedNever` otherwise: `SQLServerDataSourceEngine.cs:103-106`,
   `PostgreSQLDataSourceEngine.cs:102-105`, `SqliteDataSourceEngine.cs:99-102`) and that such an
   entity must drop the attribute and assign its id before it can move to Cosmos. The Trade-offs now
   credit Cosmos self-assigned ids to `CosmosGeneratedKeyTests` alone: the reverted local trial
   predates the change, and its `Session` children carry `[IdValueGenerated]`
   (`MMCA.ADC/Source/Modules/Conference/MMCA.ADC.Conference.Domain/Sessions/SessionSpeaker.cs:13`,
   `SessionCategoryItem.cs:13`, `SessionQuestionAnswer.cs:13`, `SessionAiScore.cs:12`). The Status
   sentence calling an engine move "a config-base-class change plus connection strings" is left as
   written (earlier Status sentences are not rewritten); the 2026-12-06 Status clause carries the
   Cosmos exception.
2. Decision item 1 now states the work list for a new engine from the registry's own comment
   (`DataSourceEngines.cs:15-20`): the `IDataSourceEngine` class and the `Registered` line are only
   the routing part; the engine also needs a `DataSource` member, a sealed context class, a
   configuration interface and base class, connection-string properties on `ConnectionStringSettings`,
   `DataSourceEntrySettings` and `TenantDataSourceOverrideSettings`, a
   `ConnectionStringSettingsValidator` case, and, for an engine that runs migrations, a
   `DesignTimeDbContextHelper` `Create` method (`DesignTimeDbContextHelper.cs:64`, `:86`, `:107`;
   none for Cosmos). That comment omits two host-side items, also named now: the relational
   connection-string keys hard-coded in the Aspire database health checks
   (`Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:243-245`) and an AppHost
   `With{Engine}DataSource` helper (`Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:587`).
3. Anchors re-verified against current source: `DataSourceEngines.cs:23-32` (the registry, declared
   `internal` at `:23`, `Registered` at `:26-32`), `:9-12` (closed-enum rationale),
   `IDataSourceEngine.cs:18`; `EntityTypeConfiguration.cs:43-46` and `:78`; `DataSourceResolver.cs:275`
   and `:307-308`, `SqliteDataSourceEngine.cs:74` and `CosmosDataSourceEngine.cs:72` (top-level
   migrations assembly); `CosmosDataSourceEngine.cs:43` (`IsRelational: false`);
   `DomainEventSaveChangesInterceptor.cs:283` (outbox-write gate) and `:148-149` (synchronous save
   path); `Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:598` (SQL Server, helper declared at
   `:587`), `:629` (PostgreSQL, `:618`), `:659-660` (Cosmos connection string plus database name,
   `:648`) and `:685` (SQLite, `:674`). The Status note dated 2026-09-09 still cites
   `EntityTypeConfiguration.cs:77`, and the 2026-10-07 revision cites Cosmos `SubstitutionPriority` at
   `CosmosDataSourceEngine.cs:28`; the current lines are `:78` and `:27`, left as written because
   those dated notes are historical.

## Revision (2026-12-08)

Re-verified against current source. No decision changed: the engine registry, the engine-delegated
mapping, the Cosmos `ValueGeneratedNever` key and the model-build refusal of `[IdValueGenerated]`,
the relational-only outbox gate and the 2026-08-29 substitution rule all behave as described. The
live sections need no edit; only anchors inside the dated revisions moved, and those revisions stay
as written.

1. Anchors re-verified against current source: the v1.324.0 removal of `CosmosIntIdValueGenerator`
   is at `MMCA.Common/CHANGELOG.md:512` (inside the `[1.324.0]` section, `:496`), not the `:443`
   the 2026-12-06 revision cites. The 2026-08-29 substitution behavior sits in
   `Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceResolver.cs` at: the
   preference order (`:35-36`), the no-database case (`:47-52`), the per-engine map loop
   (`:75-78`), the configured engines and the pick (`:80-81`, `HasAnyConnectionString` at
   `:195-200`), the startup message (`:526`), `ResolveLogical` (`:93`), the substitution call
   (`:97`) and body (`:128-129`), and the doc comment quoting "The ConnectionString property has
   not been initialized" (`:109-119`). The 2026-10-01 and 2026-10-06 revisions cite
   `CosmosDbContext.cs:119-121`, `Extensions.Health.cs:213-238`, `DataSourceEntrySettings.cs:53`,
   `CosmosDataSourceEngine.cs:44` and resolver lines `:96`/`:127-128`; the current lines are
   `:123-127`, `:237-285`, `:55`, `:43` and `:97`/`:128-129`, as the live sections already cite.
   Cosmos `SubstitutionPriority` is at `CosmosDataSourceEngine.cs:27`.

## Revision (2026-12-18)

Re-verified against current source. The engine registry, the engine-delegated mapping, the
default-seed rule, the Cosmos key rule and the relational-only outbox gate all behave as described.
Two statements in the live sections were wrong or too broad and are corrected: how a multi-database
host names its shared database, and when the outbox carries cross-source consistency.

1. Decision item 4 no longer tells a multi-database host to add a `DataSources:Default` entry. That
   name is reserved, compared case-insensitively, and the `DataSourcesSettings` constructor throws an
   `InvalidOperationException` for it
   (`Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourcesSettings.cs:34-39`),
   so a host that followed the old text failed at startup. The shared database is named through the
   top-level `ConnectionStrings` section (`DataSourceResolver.cs:252-255`). The rejection is pinned by
   `Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DataSources/DataSourceResolverTests.cs:133-144`.
2. Decision item 5, the Trade-offs and Related now say that cross-source consistency flows through the
   outbox only when the outbox is enabled. An unset `MessageBus:EnableOutbox` resolves to on for a
   broker transport and off for the in-process one
   (`Source/Core/MMCA.Common.Infrastructure/Messaging/MessageBusSettings.cs:187`, ADR-100). With it
   off, a save writes no outbox rows on any engine. An asynchronous save dispatches every event it
   captured in-process (`DomainEventSaveChangesInterceptor.cs:283`, `:319-325`, `:125-134`), and a
   failed handler is logged and not retried (`MessageBusSettings.cs:174-176`). A synchronous save
   cannot await the dispatcher, so it leaves its events on the aggregate for a later asynchronous
   save (`DomainEventSaveChangesInterceptor.cs:137-160`), pinned by
   `Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/Interceptors/DomainEventSaveChangesInterceptorOutboxDisabledTests.cs:118-133`.
3. Anchors re-verified against current source: the `CosmosIntIdValueGenerator` removal is in the
   `[1.324.0]` section of `MMCA.Common/CHANGELOG.md`, cited here by section because each release adds
   entries above it and moves the line the 2026-12-08 notes give; `DataSourceResolver.cs:262-297`
   (`ResolveDefaultSeed`); `EntityTypeConfiguration.cs:78` (the engine mapping call);
   `DomainEventSaveChangesInterceptor.cs:283` (outbox-write gate) and `:148-149` (synchronous save
   path); `BrokerEventBus.cs:70-77` (the non-relational refusal).
