# ADR-113: PostgreSQL as a First-Class Engine

## Status
Accepted (2026-09-09). Extends [ADR-006](006-database-per-service.md) (one sealed context class per
engine) and [ADR-018](018-polyglot-persistence.md) (engine as a routing decision) with a fourth
engine. Revised 2026-10-01 (the Helpdesk canary and the `--database postgresql` template choice
are shipped, the canary as an advisory template-generated job; see Revision below). Revised
2026-10-06: engine behavior is delegated to a `PostgreSQLDataSourceEngine` in the `DataSourceEngines`
registry rather than per-site switch arms. Revised 2026-10-07: anchors refreshed after the
v1.233.0 release. Revised 2026-10-21: anchors refreshed after the v1.250.0 release and the
Helpdesk template-staging changes. Revised 2026-10-25: PostgreSQL connection customization goes
through `INpgsqlDataSourceConfigurator`, one shared `NpgsqlDataSource` per connection string for the
context, the readiness check and the PostgreSql broker, with the RDS and Cloud SQL IAM token
providers as its users; decisions 2 and 8 are extended and decision 10 is new. See Revision
(2026-10-25) at the end. Revised 2026-10-26: decision 4 corrected (SQLite quotes outbox filter
columns with double quotes like PostgreSQL, and only SQL Server and Cosmos answer brackets), decision
9 gains the periodic-password-provider test, and anchors refreshed after the v1.257.0 and v1.261.0
releases. Revised 2026-10-28: anchors refreshed after the v1.265.1 release. Revised 2026-11-12:
decision 10 gains a third user, the Azure Entra token login (`AddAzurePostgreSqlEntraAuthentication`,
opt-in, not tried against a live server; [ADR-134](134-cloud-neutral-core-vendor-adapters.md)).
Revised 2026-11-23: the PostgreSQL readiness check is the framework's own `PostgreSqlHealthCheck`
(no `AddNpgSql` call), the template injects one package id the rename cannot reach, Npgsql is versioned
per target framework (10.x on net10.0, 11.x on net11.0), and anchors refreshed after the v1.315.0
release. Revised 2026-12-06: the engine-registry containment is narrowed to routing (a fifth engine
also needs an enum value, a context, configuration types, connection-string settings, a validator
case and a design-time method), and anchors refreshed after the v1.337.0 release. Revised
2026-12-08: decision 9 lists the whole PostgreSQL tier (outbox partial indexes, batched delete,
internal-command lane, broker transport and lease renewal), the namespace-cycle note describes the
scheduler's model contributor, and anchors refreshed after the v1.341.0 release. Revised 2026-12-18:
anchors refreshed after the v1.346.0 release.

## Context
The framework has shipped three database engines since its first release: SQL Server, Azure Cosmos DB
and SQLite. Every one of them is reached the same way, because [ADR-006](006-database-per-service.md)
fixed the shape: **one sealed `DbContext` class per engine, one instance per physical database**, over
the abstract `ApplicationDbContext`. [ADR-018](018-polyglot-persistence.md) then made polyglot
persistence a routing decision rather than a rewrite: an entity declares its engine on its
configuration base class, and `DataSourceResolver` / `EntityDataSourceRegistry` decide which physical
database it lands in.

PostgreSQL was absent from that list, and its absence is not a technical gap so much as an
evaluation one. In the 2026-09-09 framework gap analysis, a survey of ten "top .NET open-source
backend" lists used to position this framework, PostgreSQL is named in six and is the default engine
in most of the repositories studied. A reader who runs on PostgreSQL, sees SQL Server / Cosmos /
SQLite and stops reading has never reached the architecture the framework is actually about. The
engine list is the first filter, and the framework was failing it.

The one-context-per-engine design is what makes closing that gap contained rather than invasive. A
new engine is not a new abstraction: it is an appended `DataSource` value, a configuration interface
and base, a sealed context, connection-string settings and their validator case, a design-time
factory, one engine class in the `DataSourceEngines` registry, an AppHost extension and a health
check. Beyond that one enum member in Application, nothing in Domain, Application, or any
consumer's handler code has an opinion about it.

Three things about PostgreSQL are genuinely different from the engines already supported, and each
one produces a runtime failure rather than a compile error:

1. **Identifier quoting inside index predicates.** The framework's outbox declares three partial
   indexes whose filters were written as SQL Server literals (`[ProcessedOn] IS NULL`). SQLite
   accepts bracketed identifiers for SQL Server compatibility; PostgreSQL rejects them outright, at
   `CREATE INDEX`.
2. **Boolean comparison.** The soft-delete predicate is `IsDeleted = 0`. On PostgreSQL the column is
   a real `boolean`, and comparing one with an integer is a type error, so the partial unique index
   that lets a soft-deleted row free its unique slot never gets created at all.
3. **Timestamp kinds.** Npgsql maps `DateTime` to `timestamp with time zone` and refuses to write a
   value whose `Kind` is not `Utc`. The framework's own stamps are always UTC (the audit interceptor
   uses `TimeProvider.GetUtcNow().UtcDateTime`), but a consumer's own property, a value deserialized
   from JSON, or a value read from a legacy row can arrive `Unspecified`, and that single value
   throws at save time.

Every one of those builds a perfectly valid EF model. A model-level test cannot see any of them.

## Decision
**PostgreSQL is added as a fourth first-class engine, mirroring the SQL Server footprint one for one,
and differing from it only where the server forces a difference.**

1. **The engine enum grows by one member, appended.** `DataSource.PostgreSQL`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IDataSourceService.cs:16-22`)
   is declared last rather than alphabetically. The three existing members are shipped public API
   with fixed ordinal values (`CosmosDB = 0`, `Sqlite = 1`, `SQLServer = 2`), and renumbering them
   would break every consumer that persisted or serialized one. The addition is purely additive:
   no existing public signature changes.

2. **One sealed context, built like the SQL Server one.** `PostgreSQLDbContext`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs:24`)
   calls `UseNpgsql` with the resolved connection string, the per-source migrations assembly, the
   configured command timeout and the same retry-on-failure posture `SQLServerDbContext` uses
   (`OnConfiguring` at `PostgreSQLDbContext.cs:56-80`, `ConfigureNpgsql` at `:82-106`, retry at
   `:102-105`), and suppresses `PendingModelChangesWarning` for the same microservice-extraction
   reason (`PostgreSQLDbContext.cs:77`). The engine's per-site behavior (what the former switch
   arms answered) lives in one `PostgreSQLDataSourceEngine`
   (`.../Persistence/DataSources/Engines/PostgreSQLDataSourceEngine.cs:17`), registered in the
   `DataSourceEngines` registry (`.../DataSources/Engines/DataSourceEngines.cs:26-32`):
   `PhysicalDbContextFactory` delegates to its `CreateDbContext`
   (`.../DbContexts/Factory/PhysicalDbContextFactory.cs:32`, `PostgreSQLDataSourceEngine.cs:85`) and
   `ApplyConfigurationsForEntitiesInContext` reads its `EntityConfigurationInterface`
   (`.../DbContexts/ApplicationDbContext.Model.cs:207`, `PostgreSQLDataSourceEngine.cs:30`). When an
   `INpgsqlDataSourceConfigurator` is registered, `UseNpgsql` receives the shared `NpgsqlDataSource`
   for the physical source's connection string instead of the string itself; with none registered the
   connection-string call is unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs:63-71`,
   decision 10).

3. **The mapping is the SQL Server mapping, not PostgreSQL house style.**
   `EntityTypeConfigurationPostgreSQL<TEntity, TIdentifierType>`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfigurationPostgreSQL.cs:21-22`)
   is a shim carrying `[UseDataSource(DataSource.PostgreSQL)]`, exactly like its SQL Server and
   SQLite peers, and the engine-aware base delegates to the engine's `ApplyKeyAndTableMapping`
   (`EntityTypeConfiguration.cs:78`), where PostgreSQL applies the SAME mapping as SQL Server
   (`PostgreSQLDataSourceEngine.cs:92`): a table per entity inside the module schema, PascalCase identifiers, an identity key. Moving an
   entity between the two engines is a base-class change with no configuration-body edits, which is
   the ADR-018 promise. **No `snake_case` naming convention is imposed.** A naming-convention plugin
   is a host-level choice with real migration consequences, and imposing one would make the two
   engines' schemas diverge for a reason that has nothing to do with either engine's capabilities.

4. **The two predicate differences are handled at their single source.** `SoftDeleteFilterSql.Build`
   answers `"IsDeleted" = false` for PostgreSQL and keeps `[IsDeleted] = 0` for SQL Server
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/SoftDeleteFilterSql.cs:35`,
   delegating to the engine's `BuildSoftDeleteFilter`, PostgreSQL at
   `PostgreSQLDataSourceEngine.cs:116`),
   so the automatic convention and the opt-in `HasSoftDeleteFilter` extension can never disagree.
   The outbox filters are built through one `QuoteColumn` helper
   (`.../DbContexts/ApplicationDbContext.FrameworkTables.cs:22-23`, delegating to
   `SoftDeleteFilterSql.QuoteColumn` at `SoftDeleteFilterSql.cs:70-71` and on to the engine) that
   returns brackets for SQL Server (`.../DataSources/Engines/SQLServerDataSourceEngine.cs:114`) and
   SQL-standard double quotes for PostgreSQL (`PostgreSQLDataSourceEngine.cs:113`) and SQLite
   (`SqliteDataSourceEngine.cs:112`, whose soft-delete filter is `"IsDeleted" = 0` at `:115`).
   Cosmos answers brackets too (`CosmosDataSourceEngine.cs:126`) but builds no soft-delete filter
   (`null` at `:129`). `IncludeColumns` (`ApplicationDbContext.FrameworkTables.cs:46-50`) asks the
   engine for the provider's own `IncludeProperties` overload (`PostgreSQLDataSourceEngine.cs:109-110`),
   so each provider gets its own form.

5. **Timestamps are normalized in the model, never with the process-wide switch.**
   `PostgreSQLDbContext.ConfigureConventions` maps every `DateTime` (and, through the same entry,
   every `DateTime?`) to `timestamp with time zone` through `UtcDateTimeConverter`
   (`PostgreSQLDbContext.cs:116-126`, the `DateTime` mapping at `:123-125`,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/UtcDateTimeConverter.cs:25-40`).
   The converter treats `Unspecified` as already-UTC (the framework's own convention) and genuinely
   converts a `Local` value rather than relabelling it. **`Npgsql.EnableLegacyTimestampBehavior` is
   deliberately NOT used**: it is an `AppContext` switch that changes the mapping for every Npgsql
   connection in the process, including ones the framework does not own, and it stores timestamps
   without a time zone, which loses the guarantee that a stored audit stamp means UTC.

6. **A PostgreSQL source migrates only when it names a migrations assembly.**
   `PhysicalDataSource.UsesMigrations` answers true for PostgreSQL only when
   `PostgreSQLMigrationsAssembly` is set (`.../DataSources/PhysicalDataSource.cs:42-48`, the engine
   declaring `MigrationPolicy.WhenAssemblyConfigured` at `PostgreSQLDataSourceEngine.cs:40`), which is
   the SQLite rule rather than the SQL Server one. SQL Server always migrates because hosts have
   depended on that since the first release; PostgreSQL ships with no such host, so a source with
   nothing to apply is created outright by `DatabaseInitializationExtensions`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs:90-105`)
   instead of being migrated into an empty schema. `DesignTimeDbContextHelper.CreatePostgreSQL`
   (`.../DbContexts/Design/DesignTimeDbContextHelper.cs:86`) scaffolds the migrations when a host
   wants them.

7. **Configuration keys mirror SQL Server's, per engine.** `PostgreSQLConnectionString` and
   `PostgreSQLMigrationsAssembly` exist on both the top-level `ConnectionStrings` section and each
   named `DataSources` entry, and the resolver reads each engine's OWN top-level migrations assembly,
   so a mixed-engine host can never scaffold its PostgreSQL Default source from the SQL Server
   snapshot. Per-tenant routing takes `PostgreSQLConnectionString` too. In the resolver's substitute
   ordering (which serves the framework's own SQL-Server-defaulted tables on a single-engine host)
   PostgreSQL sits between SQL Server and SQLite: a host that configures a server engine means it to
   carry the outbox, inbox, scheduler and audit-trail tables.

8. **Readiness and orchestration are peers, not extras.**
   `AddInfrastructureHealthChecks()` registers one readiness check per declared PostgreSQL database
   (sources collected at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs:244`,
   looped at `:263-278`). The check is the framework's own `PostgreSqlHealthCheck`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/PostgreSqlHealthCheck.cs:26`), which opens a
   connection and runs `SELECT 1` (`:61`), held as a keyed singleton (`Extensions.Health.cs:269-271`)
   so a data source it owns is built once and disposed with the container. It is named `postgresql`
   for the first one (`Extensions.Health.cs:331`), and `WithPostgreSQLDataSource(database, logicalName)`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:618`) wires a service
   project to its own `PostgresDatabaseResource` with the same reference / `WaitFor` / environment
   shape `WithSQLServerDataSource` uses. **No Aspire client integration is added**
   (`Aspire.Npgsql.EntityFrameworkCore.PostgreSQL`), because the SQL Server path does not use one
   either: the framework owns its own context construction, and taking an Aspire client package for
   one engine and not the others would make the two paths asymmetric for no gain. When a configurator
   is registered the check probes through the same shared data source, which it resolves as a keyed
   service by connection string (`PostgreSqlHealthCheck.cs:105-107`); with none it probes a data
   source it builds from the connection string and owns (`:110-115`). MMCA.Common.Aspire reaches the
   shared one without referencing MMCA.Common.Infrastructure
   (`.../DbContexts/NpgsqlDataSources.cs:13-16`).

9. **The engine is proved against a real server, not a model.**
   `Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests` is a Testcontainers project outside
   `MMCA.Common.slnx` (the posture `Tests/Core/MMCA.Common.Infrastructure.Redis.Tests` established:
   Docker-gated, own CI job, kept out of the fast solution-wide unit loop), run by the
   `postgresql-integration` CI job (`MMCA.Common/.github/workflows/ci.yml:1137`, run step `:1167`,
   `--minimum-expected-tests 20` at `:1185`), which is not a required check. It creates the whole
   schema and its three outbox partial indexes (`PostgreSQLPersistenceTests.cs:103-104`), round-trips an auditable entity's UTC audit stamps (`PostgreSQLPersistenceTests.cs:120-121`),
   proves a soft-deleted row is hidden (`:146-147`) AND frees its unique slot (`:180-181`), writes and
   drains the outbox row of a local domain event, and writes the outbox row of an integration event
   and asserts it stays pending for `OutboxProcessor`
   (`Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSQLPersistenceTests.cs:205-249`).
   The three failures listed in the Context section are each caught by one of those, and by nothing
   in the unit tier. A further test authenticates through a periodic password provider on the
   configured data source (`PostgreSQLPersistenceTests.cs:255-256`, decision 10), and another
   translates and runs a batched delete (`:283-285`). The same project also holds
   `InternalCommandLanePostgreSqlTests.cs` (2 tests), `PostgreSqlBrokerTransportTests.cs` (7: the
   shared broker conformance scenarios plus the schema migration) and `PostgreSqlLeaseRenewalTests.cs`
   (2), which the job's test floor counts (`ci.yml:1174-1177`).

10. **Connection customization is one extension point, and cloud token authentication is its three users.**
    `INpgsqlDataSourceConfigurator`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs:23`,
    `Configure` at `:27`) is registered through `AddNpgsqlDataSourceConfigurator`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Persistence.cs:24`), which
    adds a keyed `NpgsqlDataSource` singleton whose key is the connection string (`:32-34`). The
    container therefore builds one data source per distinct connection string, runs every registered
    configurator on its builder and disposes it (`.../DbContexts/NpgsqlDataSources.cs:8-11`, `:42-56`),
    and `PostgreSQLDbContext`, the readiness check and the PostgreSql broker transport
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:118-124`,
    [ADR-066](066-broker-transport-selection.md)) all resolve the same instance
    (`NpgsqlDataSources.cs:29-32`). With none registered nothing is built and every path keeps the raw
    connection string (`INpgsqlDataSourceConfigurator.cs:12-13`, `NpgsqlDataSources.cs:15-16`); SQL
    Server, SQLite and Cosmos sources never reach a configurator (`INpgsqlDataSourceConfigurator.cs:19-20`).
    Three adapter calls register one. The Azure one is an opt-in capability of the Azure adapter
    ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)): `AddAzurePostgreSqlEntraAuthentication(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs:183`) is gated on
    the boolean `AzurePostgreSql:EntraAuthentication:Enabled` (read at `:187`-`:193`, registering
    nothing when absent or false; the section path at
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationSettings.cs:13`,
    `Enabled` at `:16`) and registers its
    configurator through `AddNpgsqlDataSourceConfigurator` (`AzureServiceCollectionExtensions.cs:209`). That configurator sends a Microsoft Entra access token for the `ossrdbms-aad` scope, from
    `DefaultAzureCredential`, as the password through Npgsql's periodic password provider
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationConfigurator.cs:10`-`:14`,
    `:34`-`:35`, `:54`), refreshed every four minutes, inside the credential's five-minute refresh margin,
    and retried 30 seconds after a failed request (`:17`-`:21`, `:26`, `:29`). Because the token is the
    password, a configured PostgreSQL connection string below `SSL Mode=Require` (or `VerifyCA` /
    `VerifyFull`) fails registration naming its key, and one supplied later fails when its data source is
    built (`AzureServiceCollectionExtensions.cs:197`; `AzurePostgreSqlEntraAuthenticationConfigurator.cs:50`-`:52`,
    `:65`-`:81`, `:95`-`:106`). The gate set true without the call, or set to a value that is not a
    boolean, fails startup
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs:56`,
    `:137`-`:141`, the non-boolean failure at `:179`-`:187`; the call's marker at
    `AzureServiceCollectionExtensions.cs:199`-`:207`). Its limit: it
    has not been tried against a live Azure Database for PostgreSQL server (ADR-134). The other two are
    `AddAwsRdsIamAuthentication`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs:108`, gated on
    `Rds:IamAuthentication:Enabled`, `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationSettings.cs:11`, `:14`)
    and `AddCloudSqlIamAuthentication`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs:99`, gated on
    `CloudSql:IamAuthentication:Enabled`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationSettings.cs:13`, `:16`).
    Each hands Npgsql a periodic password provider
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs:39`,
    `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs:54`)
    that retries a failed fetch after 30 seconds (`RdsIamAuthenticationConfigurator.cs:27`,
    `CloudSqlIamAuthenticationConfigurator.cs:29`). The RDS token refreshes every 10 minutes
    (`RdsIamAuthenticationConfigurator.cs:24`). The Cloud SQL token, an OAuth2 access token for the
    `sqlservice.login` scope (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlAccessTokenSource.cs:15`),
    refreshes every minute (`CloudSqlIamAuthenticationConfigurator.cs:26`) because Google's credential
    hands out its cached token until fewer than 225 seconds remain and blocks for a new one only under
    60, while Npgsql reuses whatever it was handed for the whole interval (`:16-21`). Both send the token
    as the password, so both reject a connection string below `SSL Mode=Require`
    (`RdsIamAuthenticationConfigurator.cs:110-117`, `CloudSqlIamAuthenticationConfigurator.cs:100-107`)
    and expect no password in it (`MMCA.Common/CHANGELOG.md:1846`, `:1852`). Neither reaches SQL Server:
    RDS and Cloud SQL offer no IAM database authentication for it
    (`AwsServiceCollectionExtensions.cs:99-100`, `GcpServiceCollectionExtensions.cs:89-90`), so an RDS
    SQL Server password connection string stays in Secrets Manager (`MMCA.Common/CHANGELOG.md:1846`).
    The PostgreSQL tier covers a periodic password provider and the PostgreSql broker transport
    (`MMCA.Common/CHANGELOG.md:1859`).

### Rollout: the Helpdesk canary and the template axis
Both live in MMCA.Helpdesk, outside the framework: a framework capability lands in a release, and a
consumer adopts it after that release, which is the same order every other framework change has
taken.

1. **MMCA.Helpdesk canary.** The `postgresql-canary` CI job
   (`MMCA.Helpdesk/.github/workflows/ci.yml:251`, advisory note `:248-250`) is ADVISORY:
   `continue-on-error: true` (`:260`) and not a required check, so it reds for visibility without
   failing the run. It runs `build/templates/canary-postgresql.ps1`, which generates an app with
   `--database postgresql`, builds and tests it in package mode against the released framework,
   scaffolds its first migration and applies it to a `postgres:17` service container (`ci.yml:263`,
   `ci.yml:316`), then asserts the schema landed (`ci.yml:325-338`). The seed itself stays SQL Server: no
   `Migrations.PostgreSQL` project is checked in, entity configurations reach
   `EntityTypeConfigurationPostgreSQL` through the template rename, and the AppHost's
   `WithPostgreSQLDataSource` branch is injected at staging time
   (`MMCA.Helpdesk/build/templates/stage.ps1:431-478`, the call at `:464`).
2. **Template axis.** `MMCA.Helpdesk/.template.config/template.json` carries a `database` choice
   parameter with `sqlserver`, `sqlite` and `postgresql` (`template.json:238-257`, `postgresql` at
   `:252`) and two derived
   symbols, `engineName` and `engineNameUpper`, that rename the migrations project, the provider
   package ids, the design-time helper call, the context class, the configuration base and the
   connection-string settings. For `--database postgresql` both derive `PostgreSQL`
   (`toEngineName` at `template.json:74-77` and `toEngineNameUpper` at `:83-86` both end in
   `enginePostgreSQL`, `:69-73`; the symbols at `:266` and `:274`): the framework spells this engine
   the same way in both positions, which is the one place this choice is simpler than the other two.
   The one package id the rename cannot reach, the EF provider `Npgsql.EntityFrameworkCore.PostgreSQL`,
   is injected by `stage.ps1:492-513` as both its pin (`:502`) and its reference (`:511`); the
   `Aspire.Hosting.PostgreSQL` reference has its own injected branch (`:479-491`).

## Rationale
The shape follows from the alternatives that were weighed and declined:

- **A `snake_case` naming convention by default.** Rejected. It is the PostgreSQL community norm, but
  it would make the same entity produce two different schemas depending on engine, break the
  "change the base class and nothing else" property this framework sells, and force a consumer
  migrating between engines into a full rename migration. A host that wants it adds a naming plugin;
  the framework does not decide it.
- **`Npgsql.EnableLegacyTimestampBehavior = true`.** Rejected: a process-wide `AppContext` switch that
  reaches connections the framework does not own, and it stores `timestamp without time zone`, which
  gives up the guarantee that a stored stamp means UTC. A model-scoped converter has the same effect
  with none of the blast radius.
- **`xmin` as the concurrency token.** Rejected for now. Npgsql's `UseXminAsConcurrencyToken()` is the
  native answer, but the framework's `RowVersion` is a declared `byte[]` property on
  `AuditableBaseEntity`, and mixing a shadow system column with it would make PostgreSQL the one
  engine whose entity shape differs. PostgreSQL takes the same application-managed concurrency token
  SQLite already uses ([ADR-035](035-optimistic-concurrency.md)).
- **A shared `RelationalDbContext` base for SQL Server and PostgreSQL.** Rejected:
  [ADR-006](006-database-per-service.md) is explicit that the context class is per ENGINE, and the two
  contexts differ in provider call, retry API and conventions. A shared base would save a dozen lines
  and add an inheritance level the extraction story has to reason about.
- **An Aspire client integration (`Aspire.Npgsql.EntityFrameworkCore.PostgreSQL`).** Rejected for
  symmetry: the SQL Server path takes no equivalent package, and the framework constructs its own
  contexts per physical source, which is precisely what the Aspire client integration would try to
  own.

## Trade-offs
- **Every consumer's package graph gains `Npgsql.EntityFrameworkCore.PostgreSQL`.** It is referenced
  unconditionally from `MMCA.Common.Infrastructure`, exactly as the Cosmos, SQLite and SQL Server
  providers are: a host that configures no PostgreSQL connection string never builds the context, so
  the cost is one entry in a lock file (`MMCA.Common.Infrastructure.csproj:69`). A direct `Npgsql`
  reference lands on `MMCA.Common.Aspire` for its own readiness check
  (`MMCA.Common.Aspire.csproj:34`, pinned at `MMCA.Common/Directory.Packages.props:435`; it takes
  no third-party health-check package directly, `:428-434`), and `Aspire.Hosting.PostgreSQL` on
  `MMCA.Common.Aspire.Hosting` for the resource type (`MMCA.Common.Aspire.Hosting.csproj:27`).
  That integration still brings `AspNetCore.HealthChecks.NpgSql` 9.0.0 in transitively
  (`MMCA.Common.Aspire.Hosting/packages.lock.json:139`, `:1472`), so an AppHost's package graph
  carries it even though no framework code calls it.
- **Npgsql versions on its own cadence.** One `MmcaNpgsqlVersion` property versions both `Npgsql`
  and the EF provider and follows the EF Core MAJOR per target framework: 10.0.4 on net10.0 and
  11.0.0 on net11.0 (`MMCA.Common/Directory.Packages.props:18-21`, `:48`, `:59`), rather than the
  exact patch the Microsoft-owned providers share, so the dependency sweep must not expect one
  version across all four providers.
- **Engine routing is enumerated in one place; the engine set is not.** Engine-specific behavior lives in one
  `IDataSourceEngine` implementation per engine, listed once in the `DataSourceEngines` registry
  (`.../DataSources/Engines/DataSourceEngines.cs:26-32`), and every former switch site asks
  `DataSourceEngines.For(engine)` instead. That is the containment the one-context-per-engine
  design buys, and it covers routing only: one new engine class plus one registry line routes a
  fifth engine, which still also needs a `DataSource` value, a sealed context class, a configuration
  interface and base class, connection-string properties on `ConnectionStringSettings`,
  `DataSourceEntrySettings` and `TenantDataSourceOverrideSettings`, a
  `ConnectionStringSettingsValidator` case and a `DesignTimeDbContextHelper` `Create` method
  (`DataSourceEngines.cs:15-20`). An unregistered value throws at `For` (`DataSourceEngines.cs:44-47`).
- **A namespace-cycle constraint surfaced.** When the scheduler table was mapped inside the context,
  reading the engine off the context in that model lambda made the lambda capture `this`, which the
  compiler emits as a method ON `ApplicationDbContext` whose `EntityTypeBuilder<ScheduledJobEntry>`
  parameter reflects as a `Persistence -> Scheduling` reference; the fitness rule
  ([ADR-015](015-architecture-fitness-functions.md)) caught it. That mapping is now
  `ScheduledJobModelContributor.Configure(ModelBuilder, DataSource engine)` in the Scheduling
  namespace (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobModelContributor.cs:30-51`),
  which receives the engine as a value from the context's contributor loop
  (`.../DbContexts/ApplicationDbContext.Model.cs:189-196`, the call at `:194`), so no lambda on the
  context captures it. The note is kept so the next engine passes the engine as a value too.
- **No shipped application runs on PostgreSQL.** The framework's own tier proves the provider and
  the advisory Helpdesk canary above proves a generated `--database postgresql` app builds and
  migrates against a real server, but the Helpdesk seed, ADC and Store all stay on SQL Server
  (none of their `Source/` trees derives from `EntityTypeConfigurationPostgreSQL`).

## Revision (2026-10-01)
The two rollout follow-ups are no longer plans. The Helpdesk canary ships as the advisory
`postgresql-canary` job (`MMCA.Helpdesk/.github/workflows/ci.yml:146-155`, `continue-on-error`,
not a required check), and its shape differs from the one first proposed: instead of a checked-in
`MMCA.Helpdesk.Migrations.PostgreSQL.Tickets` project and an AppHost edit in the seed, it generates
an app with `--database postgresql` through `build/templates/canary-postgresql.ps1`, scaffolds the
first migration and applies it to a `postgres:17` container, with the `WithPostgreSQLDataSource`
branch injected by `MMCA.Helpdesk/build/templates/stage.ps1:430-451`. The template's `postgresql`
choice is shipped (`MMCA.Helpdesk/.template.config/template.json:264`, both derived symbols
`PostgreSQL` at `template.json:74-91`). Decision 9 is corrected: the framework tier drains the
outbox row of a local domain event only and asserts an integration event's row stays pending
(`Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSQLPersistenceTests.cs:217-260`).
The trade-off on consumer coverage now says what remains true: no shipped application runs on the
engine. Citations refreshed: `PostgreSQLDbContext.cs:51-82` (retry `:74-77`, warning `:82`),
`ApplicationDbContext.cs:961`, `:619-620` and `:645-651`, `PhysicalDataSource.cs:41-47`, the
readiness check moved to `MMCA.Common.Aspire/Extensions.Health.cs:232` and `:263`, and the
`postgresql-integration` job to `ci.yml:881`. The engine decision and its rationale are unchanged.

## Revision (2026-10-06)
- Engine-specific behavior no longer sits in per-site switches over `DataSource`: it lives in
  `PostgreSQLDataSourceEngine` (`.../DataSources/Engines/PostgreSQLDataSourceEngine.cs:17`), one of
  four `IDataSourceEngine` classes listed in the `DataSourceEngines` registry
  (`DataSourceEngines.cs:19-28`). Decisions 2, 3, 4 and 6 now name the delegation
  (`PhysicalDbContextFactory.cs:32`, `ApplicationDbContext.cs:955`, `EntityTypeConfiguration.cs:77`,
  `SoftDeleteFilterSql.cs:35`, `PhysicalDataSource.cs:42-48`) and the PostgreSQL implementation of
  each; the behavior, including the SQL Server mapping PostgreSQL shares, is unchanged.
- The Context's list of what a new engine needs and the trade-off on engine enumeration are
  corrected: a fifth engine is one engine class plus one registry line (`DataSourceEngines.cs:15-16`),
  not a new arm in every switch.
- Anchors re-verified against current source (`ApplicationDbContext.cs:618-619` and `:644-648`,
  `IDataSourceService.cs:16-22`, `DatabaseInitializationExtensions.cs:93-99`).

## Revision (2026-10-07)
Re-verified against current source. The engine decision, its rationale and every behavior described
above are unchanged; only line anchors moved.

1. Anchors re-verified against current source: `ApplicationDbContext.cs:956`
   (`EntityConfigurationInterface`, Decision 2), `ApplicationDbContext.cs:619-620` (`QuoteColumn`) and
   `:645-649` (`IncludeColumns`, Decision 4), `SoftDeleteFilterSql.cs:70-71` (`QuoteColumn`; `Build`
   stays at `:35`), `DatabaseInitializationExtensions.cs:90-105` (the migration-less loop, its
   `UsesMigrations` skip at `:99` and `EnsureCreatedAsync` at `:104-105`, Decision 6), and the
   `postgresql-integration` job at `MMCA.Common/.github/workflows/ci.yml:828` (Decision 9).

## Revision (2026-10-21)
Re-verified against current source. The engine decision, its rationale and every behavior described
above are unchanged; only line anchors moved.

1. Anchors re-verified against current source: `ApplicationDbContext.cs:962` (`EntityConfigurationInterface`
   read inside `ApplyConfigurationsForEntitiesInContext` at `:960`, Decision 2),
   `MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs:560`
   (`WithPostgreSQLDataSource`; its peer `WithSQLServerDataSource` at `:530`, Decision 8), the
   `postgresql-integration` job at `MMCA.Common/.github/workflows/ci.yml:769` (Decision 9), the
   injected AppHost branch at `MMCA.Helpdesk/build/templates/stage.ps1:428-475` (comment `:428-432`,
   `WithPostgreSQLDataSource` call `:461`, Rollout 1), and the two package ids at `stage.ps1:489-520`
   (`Directory.Packages.props` pins `:499-500`, `AspNetCore.HealthChecks.NpgSql` `:509`,
   `Npgsql.EntityFrameworkCore.PostgreSQL` `:518`, Rollout 2; the `Aspire.Hosting.PostgreSQL` entry at
   `:480-488` renames cleanly and is not one of them).

## Revision (2026-10-25)
The engine decision, its mapping and its rationale are unchanged. v1.257.0 gives the engine one
connection-customization extension point.

1. **New decision 10:** `INpgsqlDataSourceConfigurator` and `AddNpgsqlDataSourceConfigurator`
   (`INpgsqlDataSourceConfigurator.cs:23`, `DependencyInjection.Persistence.cs:24`;
   `MMCA.Common/CHANGELOG.md:25`) and their two IAM users, `AddAwsRdsIamAuthentication` and
   `AddCloudSqlIamAuthentication` (`MMCA.Common/CHANGELOG.md:15`, `:21`).
2. **Decisions 2 and 8 extended** with the shared data source the context and the readiness check
   take when a configurator is registered (`PostgreSQLDbContext.cs:63-71`,
   `PostgreSqlHealthCheckRegistration.cs:45`). The PostgreSql broker transport that also runs on it is
   recorded in [ADR-066](066-broker-transport-selection.md), and
   [ADR-130](130-per-engine-data-source-strategy.md) records why the engine strategy is untouched.
3. The other `PostgreSQLDbContext.cs` and `Extensions.Health.cs` anchors in decisions 2 and 8 were not
   re-verified in this pass and are left as recorded on 2026-10-21.

## Revision (2026-10-26)
Re-verified against current source. The engine decision, its mapping, its timestamp handling and its
rationale are unchanged. One statement in decision 4 was wrong and is corrected, decision 9 names a
test added with decision 10, and the anchors left unverified on 2026-10-25 are re-pointed.

1. **Decision 4 corrected.** `QuoteColumn` does not answer brackets for every engine except
   PostgreSQL: SQLite answers SQL-standard double quotes (`SqliteDataSourceEngine.cs:112`) and builds
   `"IsDeleted" = 0` (`:115`), as `ApplicationDbContext.cs:613-614` states. Only SQL Server
   (`SQLServerDataSourceEngine.cs:114`) and Cosmos (`CosmosDataSourceEngine.cs:114`, whose soft-delete
   filter is `null` at `:117`) answer brackets. The claim that SQL Server and SQLite literals are
   byte-identical is removed.
2. **Decision 9 extended** with `APeriodicPasswordProvider_AuthenticatesThroughTheConfiguredDataSource`
   (`PostgreSQLPersistenceTests.cs:254-255`), and the outbox tests re-scoped to `:204-248`.
3. Anchors re-verified against current source: `PostgreSQLDbContext.cs:24` (class), `:56-80`
   (`OnConfiguring`, `UseNpgsql` at `:66` and `:70`), `:77` (`PendingModelChangesWarning`),
   `:82-106` (`ConfigureNpgsql`, retry `:102-105`), `:116-126` (`ConfigureConventions`, mapping
   `:123-125`); `UtcDateTimeConverter.cs:25-40` unchanged; `Extensions.Health.cs:238-243` (PostgreSQL
   loop, `Register` at `:242`), `PostgreSqlHealthCheckRegistration.cs:32-33` (`AddNpgSql`) and `:45`,
   `Extensions.Health.cs:273` (`postgresql` name); `MMCA.Common.Aspire.Hosting/Extensions.cs:561`
   (`WithPostgreSQLDataSource`; `WithSQLServerDataSource` at `:531`); the `postgresql-integration`
   job at `MMCA.Common/.github/workflows/ci.yml:822`; `PostgreSQLPersistenceTests.cs:119-120`,
   `:145-146`, `:179-180`; and the v1.257.0 entries at `MMCA.Common/CHANGELOG.md:77`
   (`AddAwsRdsIamAuthentication`), `:83` (`AddCloudSqlIamAuthentication`), `:87`
   (`AddNpgsqlDataSourceConfigurator`) and `:90` (PostgreSQL tier).

## Revision (2026-10-28)
Re-verified against current source. The engine decision, its mapping, its timestamp handling and its
rationale are unchanged; only line anchors moved after the v1.262.0 to v1.265.1 releases.

1. Anchors re-verified against current source: the `postgresql-integration` job at
   `MMCA.Common/.github/workflows/ci.yml:854` (Decision 9; its run step at `:892`), and the v1.257.0
   entries (section at `MMCA.Common/CHANGELOG.md:112`) at `MMCA.Common/CHANGELOG.md:120`
   (`AddAwsRdsIamAuthentication`, no password, Secrets Manager for RDS SQL Server), `:126`
   (`AddCloudSqlIamAuthentication`), `:130` (`AddNpgsqlDataSourceConfigurator`) and `:133`
   (PostgreSQL tier), Decision 10. The CHANGELOG anchors in the 2026-10-25 and 2026-10-26 revisions
   are left as recorded.

## Revision (2026-11-23)
Re-verified against current source. The engine decision, its mapping, its timestamp handling and its
rationale are unchanged. The readiness check is now the framework's own class rather than a
third-party package, the template injects one package id the rename cannot reach, and Npgsql is versioned
per target framework; the remaining anchors moved.

1. **Decision 8 corrected.** `PostgreSqlHealthCheckRegistration` and the `AddNpgSql` call are gone.
   `AddInfrastructureHealthChecks()` registers `MMCA.Common.Aspire`'s internal `PostgreSqlHealthCheck`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/PostgreSqlHealthCheck.cs:26`, `SELECT 1` at
   `:61`) as a keyed singleton per PostgreSQL source (`Extensions.Health.cs:263-278`). It probes the
   shared `NpgsqlDataSource` found by connection-string key (`PostgreSqlHealthCheck.cs:105-107`), or
   else a data source it builds and disposes itself (`:110-115`).
2. **Rollout 2 corrected.** `stage.ps1` injects one package id the rename cannot reach,
   `Npgsql.EntityFrameworkCore.PostgreSQL`, as a pin and a reference
   (`MMCA.Helpdesk/build/templates/stage.ps1:492-513`), beside the AppHost's
   `Aspire.Hosting.PostgreSQL` reference in its own branch (`:479-491`); there is no
   readiness-check package to inject.
3. **Trade-offs corrected.** `AspNetCore.HealthChecks.NpgSql` is no longer a direct reference
   (`MMCA.Common/Directory.Packages.props:465-470`); `MMCA.Common.Aspire` references `Npgsql` alone
   (`MMCA.Common.Aspire.csproj:24`). It still arrives transitively through `Aspire.Hosting.PostgreSQL`
   (`MMCA.Common.Aspire.Hosting/packages.lock.json:139`). `MmcaNpgsqlVersion` is 10.0.4 on net10.0 and 11.0.0 on net11.0
   (`Directory.Packages.props:48`, `:60`; `MMCA.Common/CHANGELOG.md:9`).
4. Anchors re-verified against current source: `ApplicationDbContext.cs:1183`
   (`EntityConfigurationInterface`, inside `ApplyConfigurationsForEntitiesInContext` at `:1181`),
   `:767-768` (`QuoteColumn`) and `:793-797` (`IncludeColumns`); `EntityTypeConfiguration.cs:78`;
   `DesignTimeDbContextHelper.cs:75`; `Extensions.Health.cs:244`, `:331` (`postgresql` name);
   `MMCA.Common.Aspire.Hosting/Extensions.cs:616` (`WithPostgreSQLDataSource`;
   `WithSQLServerDataSource` at `:586`); the `postgresql-integration` job at
   `MMCA.Common/.github/workflows/ci.yml:1077` (run step `:1125`); `PostgreSQLPersistenceTests.cs:120-121`,
   `:146-147`, `:180-181`, `:205-249`, `:255-256`; `AzureServiceCollectionExtensions.cs:152`, `:130`,
   `:156-162`, `:164-166`, `:168-176`, `:178`; `HostIntegrationTripwire.cs:137-141` and `:179-187`;
   `AwsServiceCollectionExtensions.cs:108`, `:99-100`; `GcpServiceCollectionExtensions.cs:91`,
   `:81-82`; the v1.257.0 entries at `MMCA.Common/CHANGELOG.md:1057`, `:1063`, `:1067`, `:1070`;
   `MMCA.Helpdesk/.github/workflows/ci.yml:180`, `:189`, `:192`, `:243`, `:252-265`;
   `stage.ps1:431-478` (call `:464`); `template.json:238-257`, `:74-77`, `:83-86`, `:266`, `:274`.

## Revision (2026-12-06)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its
readiness check and its rationale are unchanged. One statement overstated how contained a new engine
is and is corrected; the remaining anchors moved, and the PostgreSql broker transport moved folder.

1. **Context and Trade-offs corrected.** The `DataSourceEngines` registry line plus one engine class
   covers routing only. The registry's own note lists what a fifth engine also needs: a `DataSource`
   value, a sealed context class, a configuration interface and base class, connection-string
   properties on `ConnectionStringSettings`, `DataSourceEntrySettings` and
   `TenantDataSourceOverrideSettings`, a `ConnectionStringSettingsValidator` case and a
   `DesignTimeDbContextHelper` `Create` method
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngines.cs:15-20`).
   The Context's list of what a new engine needs now names them too.
2. **Decision 10 re-pointed to the moved transport.** The PostgreSql broker transport lives under
   `Messaging/Transports/PostgreSql/`; its shared-data-source path is `CreateStore`
   (`.../Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs:118-124`, `NpgsqlDataSources.Resolve`
   at `:120`, the owned fallback at `:123`). The gate's section path is cited at
   `AzurePostgreSqlEntraAuthenticationSettings.cs:13` (`Enabled` at `:16`), since the old
   `AzureServiceCollectionExtensions.cs:130` anchor now points at unrelated code.
4. **Context and Decision 2 wording aligned with item 1.** The Context's "nothing in Application"
   sentence now excepts the `DataSource` member (`IDataSourceService.cs:6`, `:22`), and Decision 2
   says the engine class holds the per-site behavior rather than everything the engine contributes.
5. Anchors re-verified against current source: `DataSourceEngines.cs:26-32` (registry, PostgreSQL at
   `:29`) and `:44-47` (`For` throws); `ApplicationDbContext.cs:1078` (`EntityConfigurationInterface`),
   `:864-865` (`QuoteColumn`) and `:888-892` (`IncludeColumns`); `SoftDeleteFilterSql.cs:35` and
   `:70-71` unchanged; `CosmosDataSourceEngine.cs:126` (brackets) and `:129` (`null` filter);
   `DesignTimeDbContextHelper.cs:86` (`CreatePostgreSQL`); `MMCA.Common.Aspire.Hosting/Extensions.cs:618`
   (`WithPostgreSQLDataSource`; `WithSQLServerDataSource` at `:587`); the `postgresql-integration` job
   at `MMCA.Common/.github/workflows/ci.yml:1125` (run step `:1173`); `AzureServiceCollectionExtensions.cs:183`
   (method), `:187-193` (gate), `:197` (SSL check), `:199-207` (marker), `:209` (configurator);
   `GcpServiceCollectionExtensions.cs:99` and `:89-90`; the v1.257.0 entries (section at
   `MMCA.Common/CHANGELOG.md:1661`) at `:1669`, `:1675` and `:1682`;
   `MMCA.Helpdesk/.github/workflows/ci.yml:251` (job), `:248-250` (advisory note), `:260`
   (`continue-on-error`), `:263` (`postgres:17`), `:316` (canary script), `:325-338` (schema assertion);
   `MMCA.Common.Infrastructure.csproj:67`, `MMCA.Common.Aspire.csproj:32`,
   `MMCA.Common.Aspire.Hosting.csproj:25`; `MMCA.Common/Directory.Packages.props:46`, `:57`
   (`MmcaNpgsqlVersion`), `:427` (`Npgsql`), `:420-426` (readiness-check drivers note);
   `MMCA.Common.Aspire.Hosting/packages.lock.json:139`, `:1471`.

## Revision (2026-12-08)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its
readiness check and its rationale are unchanged. `ApplicationDbContext` is now split into partial
files, so its anchors moved; decision 9 lists the whole PostgreSQL tier, and the namespace-cycle
note describes the current scheduler mapping.

1. **Decision 9 extended.** The tier also asserts the three outbox partial indexes
   (`EnsureCreated_CreatesTheOutboxPartialIndexes`, `PostgreSQLPersistenceTests.cs:103-104`) and a
   batched delete (`BatchedDelete_TranslatesAndDeletesInBatches`, `:283-285`), and the project holds
   `InternalCommandLanePostgreSqlTests.cs` (2), `PostgreSqlBrokerTransportTests.cs` (7) and
   `PostgreSqlLeaseRenewalTests.cs` (2), all counted by the job's floor of 20
   (`MMCA.Common/.github/workflows/ci.yml:1174-1177`, `:1185`).
2. **Trade-offs: the namespace-cycle note re-pointed.** `ConfigureScheduler` no longer exists. The
   `ScheduledJobs` table is mapped by `ScheduledJobModelContributor.Configure(ModelBuilder, DataSource
   engine)` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobModelContributor.cs:30-51`),
   which takes the engine as a parameter from the contributor loop
   (`.../DbContexts/ApplicationDbContext.Model.cs:182-189`, call at `:187`), so no lambda on the
   context captures it.
3. Anchors re-verified against current source: `ApplicationDbContext.Model.cs:198`
   (`ApplyConfigurationsForEntitiesInContext`, `EntityConfigurationInterface` read at `:200`);
   `ApplicationDbContext.FrameworkTables.cs:22-23` (`QuoteColumn`) and `:46-50` (`IncludeColumns`);
   `SoftDeleteFilterSql.cs:35` (`Build`) and `:70-71` (`QuoteColumn`) unchanged; the
   `postgresql-integration` job at `MMCA.Common/.github/workflows/ci.yml:1137` (run step `:1167`,
   `dotnet test` at `:1185`); the v1.257.0 entries (section at `MMCA.Common/CHANGELOG.md:1730`) at
   `:1738` (`AddAwsRdsIamAuthentication`), `:1744` (`AddCloudSqlIamAuthentication`) and `:1751`
   (PostgreSQL tier); `MMCA.Common/Directory.Packages.props:48`, `:59` (`MmcaNpgsqlVersion`), `:429`
   (`Npgsql`), `:422-428` (readiness-check drivers note), `:18-21` unchanged.

## Revision (2026-12-18)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its
readiness check and its rationale are unchanged; only line anchors moved after the v1.342.0 to
v1.346.0 releases.

1. Anchors re-verified against current source: `ApplicationDbContext.Model.cs:207`
   (`EntityConfigurationInterface`, read inside `ApplyConfigurationsForEntitiesInContext` at `:205`,
   Decision 2) and `:189-196` (the contributor loop, its `Configure` call at `:194`, Trade-offs);
   the v1.257.0 entries (section at `MMCA.Common/CHANGELOG.md:1838`) at `:1846`
   (`AddAwsRdsIamAuthentication`), `:1852` (`AddCloudSqlIamAuthentication`) and `:1859` (PostgreSQL
   tier), Decision 10; `MMCA.Common/Directory.Packages.props:435` (`Npgsql`) and `:428-434`
   (readiness-check drivers note); `MMCA.Common.Infrastructure.csproj:69`,
   `MMCA.Common.Aspire.csproj:34` and `MMCA.Common.Aspire.Hosting.csproj:27` (the three package
   references); `MMCA.Common.Aspire.Hosting/packages.lock.json:1472` (`:139` unchanged), Trade-offs.

## Related
[ADR-006](006-database-per-service.md) (one sealed context per engine, one instance per database),
[ADR-018](018-polyglot-persistence.md) (the engine axis this record adds a member to),
[ADR-035](035-optimistic-concurrency.md) (the application-managed `RowVersion` token PostgreSQL takes
instead of `xmin`),
[ADR-095](095-soft-delete-unique-indexes.md) (the partial unique index whose predicate the boolean
comparison broke),
[ADR-098](098-aspire-orchestration-not-testing-or-dashboards.md) (the AppHost resource helper this
engine gains),
[ADR-114](114-internal-commands-durable-job-queue.md) (the job-queue table that reuses this record's
`QuoteColumn` / `IncludeColumns` helpers),
[ADR-115](115-strongly-typed-identifiers-opt-in.md) (the one base-context registration that reaches
this fourth engine with no engine branch).
