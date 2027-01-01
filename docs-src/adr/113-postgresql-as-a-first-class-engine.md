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
anchors refreshed after the v1.346.0 release. Revised 2027-01-01: decision 9 lists the enumeration
filter cases, leaves the job's test floor to the workflow file, and says what each tier proves about
the three Context failures (the unit tier pins the predicates and the UTC converter, the server tier
runs the emitted SQL, and only the unit tier covers a non-UTC `DateTime`).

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

Every one of those builds a perfectly valid EF model. A model-level test can pin the expected
predicate or converter once the difference is known, but it cannot show that the server rejects the
alternative.

## Decision
**PostgreSQL is added as a fourth first-class engine, mirroring the SQL Server footprint one for one,
and differing from it only where the server forces a difference.**

1. **The engine enum grows by one member, appended.** `DataSource.PostgreSQL`
   (`MMCA.Common/Source/Core/MMCA.Common.Application/Interfaces/Infrastructure/Persistence/IDataSourceService.cs`)
   is declared last rather than alphabetically. The three existing members are shipped public API
   with fixed ordinal values (`CosmosDB = 0`, `Sqlite = 1`, `SQLServer = 2`), and renumbering them
   would break every consumer that persisted or serialized one. The addition is purely additive:
   no existing public signature changes.

2. **One sealed context, built like the SQL Server one.** `PostgreSQLDbContext`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs`)
   calls `UseNpgsql` with the resolved connection string, the per-source migrations assembly, the
   configured command timeout and the same retry-on-failure posture `SQLServerDbContext` uses
   (`OnConfiguring` at `PostgreSQLDbContext.cs`, `ConfigureNpgsql`, retry), and suppresses `PendingModelChangesWarning` for the same microservice-extraction
   reason (`PostgreSQLDbContext.cs`). The engine's per-site behavior (what the former switch
   arms answered) lives in one `PostgreSQLDataSourceEngine`
   (`.../Persistence/DataSources/Engines/PostgreSQLDataSourceEngine.cs`), registered in the
   `DataSourceEngines` registry (`.../DataSources/Engines/DataSourceEngines.cs`):
   `PhysicalDbContextFactory` delegates to its `CreateDbContext`
   (`.../DbContexts/Factory/PhysicalDbContextFactory.cs`, `PostgreSQLDataSourceEngine.cs`) and
   `ApplyConfigurationsForEntitiesInContext` reads its `EntityConfigurationInterface`
   (`.../DbContexts/ApplicationDbContext.Model.cs`, `PostgreSQLDataSourceEngine.cs`). When an
   `INpgsqlDataSourceConfigurator` is registered, `UseNpgsql` receives the shared `NpgsqlDataSource`
   for the physical source's connection string instead of the string itself; with none registered the
   connection-string call is unchanged
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/PostgreSQLDbContext.cs`, decision 10).

3. **The mapping is the SQL Server mapping, not PostgreSQL house style.**
   `EntityTypeConfigurationPostgreSQL<TEntity, TIdentifierType>`
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Configuration/EntityTypeConfiguration/EntityTypeConfigurationPostgreSQL.cs`)
   is a shim carrying `[UseDataSource(DataSource.PostgreSQL)]`, exactly like its SQL Server and
   SQLite peers, and the engine-aware base delegates to the engine's `ApplyKeyAndTableMapping`
   (`EntityTypeConfiguration.cs`), where PostgreSQL applies the SAME mapping as SQL Server
   (`PostgreSQLDataSourceEngine.cs`): a table per entity inside the module schema, PascalCase identifiers, an identity key. Moving an
   entity between the two engines is a base-class change with no configuration-body edits, which is
   the ADR-018 promise. **No `snake_case` naming convention is imposed.** A naming-convention plugin
   is a host-level choice with real migration consequences, and imposing one would make the two
   engines' schemas diverge for a reason that has nothing to do with either engine's capabilities.

4. **The two predicate differences are handled at their single source.** `SoftDeleteFilterSql.Build`
   answers `"IsDeleted" = false` for PostgreSQL and keeps `[IsDeleted] = 0` for SQL Server
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/SoftDeleteFilterSql.cs`, delegating to the engine's `BuildSoftDeleteFilter`, PostgreSQL at
   `PostgreSQLDataSourceEngine.cs`),
   so the automatic convention and the opt-in `HasSoftDeleteFilter` extension can never disagree.
   The outbox filters are built through one `QuoteColumn` helper
   (`.../DbContexts/ApplicationDbContext.FrameworkTables.cs`, delegating to
   `SoftDeleteFilterSql.QuoteColumn` at `SoftDeleteFilterSql.cs` and on to the engine) that
   returns brackets for SQL Server (`.../DataSources/Engines/SQLServerDataSourceEngine.cs`) and
   SQL-standard double quotes for PostgreSQL (`PostgreSQLDataSourceEngine.cs`) and SQLite
   (`SqliteDataSourceEngine.cs`, whose soft-delete filter is `"IsDeleted" = 0`).
   Cosmos answers brackets too (`CosmosDataSourceEngine.cs`) but builds no soft-delete filter
   (`null`). `IncludeColumns` (`ApplicationDbContext.FrameworkTables.cs`) asks the
   engine for the provider's own `IncludeProperties` overload (`PostgreSQLDataSourceEngine.cs`),
   so each provider gets its own form.

5. **Timestamps are normalized in the model, never with the process-wide switch.**
   `PostgreSQLDbContext.ConfigureConventions` maps every `DateTime` (and, through the same entry, every
   `DateTime?`) to `timestamp with time zone` through `UtcDateTimeConverter` (`PostgreSQLDbContext.cs`, the
   `DateTime` mapping there,
   `MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/Conversions/UtcDateTimeConverter.cs`). The
   converter treats `Unspecified` as already-UTC (the framework's own convention) and genuinely converts a
   `Local` value rather than relabelling it. **`Npgsql.EnableLegacyTimestampBehavior` is deliberately NOT
   used**: it is an `AppContext` switch that changes the mapping for every Npgsql connection in the process,
   including ones the framework does not own, and it stores timestamps without a time zone, which loses the
   guarantee that a stored audit stamp means UTC.

6. **A PostgreSQL source migrates only when it names a migrations assembly.**
   `PhysicalDataSource.UsesMigrations` answers true for PostgreSQL only when
   `PostgreSQLMigrationsAssembly` is set (`.../DataSources/PhysicalDataSource.cs`, the engine
   declaring `MigrationPolicy.WhenAssemblyConfigured` at `PostgreSQLDataSourceEngine.cs`), which is
   the SQLite rule rather than the SQL Server one. SQL Server always migrates because hosts have
   depended on that since the first release; PostgreSQL ships with no such host, so a source with
   nothing to apply is created outright by `DatabaseInitializationExtensions`
   (`MMCA.Common/Source/Presentation/MMCA.Common.API/Startup/DatabaseInitializationExtensions.cs`)
   instead of being migrated into an empty schema. `DesignTimeDbContextHelper.CreatePostgreSQL`
   (`.../DbContexts/Design/DesignTimeDbContextHelper.cs`) scaffolds the migrations when a host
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
   (sources collected at `MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Extensions.Health.cs`, looped). The check is the framework's own `PostgreSqlHealthCheck`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/PostgreSqlHealthCheck.cs`), which opens a
   connection and runs `SELECT 1`, held as a keyed singleton (`Extensions.Health.cs`)
   so a data source it owns is built once and disposed with the container. It is named `postgresql`
   for the first one (`Extensions.Health.cs`), and `WithPostgreSQLDataSource(database, logicalName)`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire.Hosting/Extensions.cs`) wires a service
   project to its own `PostgresDatabaseResource` with the same reference / `WaitFor` / environment
   shape `WithSQLServerDataSource` uses. **No Aspire client integration is added**
   (`Aspire.Npgsql.EntityFrameworkCore.PostgreSQL`), because the SQL Server path does not use one
   either: the framework owns its own context construction, and taking an Aspire client package for
   one engine and not the others would make the two paths asymmetric for no gain. When a configurator
   is registered the check probes through the same shared data source, which it resolves as a keyed
   service by connection string (`PostgreSqlHealthCheck.cs`); with none it probes a data
   source it builds from the connection string and owns. MMCA.Common.Aspire reaches the
   shared one without referencing MMCA.Common.Infrastructure
   (`.../DbContexts/NpgsqlDataSources.cs`).

9. **The engine is proved against a real server, not a model.**
   `Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests` is a Testcontainers project outside
   `MMCA.Common.slnx` (the posture `Tests/Core/MMCA.Common.Infrastructure.Redis.Tests` established:
   Docker-gated, own CI job, kept out of the fast solution-wide unit loop), run by the
   `postgresql-integration` CI job (`MMCA.Common/.github/workflows/ci.yml`, run step, whose
   `--minimum-expected-tests` value is the floor), which is not a required check. It creates the whole
   schema and its three outbox partial indexes (`PostgreSQLPersistenceTests.cs`), round-trips an auditable entity's UTC audit stamps (`PostgreSQLPersistenceTests.cs`),
   proves a soft-deleted row is hidden AND frees its unique slot, writes and
   drains the outbox row of a local domain event, and writes the outbox row of an integration event
   and asserts it stays pending for `OutboxProcessor`
   (`Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSQLPersistenceTests.cs`).
   The two tiers divide the three failures listed in the Context section. The unit tier pins the
   fixes in the model: the double-quoted outbox filters, the `"IsDeleted" = false` predicate, and
   `UtcDateTimeConverter` with its mapping
   (`Tests/Core/MMCA.Common.Infrastructure.Tests/Persistence/DbContexts/PostgreSQLDbContextModelTests.cs`).
   Only the server tier runs the emitted SQL, so only it shows that PostgreSQL accepts the two
   predicates at `CREATE INDEX`. It writes UTC stamps only: an `Unspecified` or `Local` value is covered
   by the unit tier's converter tests alone. A further test authenticates through a periodic password provider on the
   configured data source (`PostgreSQLPersistenceTests.cs`, decision 10), and another
   translates and runs a batched delete. The same project also holds
   `InternalCommandLanePostgreSqlTests.cs` (2 tests), `PostgreSqlBrokerTransportTests.cs` (7: the
   shared broker conformance scenarios plus the schema migration), `PostgreSqlLeaseRenewalTests.cs`
   (2) and `Filtering/EnumerationFilterPostgreSqlTests.cs`, all counted by the job's test floor
   (`ci.yml`). The last one runs the cases of `Tests/Shared/Persistence/EnumerationFilterTestsBase.cs`:
   `EQUALS`, `IN` and `IS EMPTY` filters by member name, on enumeration columns stored as an integer
   and as text, through both the paged and the cursor read.

10. **Connection customization is one extension point, and cloud token authentication is its three users.**
    `INpgsqlDataSourceConfigurator`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DbContexts/INpgsqlDataSourceConfigurator.cs`, `Configure`) is registered through `AddNpgsqlDataSourceConfigurator`
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/DependencyInjection.Persistence.cs`), which
    adds a keyed `NpgsqlDataSource` singleton whose key is the connection string. The
    container therefore builds one data source per distinct connection string, runs every registered
    configurator on its builder and disposes it (`.../DbContexts/NpgsqlDataSources.cs`),
    and `PostgreSQLDbContext`, the readiness check and the PostgreSql broker transport
    (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`, [ADR-066](066-broker-transport-selection.md)) all resolve the same instance
    (`NpgsqlDataSources.cs`). With none registered nothing is built and every path keeps the raw
    connection string (`INpgsqlDataSourceConfigurator.cs`, `NpgsqlDataSources.cs`); SQL
    Server, SQLite and Cosmos sources never reach a configurator (`INpgsqlDataSourceConfigurator.cs`).
    Three adapter calls register one. The Azure one is an opt-in capability of the Azure adapter
    ([ADR-134](134-cloud-neutral-core-vendor-adapters.md)): `AddAzurePostgreSqlEntraAuthentication(configuration)`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/AzureServiceCollectionExtensions.cs`) is gated on
    the boolean `AzurePostgreSql:EntraAuthentication:Enabled` (read, registering
    nothing when absent or false; the section path at
    `MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationSettings.cs`, `Enabled`) and registers its
    configurator through `AddNpgsqlDataSourceConfigurator` (`AzureServiceCollectionExtensions.cs`). That configurator sends a Microsoft Entra access token for the `ossrdbms-aad` scope, from
    `DefaultAzureCredential`, as the password through Npgsql's periodic password provider
    (`MMCA.Common/Source/Hosting/MMCA.Common.Azure/PostgreSql/AzurePostgreSqlEntraAuthenticationConfigurator.cs`), refreshed every four minutes, inside the credential's five-minute refresh margin,
    and retried 30 seconds after a failed request. Because the token is the
    password, a configured PostgreSQL connection string below `SSL Mode=Require` (or `VerifyCA` /
    `VerifyFull`) fails registration naming its key, and one supplied later fails when its data source is
    built (`AzureServiceCollectionExtensions.cs`; `AzurePostgreSqlEntraAuthenticationConfigurator.cs`). The gate set true without the call, or set to a value that is not a
    boolean, fails startup
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Integrations/HostIntegrationTripwire.cs`, the non-boolean failure; the call's marker at
    `AzureServiceCollectionExtensions.cs`). Its limit: it
    has not been tried against a live Azure Database for PostgreSQL server (ADR-134). The other two are
    `AddAwsRdsIamAuthentication`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/AwsServiceCollectionExtensions.cs`, gated on
    `Rds:IamAuthentication:Enabled`, `MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationSettings.cs`)
    and `AddCloudSqlIamAuthentication`
    (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/GcpServiceCollectionExtensions.cs`, gated on
    `CloudSql:IamAuthentication:Enabled`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationSettings.cs`).
    Each hands Npgsql a periodic password provider
    (`MMCA.Common/Source/Hosting/MMCA.Common.Aws/Rds/RdsIamAuthenticationConfigurator.cs`, `MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlIamAuthenticationConfigurator.cs`)
    that retries a failed fetch after 30 seconds (`RdsIamAuthenticationConfigurator.cs`, `CloudSqlIamAuthenticationConfigurator.cs`). The RDS token refreshes every 10 minutes
    (`RdsIamAuthenticationConfigurator.cs`). The Cloud SQL token, an OAuth2 access token for the
    `sqlservice.login` scope (`MMCA.Common/Source/Hosting/MMCA.Common.Gcp/CloudSql/CloudSqlAccessTokenSource.cs`),
    refreshes every minute (`CloudSqlIamAuthenticationConfigurator.cs`) because Google's credential
    hands out its cached token until fewer than 225 seconds remain and blocks for a new one only under
    60, while Npgsql reuses whatever it was handed for the whole interval. Both send the token
    as the password, so both reject a connection string below `SSL Mode=Require`
    (`RdsIamAuthenticationConfigurator.cs`, `CloudSqlIamAuthenticationConfigurator.cs`)
    and expect no password in it (`MMCA.Common/CHANGELOG.md`). Neither reaches SQL Server:
    RDS and Cloud SQL offer no IAM database authentication for it
    (`AwsServiceCollectionExtensions.cs`, `GcpServiceCollectionExtensions.cs`), so an RDS
    SQL Server password connection string stays in Secrets Manager (`MMCA.Common/CHANGELOG.md`).
    The PostgreSQL tier covers a periodic password provider and the PostgreSql broker transport
    (`MMCA.Common/CHANGELOG.md`).

### Rollout: the Helpdesk canary and the template axis
Both live in MMCA.Helpdesk, outside the framework: a framework capability lands in a release, and a
consumer adopts it after that release, which is the same order every other framework change has
taken.

1. **MMCA.Helpdesk canary.** The `postgresql-canary` CI job
   (`MMCA.Helpdesk/.github/workflows/ci.yml`, advisory note) is ADVISORY:
   `continue-on-error: true` and not a required check, so it reds for visibility without
   failing the run. It runs `build/templates/canary-postgresql.ps1`, which generates an app with
   `--database postgresql`, builds and tests it in package mode against the released framework,
   scaffolds its first migration and applies it to a `postgres:17` service container (`ci.yml`), then asserts the schema landed (`ci.yml`). The seed itself stays SQL Server: no
   `Migrations.PostgreSQL` project is checked in, entity configurations reach
   `EntityTypeConfigurationPostgreSQL` through the template rename, and the AppHost's
   `WithPostgreSQLDataSource` branch is injected at staging time
   (`MMCA.Helpdesk/build/templates/stage.ps1`, the call).
2. **Template axis.** `MMCA.Helpdesk/.template.config/template.json` carries a `database` choice
   parameter with `sqlserver`, `sqlite` and `postgresql` (`template.json`, `postgresql`) and two derived
   symbols, `engineName` and `engineNameUpper`, that rename the migrations project, the provider
   package ids, the design-time helper call, the context class, the configuration base and the
   connection-string settings. For `--database postgresql` both derive `PostgreSQL`
   (`toEngineName` and `toEngineNameUpper` in `template.json` both end in
   `enginePostgreSQL`): the framework spells this engine
   the same way in both positions, which is the one place this choice is simpler than the other two.
   The one package id the rename cannot reach, the EF provider `Npgsql.EntityFrameworkCore.PostgreSQL`,
   is injected by `stage.ps1` as both its pin and its reference; the
   `Aspire.Hosting.PostgreSQL` reference has its own injected branch.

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
  the cost is one entry in a lock file (`MMCA.Common.Infrastructure.csproj`). A direct `Npgsql`
  reference lands on `MMCA.Common.Aspire` for its own readiness check
  (`MMCA.Common.Aspire.csproj`, pinned at `MMCA.Common/Directory.Packages.props`; it takes
  no third-party health-check package directly), and `Aspire.Hosting.PostgreSQL` on
  `MMCA.Common.Aspire.Hosting` for the resource type (`MMCA.Common.Aspire.Hosting.csproj`).
  That integration still brings `AspNetCore.HealthChecks.NpgSql` 9.0.0 in transitively
  (`MMCA.Common.Aspire.Hosting/packages.lock.json`), so an AppHost's package graph
  carries it even though no framework code calls it.
- **Npgsql versions on its own cadence.** One `MmcaNpgsqlVersion` property versions both `Npgsql`
  and the EF provider and follows the EF Core MAJOR per target framework: 10.0.4 on net10.0 and
  11.0.0 on net11.0 (`MMCA.Common/Directory.Packages.props`), rather than the
  exact patch the Microsoft-owned providers share, so the dependency sweep must not expect one
  version across all four providers.
- **Engine routing is enumerated in one place; the engine set is not.** Engine-specific behavior lives in one
  `IDataSourceEngine` implementation per engine, listed once in the `DataSourceEngines` registry
  (`.../DataSources/Engines/DataSourceEngines.cs`), and every former switch site asks
  `DataSourceEngines.For(engine)` instead. That is the containment the one-context-per-engine
  design buys, and it covers routing only: one new engine class plus one registry line routes a
  fifth engine, which still also needs a `DataSource` value, a sealed context class, a configuration
  interface and base class, connection-string properties on `ConnectionStringSettings`,
  `DataSourceEntrySettings` and `TenantDataSourceOverrideSettings`, a
  `ConnectionStringSettingsValidator` case and a `DesignTimeDbContextHelper` `Create` method
  (`DataSourceEngines.cs`). An unregistered value throws at `For` (`DataSourceEngines.cs`).
- **A namespace-cycle constraint surfaced.** When the scheduler table was mapped inside the context,
  reading the engine off the context in that model lambda made the lambda capture `this`, which the
  compiler emits as a method ON `ApplicationDbContext` whose `EntityTypeBuilder<ScheduledJobEntry>`
  parameter reflects as a `Persistence -> Scheduling` reference; the fitness rule
  ([ADR-015](015-architecture-fitness-functions.md)) caught it. That mapping is now
  `ScheduledJobModelContributor.Configure(ModelBuilder, DataSource engine)` in the Scheduling
  namespace (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobModelContributor.cs`),
  which receives the engine as a value from the context's contributor loop
  (`.../DbContexts/ApplicationDbContext.Model.cs`, the call), so no lambda on the
  context captures it. The note is kept so the next engine passes the engine as a value too.
- **No shipped application runs on PostgreSQL.** The framework's own tier proves the provider and
  the advisory Helpdesk canary above proves a generated `--database postgresql` app builds and
  migrates against a real server, but the Helpdesk seed, ADC and Store all stay on SQL Server
  (none of their `Source/` trees derives from `EntityTypeConfigurationPostgreSQL`).

## Revision (2026-10-01)
The two rollout follow-ups are no longer plans. The Helpdesk canary ships as the advisory `postgresql-canary`
job (`MMCA.Helpdesk/.github/workflows/ci.yml`, `continue-on-error`, not a required check), and its shape
differs from the one first proposed: instead of a checked-in `MMCA.Helpdesk.Migrations.PostgreSQL.Tickets`
project and an AppHost edit in the seed, it generates an app with `--database postgresql` through
`build/templates/canary-postgresql.ps1`, scaffolds the first migration and applies it to a `postgres:17`
container, with the `WithPostgreSQLDataSource` branch injected by `MMCA.Helpdesk/build/templates/stage.ps1`.
The template's `postgresql` choice is shipped (`MMCA.Helpdesk/.template.config/template.json`, both derived
symbols `PostgreSQL` at `template.json`). Decision 9 is corrected: the framework tier drains the outbox row of
a local domain event only and asserts an integration event's row stays pending
(`Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/PostgreSQLPersistenceTests.cs`). The trade-off on
consumer coverage now says what remains true: no shipped application runs on the engine. The readiness check
moved to `MMCA.Common.Aspire/Extensions.Health.cs`. The engine decision and its rationale are unchanged.

## Revision (2026-10-06)
- Engine-specific behavior no longer sits in per-site switches over `DataSource`: it lives in
  `PostgreSQLDataSourceEngine` (`.../DataSources/Engines/PostgreSQLDataSourceEngine.cs`), one of
  four `IDataSourceEngine` classes listed in the `DataSourceEngines` registry
  (`DataSourceEngines.cs`). Decisions 2, 3, 4 and 6 now name the delegation
  (`PhysicalDbContextFactory.cs`, `ApplicationDbContext.cs`, `EntityTypeConfiguration.cs`, `SoftDeleteFilterSql.cs`, `PhysicalDataSource.cs`) and the PostgreSQL implementation of
  each; the behavior, including the SQL Server mapping PostgreSQL shares, is unchanged.
- The Context's list of what a new engine needs and the trade-off on engine enumeration are
  corrected: a fifth engine is one engine class plus one registry line (`DataSourceEngines.cs`),
  not a new arm in every switch.
- The code references in this ADR were re-checked against the source.

## Revision (2026-10-07)
Re-verified against current source. The engine decision, its rationale and every behavior described above are
unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-21)
Re-verified against current source. The engine decision, its rationale and every behavior described above are
unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-10-25)
The engine decision, its mapping and its rationale are unchanged. v1.257.0 gives the engine one
connection-customization extension point.

1. **New decision 10:** `INpgsqlDataSourceConfigurator` and `AddNpgsqlDataSourceConfigurator`
   (`INpgsqlDataSourceConfigurator.cs`, `DependencyInjection.Persistence.cs`; `MMCA.Common/CHANGELOG.md`) and their two IAM users, `AddAwsRdsIamAuthentication` and
   `AddCloudSqlIamAuthentication` (`MMCA.Common/CHANGELOG.md`).
2. **Decisions 2 and 8 extended** with the shared data source the context and the readiness check
   take when a configurator is registered (`PostgreSQLDbContext.cs`, `PostgreSqlHealthCheckRegistration.cs`). The PostgreSql broker transport that also runs on it is
   recorded in [ADR-066](066-broker-transport-selection.md), and
   [ADR-130](130-per-engine-data-source-strategy.md) records why the engine strategy is untouched.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-26)
Re-verified against current source. The engine decision, its mapping, its timestamp handling and its
rationale are unchanged. One statement in decision 4 was wrong and is corrected, decision 9 names a
test added with decision 10, and the anchors left unverified on 2026-10-25 are re-pointed.

1. **Decision 4 corrected.** `QuoteColumn` does not answer brackets for every engine except
   PostgreSQL: SQLite answers SQL-standard double quotes (`SqliteDataSourceEngine.cs`) and builds
   `"IsDeleted" = 0`, as `ApplicationDbContext.cs` states. Only SQL Server
   (`SQLServerDataSourceEngine.cs`) and Cosmos (`CosmosDataSourceEngine.cs`, whose soft-delete
   filter is `null`) answer brackets. The claim that SQL Server and SQLite literals are
   byte-identical is removed.
2. **Decision 9 extended** with `APeriodicPasswordProvider_AuthenticatesThroughTheConfiguredDataSource`
   (`PostgreSQLPersistenceTests.cs`).
3. The code references in this ADR were re-checked against the source.

## Revision (2026-10-28)
Re-verified against current source. The engine decision, its mapping, its timestamp handling and its rationale
are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2026-11-23)
Re-verified against current source. The engine decision, its mapping, its timestamp handling and its rationale
are unchanged. The readiness check is now the framework's own class rather than a third-party package, the
template injects one package id the rename cannot reach, and Npgsql is versioned per target framework.

1. **Decision 8 corrected.** `PostgreSqlHealthCheckRegistration` and the `AddNpgSql` call are gone.
   `AddInfrastructureHealthChecks()` registers `MMCA.Common.Aspire`'s internal `PostgreSqlHealthCheck`
   (`MMCA.Common/Source/Hosting/MMCA.Common.Aspire/Health/PostgreSqlHealthCheck.cs`, `SELECT 1`) as a keyed singleton per PostgreSQL source (`Extensions.Health.cs`). It probes the
   shared `NpgsqlDataSource` found by connection-string key (`PostgreSqlHealthCheck.cs`), or
   else a data source it builds and disposes itself.
2. **Rollout 2 corrected.** `stage.ps1` injects one package id the rename cannot reach,
   `Npgsql.EntityFrameworkCore.PostgreSQL`, as a pin and a reference
   (`MMCA.Helpdesk/build/templates/stage.ps1`), beside the AppHost's
   `Aspire.Hosting.PostgreSQL` reference in its own branch; there is no
   readiness-check package to inject.
3. **Trade-offs corrected.** `AspNetCore.HealthChecks.NpgSql` is no longer a direct reference
   (`MMCA.Common/Directory.Packages.props`); `MMCA.Common.Aspire` references `Npgsql` alone
   (`MMCA.Common.Aspire.csproj`). It still arrives transitively through `Aspire.Hosting.PostgreSQL`
   (`MMCA.Common.Aspire.Hosting/packages.lock.json`). `MmcaNpgsqlVersion` is 10.0.4 on net10.0 and 11.0.0 on net11.0
   (`Directory.Packages.props`; `MMCA.Common/CHANGELOG.md`).
4. The code references in this ADR were re-checked against the source.

## Revision (2026-12-06)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its readiness
check and its rationale are unchanged. One statement overstated how contained a new engine is and is
corrected, and the PostgreSql broker transport moved folder.

1. **Context and Trade-offs corrected.** The `DataSourceEngines` registry line plus one engine class
   covers routing only. The registry's own note lists what a fifth engine also needs: a `DataSource`
   value, a sealed context class, a configuration interface and base class, connection-string
   properties on `ConnectionStringSettings`, `DataSourceEntrySettings` and
   `TenantDataSourceOverrideSettings`, a `ConnectionStringSettingsValidator` case and a
   `DesignTimeDbContextHelper` `Create` method
   (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Persistence/DataSources/Engines/DataSourceEngines.cs`).
   The Context's list of what a new engine needs now names them too.
2. **Decision 10 re-pointed to the moved transport.** The PostgreSql broker transport lives under
   `Messaging/Transports/PostgreSql/`; its shared-data-source path is `CreateStore`
   (`.../Messaging/Transports/PostgreSql/PostgreSqlBrokerTransport.cs`, via `NpgsqlDataSources.Resolve`, with
   an owned fallback). The gate's section path is cited at `AzurePostgreSqlEntraAuthenticationSettings.cs`
   (`Enabled`).
4. **Context and Decision 2 wording aligned with item 1.** The Context's "nothing in Application"
   sentence now excepts the `DataSource` member (`IDataSourceService.cs`), and Decision 2
   says the engine class holds the per-site behavior rather than everything the engine contributes.
5. The code references in this ADR were re-checked against the source.

## Revision (2026-12-08)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its readiness
check and its rationale are unchanged. `ApplicationDbContext` is now split into partial files; decision 9
lists the whole PostgreSQL tier, and the namespace-cycle note describes the current scheduler mapping.

1. **Decision 9 extended.** The tier also asserts the three outbox partial indexes
   (`EnsureCreated_CreatesTheOutboxPartialIndexes`, `PostgreSQLPersistenceTests.cs`) and a
   batched delete (`BatchedDelete_TranslatesAndDeletesInBatches`), and the project holds
   `InternalCommandLanePostgreSqlTests.cs` (2), `PostgreSqlBrokerTransportTests.cs` (7) and
   `PostgreSqlLeaseRenewalTests.cs` (2), all counted by the job's floor of 20
   (`MMCA.Common/.github/workflows/ci.yml`).
2. **Trade-offs: the namespace-cycle note re-pointed.** `ConfigureScheduler` no longer exists. The
   `ScheduledJobs` table is mapped by `ScheduledJobModelContributor.Configure(ModelBuilder, DataSource
   engine)` (`MMCA.Common/Source/Core/MMCA.Common.Infrastructure/Scheduling/ScheduledJobModelContributor.cs`),
   which takes the engine as a parameter from the contributor loop
   (`.../DbContexts/ApplicationDbContext.Model.cs`, call), so no lambda on the
   context captures it.
3. The code references in this ADR were re-checked against the source.

## Revision (2026-12-18)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its readiness
check and its rationale are unchanged.

1. The code references in this ADR were re-checked against the source.

## Revision (2027-01-01)
Re-verified against current source. The engine decision, its mapping, its timestamp handling, its readiness
check and its rationale are unchanged. Decision 9 now describes the whole PostgreSQL tier and what each
test tier proves.

1. **Decision 9 extended.** The PostgreSQL project also holds `EnumerationFilterPostgreSqlTests`
   (`Tests/Core/MMCA.Common.Infrastructure.PostgreSQL.Tests/Filtering/EnumerationFilterPostgreSqlTests.cs`),
   which runs the shared `EnumerationFilterTestsBase` cases on a real server. The job's test floor is no
   longer restated here: it is the `--minimum-expected-tests` value of the `postgresql-integration` job
   (`MMCA.Common/.github/workflows/ci.yml`).
2. **Context and Decision 9 corrected on what the unit tier sees.** `PostgreSQLDbContextModelTests` asserts
   the quoted outbox filters (`PostgreSQLModel_QuotesTheOutboxIndexPredicatesForPostgreSQL`), the boolean
   soft-delete predicate (`PostgreSQLModel_FiltersAUniqueIndexOnTheBooleanSoftDeleteFlag`) and the
   converter (`PostgreSQLModel_MapsEveryTimestampAsUtcTimestampWithTimeZone`,
   `UtcDateTimeConverter_WritesUtc`). The server tier proves that PostgreSQL accepts the emitted
   predicates. Its `AuditStamps_RoundTripAsUtcTimestamps` writes framework UTC stamps only, so no
   server-tier test writes an `Unspecified` value.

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
