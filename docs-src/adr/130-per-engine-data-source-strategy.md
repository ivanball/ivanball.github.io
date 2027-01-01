# ADR-130: Per-Engine Data Source Strategy (Engine Facts Instead of Branching on the Enum)

## Status
Accepted (2026-10-01). Shipped in MMCA.Common v1.218.0 (`MMCA.Common/CHANGELOG.md`). Revised 2026-10-06: the
release status now records v1.218.0 as shipped. Refines [ADR-018](018-polyglot-persistence.md) (engine as a
routing decision) and [ADR-113](113-postgresql-as-a-first-class-engine.md) (the fourth engine) without
changing [ADR-006](006-database-per-service.md) (one sealed context class per engine, one instance per
database). Revised 2026-10-07: code references re-checked after the v1.233.0 release. Revised 2026-10-21: a
Cosmos-default host that injects the raw-SQL executor fails at resolution (at container build only in
Development), not unconditionally at startup, so it meets ADR-070's startup bar only in Development; the
replaced shape is cited through its squash commit on main. Revised 2026-10-25: re-checked for the PostgreSQL
data-source extension point v1.257.0 adds; the engine strategy is unchanged and the extension point is
recorded in ADR-113 (see Revision (2026-10-25) below). Revised 2026-10-26: code references re-checked after
the v1.261.0 release. Revised 2026-10-28: code references re-checked after the v1.265.1 release. Revised
2026-11-23: only the branching test's failure message names this record (the stale-entry test's does not).
Revised 2026-12-05 (v1.335.0): the branching gate's engine list is pinned to the `DataSource` enum, and adding
an engine includes extending it. Revised 2026-12-06: adding an engine is stated as a full checklist (engine
class and registry line, plus the enum value, context, configuration types, three settings classes including
`TenantDataSourceOverrideSettings`, the validator's checks, and for a migrated engine its migrations-assembly
properties and a design-time `Create` method, plus the branching gate's member list and allow-list). Revised
2026-12-08: code references re-checked after the v1.341.0 release (the row-version mapping read now sits in
the `ApplicationDbContext.QueryFilters.cs` partial). Revised 2026-12-18: code references re-checked after the
v1.346.0 release. Revised 2027-01-01: the explicit-key rounds live in `UnitOfWorkSaver`, a requested
explicit-key save first marks never-stored entities as Added on every engine, and the branching gate's
context-type name stems are a separate list that no test requires a new engine to join.

## Context
MMCA.Common persists through four engines named by one shipped public enum, `DataSource`
(`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IDataSourceService.cs`):
`CosmosDB`, `Sqlite`, `SQLServer` and `PostgreSQL`, the last appended
rather than inserted because the three before it are public API with fixed ordinals.

Every place the framework behaved differently per engine named an enum value or sniffed the EF
provider name, so the knowledge of what one engine can do was spread over the resolver, context
creation, model building, conventions, the soft-delete filter, the audit row-version stamp, the read
repository, transactions, migration targets and the startup initializer. Adding PostgreSQL under
ADR-113 meant finding every one of those branches by hand, and nothing in the compiler points at a
branch that was missed. Two engine facts also lived in odd places: whether a context
could hold the outbox was a separate `ApplicationDbContext.SupportsOutbox` override, and the SQL
Server identity-insert path sat inside the context factory under an engine-specific name,
`RequestIdentityInsert`. SQLite also quoted identifiers two ways: its soft-delete filter used double
quotes while its filtered-index predicates used SQL Server brackets. The prior shape is described in
the two MMCA.Common commits that replaced it, aa8297fb (the contract) and 23eff3a0 (the routing),
which reached `main` squashed into e9c28d15 (PR #469, the 1.218.0 remediation wave).

## Decision
One internal strategy object per engine answers every engine question, looked up through a static
registry keyed by the shipped enum. Call sites read engine facts; they no longer name an engine.

- **The contract.** `IDataSourceEngine`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/IDataSourceEngine.cs`)
  groups its members in three kinds: DESCRIPTIVE facts (substitution priority, entity
  configuration interface, migrations setting name, connection identity, and the connection-string
  and migrations-assembly readers), one `Capabilities` value, and BEHAVIOUR hooks
  where the engine must act rather than answer (context creation, key and table mapping, INCLUDE
  columns, column quoting, the soft-delete filter and the explicit-key dialect). The enum
  value stays the engine's identity.
- **The registry is static.** `DataSourceEngines`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngines.cs`)
  holds the four engines in one array, indexes them in a frozen dictionary, and
  exposes `For(DataSource)`, which throws `InvalidOperationException` for an unregistered value, and `All`. Its remarks record why it is not a DI service and that
  routing a fifth engine is one class plus one line in the array, while the engine as a whole also
  needs the rest of the checklist under Consequences.
- **The enum and its ordinals stay.** `DataSource` is unchanged; the registry is keyed by it
  (`DataSourceEngines.cs`), so configuration, `[UseDataSource]` attributes and anything that
  persisted or serialized an ordinal keep working.
- **Capabilities are only the facts that differ.** `DataSourceEngineCapabilities`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngineCapabilities.cs`)
  has five members, and its remarks state the rule: anything that splits the engines exactly
  along the relational line is one `IsRelational` flag, which covers same-source `.Include()`,
  transactions, raw SQL, indexes, foreign-key delete behavior, `Any(predicate)` translation and the
  framework's own tables. The other four are `Migrations` (a three-value `MigrationPolicy`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/MigrationPolicy.cs`),
  `ConnectionStringRequired`, `NullsSortFirstAscending`, and `RowVersion` (a three-value
  `RowVersionStrategy`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/RowVersionStrategy.cs`).
  The four engines answer:

  | Engine | Substitution priority | Migrations | Connection string required | IsRelational | Nulls first ascending | RowVersion | Explicit-key dialect | Column quoting |
  |---|---|---|---|---|---|---|---|---|
  | SQL Server | 0 | Always | yes | yes | yes | StoreGenerated | itself | `[col]` |
  | PostgreSQL | 1 | WhenAssemblyConfigured | no | yes | no | ClientStamped | none | `"col"` |
  | SQLite | 2 | WhenAssemblyConfigured | no | yes | yes | ClientStamped | none | `"col"` |
  | Cosmos DB | 3 | Never | no | no | yes | None | none | `[col]` (unused) |

  Sources: `SQLServerDataSourceEngine.cs`;
  `PostgreSQLDataSourceEngine.cs`; `SqliteDataSourceEngine.cs`; `CosmosDataSourceEngine.cs` (all under
  `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/`). Cosmos builds
  no soft-delete filter (`CosmosDataSourceEngine.cs`).
- **Call sites read the engine.** A context exposes its engine as `ApplicationDbContext.Engine`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.cs`).
  The resolver orders substitution by `SubstitutionPriority`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceResolver.cs`)
  and reads migration policy, migrations assemblies and connection strings through the engine;
  `PhysicalDataSource.UsesMigrations` switches on `Migrations`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/PhysicalDataSource.cs`);
  the row-version mapping and stamp read `RowVersion`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/ApplicationDbContext.QueryFilters.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/AuditSaveChangesInterceptor.cs`);
  include support reads `IsRelational`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceService.cs`);
  context creation, key mapping and the soft-delete SQL call the behaviour hooks
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/PhysicalDbContextFactory.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfiguration.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/SoftDeleteFilterSql.cs`).
  The one policy constant that still names an engine is the resolver's framework default,
  `SQLServer` (`DataSourceResolver.cs`).
- **Outbox support is the engine's relational flag.** `ApplicationDbContext.SupportsOutbox` is gone;
  the outbox routing decision reads `context.Engine.Capabilities.IsRelational`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/InProcessEventBus.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/BrokerEventBus.cs`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Interceptors/DomainEventSaveChangesInterceptor.cs`, and its synchronous `SavedChanges`).
- **Explicit-key insert is engine-neutral at the API.** `IUnitOfWork.RequestIdentityInsert` is renamed
  `RequestExplicitKeyInsert`, with no alias
  (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IUnitOfWork.cs`, documented), and so are `IDbContextFactory`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/IDbContextFactory.cs`)
  and `DbContextFactory`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/DbContextFactory.cs`).
  The engine-specific half is `IExplicitKeyInsertDialect`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/IExplicitKeyInsertDialect.cs`),
  which finds the per-table groups (grouped as `ExplicitKeyInsertGroup`, `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/ExplicitKeyInsertGroup.cs`)
  and builds the toggle statement. `DbContextFactory` delegates the save to `UnitOfWorkSaver`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/UnitOfWorkSaver.cs`),
  which keeps the engine-neutral rounds and uses the dialect only when the engine has one. SQL Server is its own
  dialect (`SQLServerDataSourceEngine.cs`) and emits `SET IDENTITY_INSERT [schema].[table] ON` or `OFF`; the
  other three return `null`, so their save runs without the per-table rounds. One step of a requested
  explicit-key save runs before the dialect check on every engine:
  `UnitOfWorkSaver.MarkNeverStoredChildrenAsAdded` marks as Added each entity tracked as Modified or
  Unchanged that has a single-column store-generated key but an empty row version, because EF otherwise
  reads the set key as an existing row and updates nothing. Cosmos has no row version and generates no key, so the step finds nothing there.
- **Raw SQL is registered only where it can run.** `AddRawSqlQueryExecutor`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`, called)
  resolves the host's framework default engine and registers `IRawSqlQueryExecutor` only when that
  engine is relational. A Cosmos-default host gets no registration, so a service that
  injects the executor fails at resolution instead of on its first statement: at container build in
  Development, where the default host validates the container, and on first resolution elsewhere.
  Both branches are tested
  (`MMCA.Common/Tests/Core/MMCA.Common.Infrastructure.Tests/DependencyInjectionInfrastructureTests.cs`).
- **SQLite quotes with double quotes everywhere.** `SqliteDataSourceEngine.QuoteColumn` returns
  `"col"` (`SqliteDataSourceEngine.cs`), the same form as its soft-delete filter, so
  filtered-index predicates on SQLite (the outbox, internal-command and push-notification `DedupKey`
  filters) change from `[Column]` to `"Column"`.
- **Settings keep their per-engine properties.** `ConnectionStringSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/ConnectionStringSettings.cs`)
  and `DataSourceEntrySettings` still carry one named property per engine (for example
  `ConnectionStringSettings.cs`; `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/DataSourceEntrySettings.cs`), and so does the per-tenant `TenantDataSourceOverrideSettings`
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`); each engine reads its own from all three (`SQLServerDataSourceEngine.cs`). A
  fifth engine adds one connection-string property per settings class. A migrated engine also has a
  migrations-assembly property on `DataSourceEntrySettings` (`DataSourceEntrySettings.cs`) and, where it takes a top-level assembly as SQL Server and PostgreSQL do, on
  `ConnectionStringSettings` (`ConnectionStringSettings.cs`); the engine names and reads
  them (`IDataSourceEngine.cs`; `SQLServerDataSourceEngine.cs`).

A source-scanning fitness test keeps new branches out:
`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DataSourceBranchingFitnessTests.cs`
fails on any `DataSource.<Engine>` reference or engine-context type check outside a file-level
allow-list keyed by each file's path under `Source/` with forward slashes, so an entry exempts
exactly one file, of the reviewed remaining references (engine classes, sealed contexts naming themselves,
settings defaults, the design-time helper, the configuration shim bases, `IndexBuilderExtensions`'
default parameter, framework-default engine requests and `FrameworkDefaultEngine`), each entry
carrying its reason. A second test, `AllowList_HasNoStaleEntries`, fails on an allow-list entry that
no longer has a hit, so the list cannot go stale. The branching test's failure message names this record; the
stale-entry message tells the reader to remove the entry and does not name it. The
detector has two lists of engine names. The `DataSource.<Engine>` names are a constant regex
alternation, `DataSourceMembers`, because a generated regex needs a constant pattern, and
`Detector_NamesEveryDataSourceMember` pins that list to `Enum.GetNames<DataSource>()`, so a new engine
fails the gate until its member is there (MMCA.Common v1.335.0, `MMCA.Common/CHANGELOG.md`). The
context-type name stems are a second alternation inside the `EngineReference` pattern, not pinned to
the enum, so the gate passes even when a new engine's context type is missing from it.

## Rationale
- **One place per engine.** An engine's behavior is now one class, and routing a fifth engine is one
  class plus one registry line (`DataSourceEngines.cs`); the code around it (enum value,
  context, configuration types, settings properties, the validator, the design-time helper and the
  branching gate) is still a known list (and Consequences below), but a missed
  branch can no longer hide in a call site, because call sites no longer hold engine branches.
- **Static because the consumers have no container.** Model-building conventions,
  `EntityTypeConfiguration.ApplyEngineConventions`, `SoftDeleteFilterSql` and `IndexBuilderExtensions`
  run where no service provider is reachable (`DataSourceEngines.cs`), and the engines are
  stateless facts about a closed enum only Common extends, so DI would add a lookup path
  that half the callers cannot use and no extensibility.
- **Fewer, truer capabilities.** A flag per relational feature would be seven booleans that always
  move together; one `IsRelational` flag says what is actually true today
  (`DataSourceEngineCapabilities.cs`), and a capability gets its own member only when an engine
  genuinely answers differently (PostgreSQL's null ordering, SQL Server's required connection string,
  the three row-version strategies).
- **Fail at resolution, not at first statement.** Registering the raw-SQL executor conditionally
  turns a call-time `NotSupportedException` on Cosmos into a resolution failure, caught at container
  build in Development and on first resolution elsewhere (`DependencyInjection.cs`). In
  Development that is a startup failure, the stance of
  [ADR-070](070-fail-fast-configuration-contract.md); elsewhere it is a lazy first-use failure,
  which ADR-070 rules out for configuration, but still earlier than the first statement.
- **One dialect per engine.** SQLite accepts both quote forms, but a model that mixes them is two
  dialects to read and to reason about; the filter and the index predicates now agree
  (`SqliteDataSourceEngine.cs`).
- **An API name that describes the request, not the engine.** `RequestExplicitKeyInsert` says what
  the caller wants; whether an engine needs a toggle to honour it is the dialect's business
  (`IExplicitKeyInsertDialect.cs`).

## Trade-offs
- **Breaking for consumers.** The `RequestIdentityInsert` rename has no alias
  (`IUnitOfWork.cs`); a Cosmos-default host that injects `IRawSqlQueryExecutor` now fails at
  resolution (container build in Development, first resolution elsewhere, `DependencyInjection.cs`); and a SQLite consumer with migrations sees a model diff on
  the outbox, internal-command and push-notification filtered indexes and needs a migration.
- **Static means not replaceable.** A consumer cannot substitute or add an engine; the registry is
  internal (`DataSourceEngines.cs`) and so is the contract (`IDataSourceEngine.cs`). That is
  the intended scope, since the enum is closed.
- **`IsRelational` is coarse by design.** An engine that is relational but lacks one of the features
  it stands for (`DataSourceEngineCapabilities.cs`) would force the flag to split.
- **Settings stay engine-shaped.** Each engine is a named property on each settings class
  (`ConnectionStringSettings.cs`, `TenancySettings.cs`), so a fifth engine touches
  every settings class and its validator, not just the engine.
- **The gate is textual.** `DataSourceBranchingFitnessTests` matches source text, so a branch written
  without naming an engine value or an engine context type (for example on a provider-name string)
  passes it; review still owns that case.
- **Cosmos carries an unused quoting answer.** It returns brackets from `QuoteColumn`
  (`CosmosDataSourceEngine.cs`) only because the interface requires one; it builds no filtered
  index.

## Alternatives rejected
- **Engines registered in DI** (weighed 2026-10-01). Engines as `IDataSourceEngine` services resolved
  from the container. Rejected because the conventions, `EntityTypeConfiguration` and the SQL builders
  run without a container (`DataSourceEngines.cs`), so they would need the static lookup anyway,
  leaving two lookup paths, and because the enum is closed so DI buys no extensibility.
  Revisit if consumers are ever allowed to contribute an engine.
- **A dictionary-keyed per-engine settings model** (rejected 2026-10-01). One `Engines` dictionary
  keyed by engine name in place of the named per-engine properties. Rejected because it breaks every
  consumer's `appsettings` and every Bicep app setting that names those keys, for no current need:
  four engines fit four properties. Revisit if the engine count grows enough that per-property
  settings become the bottleneck, and then in a release that ships the configuration migration with
  it.
- **Keep SQLite's mixed quoting** (weighed 2026-10-01). Leaving brackets in SQLite filtered-index
  predicates would have kept existing SQLite snapshots stable with no migration. Rejected by the owner
  in favor of one dialect per engine; the cost is the one-time model diff above.
- **A capability flag per relational feature** (weighed 2026-10-01). Separate booleans for include,
  transactions, raw SQL, indexes and the rest. Rejected because every engine answers them identically
  along the relational line (`DataSourceEngineCapabilities.cs`). Revisit when an engine splits
  them.
- **Keep `SupportsOutbox` as its own override.** Rejected because the outbox needs exactly the
  relational tables `IsRelational` already describes (`DataSourceEngineCapabilities.cs`); a second
  answer to the same question can disagree with the first.

## Consequences
- **Consumer upgrade.** Rename `RequestIdentityInsert` calls to `RequestExplicitKeyInsert`; on a
  Cosmos-default host, remove any `IRawSqlQueryExecutor` dependency; on SQLite with migrations, add a
  migration for the re-quoted filtered indexes.
- **Adding an engine.** Append to `DataSource` (never insert, `IDataSourceService.cs`), write
  one `IDataSourceEngine`, add it to `DataSourceEngines.Registered` (`DataSourceEngines.cs`),
  and complete the rest of the registry's checklist: a sealed context class, a
  configuration interface and base class, a connection-string property on `ConnectionStringSettings`,
  `DataSourceEntrySettings` and `TenantDataSourceOverrideSettings`, and the new property in
  `ConnectionStringSettingsValidator`'s two any-connection-string checks, which are `||` chains with
  no per-engine case
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/ConnectionStringSettingsValidator.cs`). A migrated engine also needs its migrations-assembly properties (see the settings
  bullet) and a `DesignTimeDbContextHelper` `Create` method; Cosmos, which never migrates, has none
  (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Design/DesignTimeDbContextHelper.cs`). Then add the member to `DataSourceMembers` in
  `DataSourceBranchingFitnessTests`, which `Detector_NamesEveryDataSourceMember`
  fails until it is there; add the stem of the engine's context-type name (the part before
  `DbContext`, which the pattern supplies itself) to the separate alternation in the
  `EngineReference` pattern, which no test enforces; and allow-list the new engine's strategy class, sealed
  context and configuration shim base as the existing four are, or the branching test
  fails on the new engine's own `DataSource` reference.
- **What to watch.** Allow-list growth in `DataSourceBranchingFitnessTests` beyond the three
  per-engine entries a new engine brings: any other new entry is a new engine-specific site outside
  the strategy and needs the same justification as the existing ones.

## Revision (2026-10-06)
- **Release status.** v1.218.0 has shipped (`MMCA.Common/CHANGELOG.md`); the Status block no
  longer calls it unreleased.
- **Code references.** Re-verified against current source; the audit row-version read is in
  `AuditSaveChangesInterceptor.cs`, and the factory's dialect use and `RequestExplicitKeyInsert` are in
  `DbContextFactory.cs`, behavior unchanged.

## Revision (2026-10-07)
Re-verified against current source. The decision, the engine contract, the capabilities table and the call
sites that read engine facts are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The engine contract, the registry, the capabilities table and
the call sites that read engine facts are unchanged; the raw-SQL failure timing is stated more
precisely, the Rationale no longer calls it the ADR-070 fail-fast stance outside Development, and
anchors were re-pointed.

1. **Raw-SQL failure timing.** A Cosmos-default host that injects `IRawSqlQueryExecutor` fails at
   resolution rather than on its first statement: at container build in Development, where the
   default host validates the container, and on first resolution elsewhere
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.cs`). The
   Decision, Rationale and Trade-offs no longer say it fails unconditionally at container
   validation or startup. The Rationale no longer equates it with ADR-070's fail-fast stance:
   ADR-070 validates at startup and rules out lazy first-use evaluation
   (`Website/docs-src/adr/070-fail-fast-configuration-contract.md`), which outside Development
   is what this registration does.
2. **Commit citation.** aa8297fb and 23eff3a0 are reachable only from the feature branch; the work
   reached `main` as squash commit e9c28d15 (PR #469), now cited alongside them in Context.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-25)
Re-checked against v1.257.0. The engine contract, the registry, the capabilities table and the call
sites that read engine facts are unchanged. The shared `NpgsqlDataSource` that
`INpgsqlDataSourceConfigurator` introduces is chosen inside `PostgreSQLDbContext`
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs`),
not by `IDataSourceEngine`, and only PostgreSQL connection strings reach a configurator
(`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs`),
so it adds no capability and no engine branch. The extension point, the readiness check and
PostgreSql broker that share it, and the RDS and Cloud SQL IAM token providers that use it are
recorded in [ADR-113](113-postgresql-as-a-first-class-engine.md) decision 10.

## Revision (2026-10-26)
Re-verified against current source. The engine contract, the registry, the capabilities table, the call sites
that read engine facts and the raw-SQL registration are unchanged; the resolver's engine reads are now listed
in full.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The engine contract, the registry, the capabilities table, the call sites
that read engine facts and the raw-SQL registration are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The engine contract, the registry, the capabilities table, the call sites
that read engine facts and the raw-SQL registration are unchanged; the fitness-test paragraph now says which
failure message names this record.

1. **Fitness-test failure message.** The `Remedy` constant naming ADR-130
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DataSourceBranchingFitnessTests.cs`)
   is used only by the branching test; the stale-entry test's message does not
   name the record. The Decision no longer says both failure messages do.
2. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The engine contract, the registry, the capabilities table (every engine's
values), the call sites that read engine facts and the raw-SQL registration are unchanged; the fifth-engine
checklist now covers what the code requires and the per-tenant settings class is named.

1. **Adding an engine.** The registry's remarks say one class plus one `Registered` line covers
   routing only, and list what else a fifth engine needs: a `DataSource` value, a sealed context
   class, a configuration interface and base class, connection-string properties on
   `ConnectionStringSettings`, `DataSourceEntrySettings` and `TenantDataSourceOverrideSettings`, a
   `ConnectionStringSettingsValidator` case and a `DesignTimeDbContextHelper` `Create` method
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngines.cs`).
   That list is incomplete against the code, so the Consequences checklist goes further: a migrated
   engine also has migrations-assembly properties (`DataSourceEntrySettings.cs`; `ConnectionStringSettings.cs`); only a migrated engine needs a design-time `Create`
   method (`DesignTimeDbContextHelper.cs`, none for Cosmos); the validator has no
   per-engine case, only two `||` chains the new property joins
   (`ConnectionStringSettingsValidator.cs`); and the branching gate needs the
   engine's strategy class, sealed context and configuration shim base allow-listed
   (`DataSourceBranchingFitnessTests.cs`). The Decision, Rationale and Consequences now say so
   instead of "one class plus one line".
2. **Per-tenant settings.** `TenantDataSourceOverrideSettings`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Tenancy/TenancySettings.cs`)
   carries one connection-string property per engine, and each engine reads it
   (`SQLServerDataSourceEngine.cs`); the settings bullet and trade-off now name it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The engine contract, the registry, the call sites that read engine facts,
the outbox routing and the raw-SQL registration are unchanged; the row-version mapping read now sits in a
partial file of the context.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The engine contract, the registry, the capabilities table, the call sites
that read engine facts, the outbox routing, the raw-SQL registration and the branching gate are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The engine contract and its explicit-key dialect are unchanged; the
explicit-key save and the branching gate's engine lists are now described as the code has them.

1. **Explicit-key save.** The dialect check and the per-table rounds are in
   `UnitOfWorkSaver.SaveChangesAsync`, `SaveWithExplicitKeyInsertAsync` and `SaveExplicitKeyGroupsAsync`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/Factory/UnitOfWorkSaver.cs`);
   `DbContextFactory` only delegates to it.
2. **Never-stored entities.** Before the dialect check, `UnitOfWorkSaver.MarkNeverStoredChildrenAsAdded`
   runs on every context of a requested explicit-key save, so a new child with an explicit key, added
   to an already stored parent, is inserted on SQLite and PostgreSQL as well as SQL Server. The Decision no
   longer says the save runs unchanged on an engine without a dialect.
3. **Branching gate.** The context-type name stems (the part before `DbContext`) are a literal
   alternation in the `EngineReference` pattern
   (`MMCA.Common/Tests/Architecture/MMCA.Common.Architecture.Tests/Governance/DataSourceBranchingFitnessTests.cs`),
   apart from `DataSourceMembers`, and `Detector_NamesEveryDataSourceMember` checks only the enum
   members. The Consequences checklist now lists the two edits separately, and the fitness-test
   paragraph describes both lists and names `AllowList_HasNoStaleEntries` as the stale-entry test.

## Related
[ADR-006](006-database-per-service.md) (one sealed context per engine),
[ADR-018](018-polyglot-persistence.md) (engines behind one model and the resolver),
[ADR-113](113-postgresql-as-a-first-class-engine.md) (the fourth engine),
[ADR-030](030-startup-sole-migrator.md) (the startup migrator that reads `Migrations`),
[ADR-035](035-optimistic-concurrency.md) (the row-version token `RowVersion` maps),
[ADR-095](095-soft-delete-unique-indexes.md) (the soft-delete filtered indexes whose SQLite quoting
changed), [ADR-125](125-parameterized-sql-only.md) (the raw-SQL executor now registered
conditionally). Framework version and package figures live in `MMCA.Common/FACTS.md`.
